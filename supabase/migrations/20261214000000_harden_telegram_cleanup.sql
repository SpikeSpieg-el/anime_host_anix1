-- ============================================================================
-- TELEGRAM: ФУНКЦИИ ЧИСТКИ — ЗАКРЫТИЕ EXECUTE
-- ============================================================================
--
-- ЗАЧЕМ
--   В PostgreSQL новая функция по умолчанию исполняема для PUBLIC, то есть в
--   Supabase — и для ролей anon/authenticated, ключи которых лежат в браузере
--   каждого посетителя. Обе функции чистки созданы SECURITY DEFINER, значит
--   вызывающий работает с правами владельца и обходит RLS таблицы.
--
--   Практическая дыра в статистике бота:
--     POST /rest/v1/rpc/cleanup_telegram_bot_events
--     apikey: <NEXT_PUBLIC_SUPABASE_ANON_KEY>
--     { "retention_days": -1 }
--   удалял ВСЮ таблицу telegram_bot_events: условие
--   `created_at < now() - make_interval(days => -1)` истинно для любой строки.
--   То есть любой желающий одним запросом обнулял статистику использования
--   бота. cleanup_telegram_link_codes() тоже была доступна снаружи, пусть и
--   с безобидным эффектом (удаление протухших кодов).
--
-- ЧТО ДЕЛАЕМ
--   1) фиксируем search_path у обеих функций: SECURITY DEFINER без него —
--      классический путь подмены объектов через чужую схему;
--   2) проверяем аргумент: срок хранения только 1..3650 дней, поэтому
--      отрицательное или NULL-значение больше не стирает всё подряд;
--   3) снимаем EXECUTE с PUBLIC/anon/authenticated и выдаём service_role.
--
--   Бот ходит в базу привилегированным подключением (владелец таблиц), а
--   права владельца действуют независимо от REVOKE — правки в
--   telegram-bot/index.mjs не нужны. Сигнатуры функций сохранены, поэтому
--   `SELECT cleanup_telegram_bot_events()` продолжает работать как раньше.
--
-- ПОРЯДОК ПРИМЕНЕНИЯ: миграция безопасна в любой момент после
--   20261213000000_telegram_bot_activity.sql (CREATE OR REPLACE).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Чистка событий использования бота: 90 дней по умолчанию, только в разумных
-- пределах. Вызывается ботом в каждом цикле скана.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_telegram_bot_events(retention_days INTEGER DEFAULT 90)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  -- Срок хранения — не «сколько хотите», а 1..3650 дней. Без этой проверки
  -- retention_days = -1 удалял всю таблицу (см. шапку миграции).
  IF retention_days IS NULL OR retention_days < 1 OR retention_days > 3650 THEN
    RAISE EXCEPTION 'retention_days must be between 1 and 3650, got %', retention_days
      USING ERRCODE = '22023';
  END IF;

  DELETE FROM public.telegram_bot_events
  WHERE created_at < NOW() - make_interval(days => retention_days);
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_telegram_bot_events(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_telegram_bot_events(INTEGER) TO service_role;

COMMENT ON FUNCTION public.cleanup_telegram_bot_events(INTEGER) IS
  'Удаляет события использования бота старше срока хранения (1..3650 дней, по умолчанию 90)';

-- ---------------------------------------------------------------------------
-- Чистка протухших кодов привязки: срок фиксирован (10 минут + запас), поэтому
-- аргумента нет — защищаем только search_path и права вызова.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleanup_telegram_link_codes()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.telegram_link_codes
  WHERE status = 'pending' AND expires_at < NOW();
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_telegram_link_codes() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_telegram_link_codes() TO service_role;

COMMENT ON FUNCTION public.cleanup_telegram_link_codes() IS
  'Удаляет просроченные коды привязки Telegram; вызывает только бот (service_role/владелец)';
