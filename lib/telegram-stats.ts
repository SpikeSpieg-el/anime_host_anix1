/**
 * Статистика использования Telegram-бота — чистые вычисления.
 *
 * Зачем отдельный модуль
 * ----------------------
 * Счётчики «сколько людей пишут боту» раньше жили прямо в server action
 * `getTelegramBotStats` рядом с Supabase-запросами. Из-за этого их нельзя
 * было проверить тестом: агрегация окон 24 ч / 7 / 30 дней, топ пользователей
 * и breakdown команд — обычная арифметика над массивом событий, а не работа
 * с базой. Здесь она выделена в чистые функции (без React, Supabase и Node),
 * action остаётся только тонким слоем «прочитать строки → посчитать».
 *
 * Что важно для вызывающей стороны
 * --------------------------------
 * Любая выборка событий ограничена по размеру (PostgREST/Supabase по
 * умолчанию отдаёт не больше `db-max-rows` строк за запрос, поэтому
 * `.limit(10 000)` в одиночном запросе молча обрезался до 1000 — см.
 * `TELEGRAM_STATS_EVENT_PAGE`). Модуль поэтому не выдумывает «точные»
 * значения: если окно 30 дней не влезло в лимит, вызывающий код обязан
 * показать это администратору, а не выдавать обрезанные числа за полные.
 */

/* ------------------------------------------------------------------ */
/* Ограничения выборок                                                */
/* ------------------------------------------------------------------ */

/**
 * Размер страницы при чтении событий. Совпадает с Supabase `db-max-rows`
 * (1000), поэтому страница приходит целиком; больший размер молча режется
 * сервером и выглядит как «данные закончились».
 */
export const TELEGRAM_STATS_EVENT_PAGE = 1_000

/** Сколько событий за окно 30 дней вообще готовы читать. */
export const TELEGRAM_STATS_EVENT_LIMIT = 10_000

/** Потолок строк `telegram_links` (по строке на привязанный аккаунт). */
export const TELEGRAM_STATS_LINK_LIMIT = 5_000

/** Окно, за которое считается breakdown и топ пользователей. */
export const TELEGRAM_STATS_WINDOW_DAYS = 30

/** Сколько сроков привязки/активности показывается в топе. */
export const TELEGRAM_STATS_TOP_USERS = 50

/** Сколько команд попадает в breakdown (остальные — хвост). */
export const TELEGRAM_STATS_BREAKDOWN_LIMIT = 10

/** Сколько последних событий показывается в блоке «Последние события». */
export const TELEGRAM_STATS_RECENT_EVENTS = 50

/** Срок хранения событий на стороне БД (см. cleanup_telegram_bot_events). */
export const TELEGRAM_STATS_RETENTION_DAYS = 90

const DAY_MS = 86_400_000

/* ------------------------------------------------------------------ */
/* Типы                                                               */
/* ------------------------------------------------------------------ */

/** Строка `telegram_bot_events`, как её отдаёт Supabase. */
export interface TelegramBotEventRow {
  telegram_id: number | string
  /** Имя команды (`/link`, `/sync`) или категория (`message`, `media`). */
  command: string
  created_at: string
}

/** Строка `telegram_links` — привязка Telegram к аккаунту сайта. */
export interface TelegramLinkRow {
  telegram_id: number | string
  user_id: string | null
  telegram_username: string | null
  notifications_enabled: boolean
  linked_at: string | null
}

/** Активность одного человека в окне выборки. */
export interface TelegramUserActivity {
  telegramId: string
  events7d: number
  events30d: number
  lastSeenAt: string | null
}

/** Итог агрегации событий за окно. */
export interface TelegramEventSummary {
  active24h: number
  active7d: number
  active30d: number
  events24h: number
  events7d: number
  events30d: number
  commandBreakdown: { command: string; count: number }[]
  users: TelegramUserActivity[]
}

/** Пользователь в топе — активность плюс данные привязки. */
export interface TelegramBotUserStat extends TelegramUserActivity {
  telegramUsername: string | null
  siteUsername: string | null
  linked: boolean
  notificationsEnabled: boolean
  linkedAt: string | null
}

/** Последнее событие для блока «Последние события». */
export interface TelegramBotRecentEvent {
  telegramId: string
  telegramUsername: string | null
  command: string
  createdAt: string
}

/** Полный ответ вкладки «Telegram» админки. */
export interface TelegramBotStats {
  /** false — миграция не применена, таблицы событий ещё нет. */
  available: boolean
  /** true — событий за 30 дней больше, чем попало в выборку. */
  eventsWindowTruncated: boolean
  generatedAt: string
  summary: {
    linkedTotal: number
    notificationsEnabled: number
    linked7d: number
    linked30d: number
    active24h: number
    active7d: number
    active30d: number
    events24h: number
    events7d: number
    events30d: number
    eventsTotal: number
  }
  commandBreakdown: { command: string; count: number }[]
  topUsers: TelegramBotUserStat[]
  recentEvents: TelegramBotRecentEvent[]
}

/* ------------------------------------------------------------------ */
/* Агрегация                                                          */
/* ------------------------------------------------------------------ */

