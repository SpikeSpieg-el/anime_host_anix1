-- ============================================================================
-- TELEGRAM-БОТ: СТАТИСТИКА ИСПОЛЬЗОВАНИЯ
-- ============================================================================
--
-- ЗАЧЕМ
--   `telegram_links` фиксирует только факт привязки аккаунта, но не говорит,
--   пользуется ли человек ботом прямо сейчас: когда он последний раз писал,
--   как часто и какими командами. Админ-панели (вкладка «Telegram») нужно
--   уметь ответить на вопрос «сколько людей используют Telegram-бота».
--
-- ЧТО ПИШЕТСЯ
--   Бот вставляет одну строку на каждое входящее сообщение в личном чате
--   с человеком (и до привязки аккаунта — user_id там может быть NULL).
--   В колонке `command` — имя команды (/link, /sync, /start, …) или
--   категорийная метка:
--     'message' — обычное текстовое сообщение,
--     'media'   — стикер/фото/иное медиа без текста.
--   Тексты сообщений НЕ хранятся: для статистики использования содержание
--   не нужно, а хранить чужую переписку — лишняя персональные данные.
--
-- ХРАНЕНИЕ
--   Таблица растёт неограниченно, поэтому cleanup_telegram_bot_events()
--   удаляет события старше срока хранения (по умолчанию 90 дней). Бот
--   вызывает её в каждом цикле скана — вместе с cleanup_telegram_link_codes.
--
-- RLS
--   Таблица закрыта полностью: доступ только у service_role (бот и серверные
--   роуты). Админка читает статистику через server action с service-ключом.
--
-- ПОРЯДОК ПРИМЕНЕНИЯ: миграция до деплоя приложения и бота.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.telegram_bot_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Bigint, не numeric: Telegram id — это int64 (см. telegram_links).
  telegram_id BIGINT NOT NULL,
  -- Nullable: человек может написать боту до привязки аккаунта. При удалении
  -- аккаунта сайта событие сохраняется (статистика не теряет историю), а
  -- user_id обнуляется.
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Имя команды или категорийная метка; текст сообщений не хранится.
  command VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Админ-статистика «активные за N дней» и «события за сегодня»:
-- выборки всегда фильтруются/сортируются по дате.
CREATE INDEX IF NOT EXISTS telegram_bot_events_created_idx
  ON public.telegram_bot_events (created_at DESC);

-- История по конкретному человеку: «когда он последний раз пользовался ботом».
CREATE INDEX IF NOT EXISTS telegram_bot_events_telegram_idx
  ON public.telegram_bot_events (telegram_id, created_at DESC);

ALTER TABLE public.telegram_bot_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access to telegram bot events"
  ON public.telegram_bot_events;
CREATE POLICY "Service role full access to telegram bot events"
  ON public.telegram_bot_events FOR ALL
  USING (auth.role() = 'service_role')
  WITH CHECK (auth.role() = 'service_role');

REVOKE ALL ON TABLE public.telegram_bot_events FROM anon;
REVOKE ALL ON TABLE public.telegram_bot_events FROM authenticated;

-- ---------------------------------------------------------------------------
-- Очистка старых событий
-- ---------------------------------------------------------------------------
-- Вызывается ботом в каждом цикле скана (вместе с cleanup_telegram_link_codes).
-- 90 дней достаточно, чтобы отвечать «за неделю/месяц» и не раздувать базу.
CREATE OR REPLACE FUNCTION public.cleanup_telegram_bot_events(retention_days INTEGER DEFAULT 90)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
  deleted_count INTEGER;
BEGIN
  DELETE FROM public.telegram_bot_events
  WHERE created_at < NOW() - make_interval(days => retention_days);
  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  RETURN deleted_count;
END;
$$;

COMMENT ON TABLE public.telegram_bot_events IS
  'События использования Telegram-бота: по строке на сообщение в личном чате; тексты сообщений не хранятся';
COMMENT ON COLUMN public.telegram_bot_events.command IS
  'Имя команды (/link, /sync, /start) или категория: message / media';
COMMENT ON FUNCTION public.cleanup_telegram_bot_events(INTEGER) IS
  'Удаляет события использования бота старше срока хранения (по умолчанию 90 дней)';