-- ============================================================================
-- TELEGRAM: АТОМАРНОЕ ПОДТВЕРЖДЕНИЕ КОДА ПРИВЯЗКИ
-- ============================================================================
--
-- ЗАЧЕМ
--   POST /api/telegram/link подтверждал код четырьмя отдельными запросами
--   через PostgREST: «найди код» → «погаси код» → «удали старые привязки» →
--   «вставь новую привязку». Между ними нет транзакции, и это давало две
--   проблемы:
--     1) если INSERT новой привязки падал (сеть, гонка за UNIQUE user_id,
--        таймаут), старые привязки уже были удалены — человек оставался без
--        Telegram вообще, а код был потрачен;
--     2) два одновременных POST с одним кодом проходили проверку
--        `status = 'pending'` до первого UPDATE — второй получал 409, но
--        первый мог успеть удалить свою же только что созданную привязку.
--
-- ЧТО ДЕЛАЕМ
--   Одна plpgsql-функция = одна транзакция: проверка срока, погашение кода,
--   удаление старых привязок и вставка новой происходят целиком или никак.
--   Строка кода читается с FOR UPDATE, поэтому параллельные запросы
--   выстраиваются в очередь, а не оба видят `pending`.
--
--   Возвращается jsonb, чтобы роут отдавал осмысленный HTTP-статус:
--     { ok: true,  telegram_username }  → привязка создана;
--     { ok: false, error: 'invalid_code' | 'not_found' | 'expired' }.
--   Любое исключение (например, гонка по UNIQUE) откатывает всю функцию,
--   и прежняя привязка остаётся на месте.
--
-- ДОСТУП
--   Только service_role: сайт вызывает её с серверным ключом после проверки
--   Bearer-токена пользователя. anon/authenticated не должны уметь
--   подтверждать коды напрямую.
--
-- ПОРЯДОК ПРИМЕНЕНИЯ: до деплоя новой версии сайта — роут вызывает функцию.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.consume_telegram_link_code(p_code TEXT, p_user_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code public.telegram_link_codes%ROWTYPE;
BEGIN
  -- Пользователь всегда приходит из проверенного JWT; NULL здесь — ошибка
  -- вызова, а не «анонимная привязка».
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_code');
  END IF;

  -- Формат тот же, что генерирует бот: 8 символов без I/O/0/1.
  IF p_code IS NULL OR upper(btrim(p_code)) !~ '^[A-HJ-NP-Z2-9]{8}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_code');
  END IF;

  -- FOR UPDATE: параллельный запрос с тем же кодом ждёт здесь, а не проходит
  -- проверку `status = 'pending'` одновременно с первым.
  SELECT *
  INTO v_code
  FROM public.telegram_link_codes
  WHERE code = upper(btrim(p_code))
    AND status = 'pending'
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  IF v_code.expires_at <= NOW() THEN
    UPDATE public.telegram_link_codes
    SET status = 'expired'
    WHERE id = v_code.id;
    RETURN jsonb_build_object('ok', false, 'error', 'expired');
  END IF;

  UPDATE public.telegram_link_codes
  SET status = 'linked',
      user_id = p_user_id,
      linked_at = NOW()
  WHERE id = v_code.id;

  -- Прежние привязки удаляются в той же транзакции: у таблицы UNIQUE и по
  -- telegram_id, и по user_id, поэтому «одна привязка на человека» и «одна на
  -- Telegram-аккаунт» поддерживаются здесь, а не порядком запросов в роуте.
  DELETE FROM public.telegram_links
  WHERE telegram_id = v_code.telegram_id
     OR user_id = p_user_id;

  -- Личные сообщения: chat_id личного чата совпадает с telegram_id.
  INSERT INTO public.telegram_links
    (telegram_id, chat_id, telegram_username, user_id, notifications_enabled, linked_at)
  VALUES
    (v_code.telegram_id, v_code.telegram_id, v_code.telegram_username, p_user_id, TRUE, NOW());

  RETURN jsonb_build_object(
    'ok', true,
    'telegram_username', v_code.telegram_username
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_telegram_link_code(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_telegram_link_code(TEXT, UUID) TO service_role;

COMMENT ON FUNCTION public.consume_telegram_link_code(TEXT, UUID) IS
  'Атомарно подтверждает код привязки Telegram и заменяет прежнюю привязку пользователя; только service_role';