function timestamp(value: string | null | undefined): number {
  if (!value) return Number.NaN
  return new Date(value).getTime()
}

/**
 * Считает окна активности и breakdown команд по событиям за 30 дней.
 *
 * Ожидается, что все переданные события уже попадают в окно 30 дней (так
 * строит запрос action): поэтому `events30d` — это длина массива, а не
 * повторная проверка даты. События могут быть и не отсортированы: порядок
 * не влияет на результат, `lastSeenAt` выбирается сравнением времени.
 *
 * `now` — параметр, а не `Date.now()`, чтобы тесты не зависели от часов.
 */
export function summarizeTelegramEvents(
  events: readonly TelegramBotEventRow[],
  now: number = Date.now(),
): TelegramEventSummary {
  const active24h = new Set<string>()
  const active7d = new Set<string>()
  const active30d = new Set<string>()
  const commandCounts = new Map<string, number>()
  const users = new Map<string, TelegramUserActivity>()
  let events24h = 0
  let events7d = 0

  for (const event of events) {
    const telegramId = String(event.telegram_id)
    const time = timestamp(event.created_at)
    const in24h = Number.isFinite(time) && time >= now - DAY_MS
    const in7d = Number.isFinite(time) && time >= now - 7 * DAY_MS

    active30d.add(telegramId)
    if (in7d) {
      active7d.add(telegramId)
      events7d += 1
    }
    if (in24h) {
      active24h.add(telegramId)
      events24h += 1
    }
    commandCounts.set(event.command, (commandCounts.get(event.command) ?? 0) + 1)

    const user = users.get(telegramId) ?? { telegramId, events7d: 0, events30d: 0, lastSeenAt: null }
    user.events30d += 1
    if (in7d) user.events7d += 1
    // Битая дата не должна затирать уже найденное «последнее» время.
    if (Number.isFinite(time) && time > (timestamp(user.lastSeenAt) || Number.NEGATIVE_INFINITY)) {
      user.lastSeenAt = event.created_at
    }
    users.set(telegramId, user)
  }

  return {
    active24h: active24h.size,
    active7d: active7d.size,
    active30d: active30d.size,
    events24h,
    events7d,
    events30d: events.length,
    commandBreakdown: buildTelegramCommandBreakdown(commandCounts),
    users: sortTelegramTopUsers(users.values()),
  }
}

/** Топ команд по частоте; хвост за пределами лимита не показываем. */
export function buildTelegramCommandBreakdown(
  counts: ReadonlyMap<string, number>,
  limit: number = TELEGRAM_STATS_BREAKDOWN_LIMIT,
): { command: string; count: number }[] {
  return [...counts.entries()]
    .map(([command, count]) => ({ command, count }))
    .sort((a, b) => b.count - a.count || a.command.localeCompare(b.command))
    .slice(0, limit)
}

/**
 * Сортировка топа: сначала по числу событий за 30 дней, затем по свежести.
 * Одинаковое число событий не должно давать «прыгающий» порядок между
 * обновлениями вкладки, поэтому третьим ключом идёт telegram_id.
 */
export function sortTelegramTopUsers(
  users: Iterable<TelegramUserActivity>,
  limit: number = TELEGRAM_STATS_TOP_USERS,
): TelegramUserActivity[] {
  return [...users]
    .sort((a, b) =>
      b.events30d - a.events30d ||
      (timestamp(b.lastSeenAt) || 0) - (timestamp(a.lastSeenAt) || 0) ||
      a.telegramId.localeCompare(b.telegramId))
    .slice(0, limit)
}

/**
 * Приклеивает к активности данные привязки и имя аккаунта сайта.
 * `linkByTelegram` строится по `telegram_links`, `siteUsernames` — по profiles.
 */
export function toTelegramTopUsers(
  users: readonly TelegramUserActivity[],
  linkByTelegram: ReadonlyMap<string, TelegramLinkRow>,
  siteUsernames: ReadonlyMap<string, string | null>,
): TelegramBotUserStat[] {
  return users.map((user) => {
    const link = linkByTelegram.get(user.telegramId)
    return {
      ...user,
      telegramUsername: link?.telegram_username ?? null,
      siteUsername: link?.user_id ? (siteUsernames.get(link.user_id) ?? null) : null,
      linked: Boolean(link),
      notificationsEnabled: link?.notifications_enabled ?? false,
      linkedAt: link?.linked_at ?? null,
    }
  })
}

/** Те же события в виде короткого списка «последние». */
export function toTelegramRecentEvents(
  events: readonly TelegramBotEventRow[],
  linkByTelegram: ReadonlyMap<string, TelegramLinkRow>,
  limit: number = TELEGRAM_STATS_TOP_USERS,
): TelegramBotRecentEvent[] {
  return events.slice(0, limit).map((event) => {
    const telegramId = String(event.telegram_id)
    return {
      telegramId,
      telegramUsername: linkByTelegram.get(telegramId)?.telegram_username ?? null,
      command: event.command,
      createdAt: event.created_at,
    }
  })
}
