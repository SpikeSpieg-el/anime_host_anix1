-- ============================================================================
-- TELEGRAM-БОТ: ПОЗИЦИЯ getUpdates ПЕРЕЖИВАЕТ РЕСТАРТ
-- ============================================================================
--
-- ЗАЧЕМ
--   Long polling у Telegram работает так: апдейт считается доставленным только
--   когда бот в СЛЕДУЮЩЕМ запросе getUpdates передал offset больше его
--   update_id. Сам бот хранил offset в переменной процесса, поэтому после
--   любого рестарта (деплой, OOM, перезапуск контейнера, выборы лидера) он
--   начинал с offset = 0 и Telegram мог повторно отдать последние апдейты.
--
--   Последствия были тихими, но заметными:
--     - в telegram_bot_events появлялся дубль события → статистика «сколько
--       людей пишут боту» немного завышена;
--     - человек получал второй ответ на ту же команду /link;
--     - при повторной обработке /link мог создаться новый код привязки.
--
-- ЧТО ДЕЛАЕМ
--   Одна строка состояния (id = 1) с последним подтверждённым update_id + 1.
--   Бот читает её на старте и пишет после обработки каждого апдейта, поэтому
--   рестарт продолжает с того же места. Гарантия — at-least-once: если процесс
--   упадёт между отправкой ответа и записью offset, апдейт придёт ещё раз.
--   Exactly-once без журнала обработанных id не бывает, а потерянное сообщение
--   хуже редкого дубля.
--
-- RLS
--   Таблица закрыта полностью: доступ только у service_role и владельца
--   (привилегированное подключение бота).
--
-- ПОРЯДОК ПРИМЕНЕНИЯ: до деплоя новой версии бота (он проверяет таблицу на
--   старте и без неё не запускается — как и с остальными telegram-миграциями).
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.telegram_bot_state (
  -- Одна-единственная строка: состояние бота в этом проекте одно.
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  -- Следующий offset для getUpdates: update_id последнего обработанного + 1.
  update_offset BIGINT NOT NULL DEFAULT 0 CHECK (update_offset >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.telegram_bot_state (id, update_offset)
VALUES (1, 0)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.telegram_bot_state ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Service role full access to telegram bot state"
  ON public.telegram_bot_state;
CREATE POLICY "Service role full access to telegram bot state"
  ON public.telegram_bot_state FOR ALL TO service_role
  USING (true) WITH CHECK (true);

REVOKE ALL ON TABLE public.telegram_bot_state FROM anon;
REVOKE ALL ON TABLE public.telegram_bot_state FROM authenticated;

COMMENT ON TABLE public.telegram_bot_state IS
  'Состояние Telegram-бота: подтверждённый offset getUpdates, чтобы рестарт не обрабатывал апдейты повторно';
COMMENT ON COLUMN public.telegram_bot_state.update_offset IS
  'update_id последнего обработанного апдейта + 1; передаётся в getUpdates';
