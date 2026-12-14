import { describe, expect, it } from "vitest"
import {
  TELEGRAM_STATS_BREAKDOWN_LIMIT,
  TELEGRAM_STATS_TOP_USERS,
  buildTelegramCommandBreakdown,
  sortTelegramTopUsers,
  summarizeTelegramEvents,
  toTelegramRecentEvents,
  toTelegramTopUsers,
  type TelegramBotEventRow,
  type TelegramLinkRow,
} from "@/lib/telegram-stats"

const NOW = new Date("2026-12-14T12:00:00.000Z").getTime()
const HOUR = 3_600_000
const DAY = 86_400_000

function event(telegramId: number | string, command: string, ageMs: number): TelegramBotEventRow {
  return {
    telegram_id: telegramId,
    command,
    created_at: new Date(NOW - ageMs).toISOString(),
  }
}

describe("summarizeTelegramEvents", () => {
  it("считает окна 24 ч / 7 / 30 дней по уникальным людям и событиям", () => {
    const summary = summarizeTelegramEvents([
      event(1, "/start", 2 * HOUR),
      event(1, "/link", 5 * HOUR),
      event(2, "/sync", 3 * DAY),
      event(3, "message", 10 * DAY),
      event(4, "media", 29 * DAY),
    ], NOW)

    expect(summary.events30d).toBe(5)
    expect(summary.events7d).toBe(3)
    expect(summary.events24h).toBe(2)
    expect(summary.active24h).toBe(1)
    expect(summary.active7d).toBe(2)
    expect(summary.active30d).toBe(4)
  })

  it("не зависит от порядка событий и берёт самую свежую активность", () => {
    const summary = summarizeTelegramEvents([
      event(7, "message", 20 * DAY),
      event(7, "/sync", 1 * DAY),
      event(7, "/link", 9 * DAY),
    ], NOW)

    expect(summary.users).toHaveLength(1)
    expect(summary.users[0]).toMatchObject({ telegramId: "7", events7d: 1, events30d: 3 })
    expect(summary.users[0].lastSeenAt).toBe(new Date(NOW - 1 * DAY).toISOString())
  })

  it("одинаковый created_at не теряет события и не портит lastSeenAt", () => {
    const same = new Date(NOW - 2 * DAY).toISOString()
    const summary = summarizeTelegramEvents([
      { telegram_id: 5, command: "message", created_at: same },
      { telegram_id: 5, command: "media", created_at: same },
    ], NOW)

    expect(summary.users[0].events30d).toBe(2)
    expect(summary.users[0].lastSeenAt).toBe(same)
  })

  it("битая дата не затирает уже найденное «последнее» время", () => {
    const summary = summarizeTelegramEvents([
      event(9, "/sync", 2 * DAY),
      { telegram_id: 9, command: "message", created_at: "not-a-date" },
    ], NOW)

    expect(summary.users[0].lastSeenAt).toBe(new Date(NOW - 2 * DAY).toISOString())
    expect(summary.users[0].events30d).toBe(2)
    // Невалидное время не попадает в окна, но остаётся в счётчике 30 дней
    // (выборка и так ограничена окном на стороне запроса).
    expect(summary.events7d).toBe(1)
    expect(summary.events24h).toBe(0)
  })

  it("числовой и строковый telegram_id — один и тот же человек", () => {
    const summary = summarizeTelegramEvents([
      event(123456789, "/start", HOUR),
      event("123456789", "/sync", 2 * HOUR),
    ], NOW)

    expect(summary.active30d).toBe(1)
    expect(summary.users).toHaveLength(1)
    expect(summary.users[0]).toMatchObject({ telegramId: "123456789", events30d: 2 })
  })

  it("на пустой выборке возвращает нули, а не ошибку", () => {
    const summary = summarizeTelegramEvents([], NOW)
    expect(summary).toMatchObject({
      active24h: 0, active7d: 0, active30d: 0,
      events24h: 0, events7d: 0, events30d: 0,
      commandBreakdown: [], users: [],
    })
  })
})

