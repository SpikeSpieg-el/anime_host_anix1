/**
 * Лимиты Shikimori: 5 rps и 90 rpm, за превышение — бан по IP.
 *
 * Старый ограничитель в client.ts выдерживал паузу «если с прошлого запроса
 * прошло меньше 200 мс», но не сериализовал вызовы: шесть параллельных выборок
 * главной видели одно и то же время старта и уходили в сеть одновременно.
 * Всплеск сверх лимита → 429 → новые попытки → 403 → блокировка адреса.
 *
 * Здесь проверяется арифметика окон и пауза по Retry-After — без таймеров.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  createShikimoriRateLimiter,
  parseRetryAfter,
  rateLimitDelay,
} from "@/lib/shikimori/rate-limit"

const LIMITS = { perSecond: 4, perMinute: 80 }

describe("rateLimitDelay", () => {
  it("пропускает, пока окно не заполнено", () => {
    const now = 1_000_000
    expect(rateLimitDelay([now - 500], now, LIMITS)).toBe(0)
  })

  it("ждёт освобождения секундного окна", () => {
    const now = 1_000_000
    const timestamps = [now - 900, now - 600, now - 300, now - 50]
    // Четвёрка заполнила окно; ждём, пока самый старый (now-900) выйдет за 1000 мс.
    expect(rateLimitDelay(timestamps, now, LIMITS)).toBe(105)
  })

  it("ждёт минутное окно, даже если секунда свободна", () => {
    const now = 10_000_000
    const timestamps = Array.from({ length: 80 }, (_, i) => now - 30_000 + i * 10)
    const delay = rateLimitDelay(timestamps, now, LIMITS)
    expect(delay).toBeGreaterThan(29_000)
    expect(delay).toBeLessThanOrEqual(30_010) // +5 мс запаса в расчёте окна
  })

  it("игнорирует записи старше минуты", () => {
    const now = 1_000_000
    const timestamps = [now - 120_000, now - 90_000]
    expect(rateLimitDelay(timestamps, now, LIMITS)).toBe(0)
  })
})

describe("parseRetryAfter", () => {
  it("понимает секунды", () => {
    expect(parseRetryAfter("7")).toBe(7_000)
  })

  it("понимает HTTP-дату", () => {
    const now = Date.parse("2026-12-14T17:00:00Z")
    expect(parseRetryAfter("Mon, 14 Dec 2026 17:00:30 GMT", now)).toBe(30_000)
  })

  it("пустой или мусорный заголовок — нулевая пауза", () => {
    expect(parseRetryAfter(null)).toBe(0)
    expect(parseRetryAfter("")).toBe(0)
    expect(parseRetryAfter("soon")).toBe(0)
  })
})

describe("createShikimoriRateLimiter", () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("не пропускает больше perSecond запросов в секунду", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const limiter = createShikimoriRateLimiter({ perSecond: 4, perMinute: 80 })
    const startedAt: number[] = []

    const requests = Array.from({ length: 6 }, () =>
      limiter.acquire().then(() => startedAt.push(Date.now())),
    )
    await vi.advanceTimersByTimeAsync(5_000)
    await Promise.all(requests)

    const firstSecond = startedAt.filter((at) => at < 1_000)
    expect(firstSecond.length).toBeLessThanOrEqual(4)
    expect(startedAt.length).toBe(6)
  })

  it("держится минутного окна", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const limiter = createShikimoriRateLimiter({ perSecond: 100, perMinute: 5 })
    const startedAt: number[] = []

    const requests = Array.from({ length: 6 }, () =>
      limiter.acquire().then(() => startedAt.push(Date.now())),
    )
    await vi.advanceTimersByTimeAsync(120_000)
    await Promise.all(requests)

    const firstMinute = startedAt.filter((at) => at < 60_000)
    expect(firstMinute.length).toBeLessThanOrEqual(5)
    expect(startedAt.length).toBe(6)
  })

  it("пауза по Retry-After откладывает все запросы", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(0)
    const limiter = createShikimoriRateLimiter({ perSecond: 100, perMinute: 100 })

    limiter.pause(5_000)
    let startedAt = -1
    void limiter.acquire().then(() => {
      startedAt = Date.now()
    })

    await vi.advanceTimersByTimeAsync(1_000)
    expect(startedAt).toBe(-1)

    await vi.advanceTimersByTimeAsync(5_000)
    expect(startedAt).toBeGreaterThanOrEqual(5_000)
  })
})