describe("breakdown и топ пользователей", () => {
  it("сортирует команды по частоте и ограничивает хвост", () => {
    const breakdown = buildTelegramCommandBreakdown(new Map([
      ["/sync", 2],
      ["message", 5],
      ["/link", 2],
      ["media", 1],
    ]))

    expect(breakdown.map((item) => item.command)).toEqual(["message", "/link", "/sync", "media"])
    expect(breakdown[0].count).toBe(5)
  })

  it("лимит breakdown не больше TELEGRAM_STATS_BREAKDOWN_LIMIT", () => {
    const counts = new Map(Array.from({ length: 40 }, (_, i) => [`/cmd${i}`, i + 1]))
    const breakdown = buildTelegramCommandBreakdown(counts)

    expect(breakdown).toHaveLength(TELEGRAM_STATS_BREAKDOWN_LIMIT)
    expect(breakdown[0]).toEqual({ command: "/cmd39", count: 40 })
  })

  it("топ: сначала по событиям, затем по свежести, затем по id", () => {
    const users = sortTelegramTopUsers([
      { telegramId: "c", events7d: 0, events30d: 5, lastSeenAt: new Date(NOW - DAY).toISOString() },
      { telegramId: "b", events7d: 1, events30d: 9, lastSeenAt: new Date(NOW - 3 * DAY).toISOString() },
      { telegramId: "a", events7d: 2, events30d: 9, lastSeenAt: new Date(NOW - DAY).toISOString() },
      { telegramId: "d", events7d: 0, events30d: 9, lastSeenAt: null },
    ])

    expect(users.map((user) => user.telegramId)).toEqual(["a", "b", "d", "c"])
  })

  it("топ обрезается до TELEGRAM_STATS_TOP_USERS", () => {
    const users = Array.from({ length: TELEGRAM_STATS_TOP_USERS + 10 }, (_, i) => ({
      telegramId: String(i),
      events7d: 0,
      events30d: i,
      lastSeenAt: null,
    }))
    expect(sortTelegramTopUsers(users)).toHaveLength(TELEGRAM_STATS_TOP_USERS)
  })

  it("приклеивает привязку, ник на сайте и флаг уведомлений", () => {
    const links = new Map<string, TelegramLinkRow>([
      ["1", {
        telegram_id: 1,
        user_id: "u-1",
        telegram_username: "weeb",
        notifications_enabled: false,
        linked_at: "2026-12-01T00:00:00.000Z",
      }],
    ])
    const siteUsernames = new Map<string, string | null>([["u-1", "site-weeb"]])

    const [linked, unlinked] = toTelegramTopUsers([
      { telegramId: "1", events7d: 1, events30d: 2, lastSeenAt: null },
      { telegramId: "2", events7d: 0, events30d: 1, lastSeenAt: null },
    ], links, siteUsernames)

    expect(linked).toMatchObject({
      telegramUsername: "weeb",
      siteUsername: "site-weeb",
      linked: true,
      notificationsEnabled: false,
      linkedAt: "2026-12-01T00:00:00.000Z",
    })
    expect(unlinked).toMatchObject({
      telegramUsername: null,
      siteUsername: null,
      linked: false,
      notificationsEnabled: false,
      linkedAt: null,
    })
  })

  it("последние события сохраняют порядок выборки и подставляют ник", () => {
    const links = new Map<string, TelegramLinkRow>([
      ["1", {
        telegram_id: 1,
        user_id: null,
        telegram_username: "weeb",
        notifications_enabled: true,
        linked_at: null,
      }],
    ])
    const events = [event(1, "/start", HOUR), event(2, "message", 2 * HOUR)]

    const recent = toTelegramRecentEvents(events, links)
    expect(recent).toHaveLength(2)
    expect(recent[0]).toEqual({
      telegramId: "1",
      telegramUsername: "weeb",
      command: "/start",
      createdAt: events[0].created_at,
    })
    expect(recent[1].telegramUsername).toBeNull()
  })
})
