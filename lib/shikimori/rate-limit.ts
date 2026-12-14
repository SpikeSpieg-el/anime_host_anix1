/**
 * Ограничитель частоты запросов к API Shikimori.
 *
 * Документация Shikimori: «API access is limited by 5rps and 90rpm», и за
 * превышение адрес блокируется. Прежний ограничитель в client.ts был сломан
 * для параллельных запросов: шесть выборок главной стартовали одновременно,
 * каждая видела одно и то же `lastRequestTime`, и все шесть уходили в сеть
 * разом — то есть на холодном старте сайт выдавал всплеск вместо 5 rps.
 * Всплеск → 429 → повтор → 403 → временный бан IP (именно так мягкий лимит
 * превращается в жёсткий).
 *
 * Теперь это честная очередь с двумя окнами:
 *  - не больше PER_SECOND запросов в любые скользящие 1000 мс;
 *  - не больше PER_MINUTE запросов в любые скользящие 60 000 мс.
 *
 * Запросы сериализованы через цепочку промисов, поэтому окна считаются точно,
 * а не «примерно». Плюс `pause(ms)` — пауза по `Retry-After` из ответа 429:
 * игнорировать его как раз и приводит к бану.
 */

export type RateLimits = {
  /** Сколько запросов допустимо в скользящую секунду. */
  perSecond: number;
  /** Сколько запросов допустимо в скользящую минуту. */
  perMinute: number;
};

function envInt(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

// 4 rps вместо разрешённых 5 и 80 rpm вместо 90 — запас на пробы зеркал и на
// то, что лимит считается на IP, а не на процесс (несколько контейнеров/воркеров
// делят один адрес).
export const SHIKIMORI_LIMITS: RateLimits = {
  perSecond: envInt("SHIKIMORI_RATE_LIMIT_RPS", 4),
  perMinute: envInt("SHIKIMORI_RATE_LIMIT_RPM", 80),
};

const SECOND_MS = 1_000;
const MINUTE_MS = 60_000;
/** Больше пяти минут паузы не держим: это уже простой сайта, а не вежливость. */
const MAX_PAUSE_MS = 5 * 60_000;

/**
 * Сколько ещё ждать до следующего запроса. Чистая функция — её удобно проверять
 * тестами без таймеров.
 */
export function rateLimitDelay(
  timestamps: readonly number[],
  now: number,
  limits: RateLimits = SHIKIMORI_LIMITS,
): number {
  const withinSecond = timestamps.filter((at) => now - at < SECOND_MS).sort((a, b) => a - b);
  const withinMinute = timestamps.filter((at) => now - at < MINUTE_MS).sort((a, b) => a - b);

  let wait = 0;
  if (withinSecond.length >= limits.perSecond) {
    wait = Math.max(wait, SECOND_MS - (now - withinSecond[0]) + 5);
  }
  if (withinMinute.length >= limits.perMinute) {
    wait = Math.max(wait, MINUTE_MS - (now - withinMinute[0]) + 5);
  }
  return Math.max(0, Math.ceil(wait));
}

export type ShikimoriRateLimiter = {
  /** Дождаться слота и занять его. */
  acquire(): Promise<void>;
  /** Пауза по `Retry-After` (429) — новые запросы подождут. */
  pause(ms: number): void;
  /** Сколько запросов сделано за последнюю минуту. */
  countLastMinute(): number;
  /** Сколько сейчас длится пауза. */
  pausedForMs(): number;
  /** Сбросить состояние (тесты, диагностика). */
  reset(): void;
};

export function createShikimoriRateLimiter(limits: RateLimits = SHIKIMORI_LIMITS): ShikimoriRateLimiter {
  let timestamps: number[] = [];
  let pausedUntil = 0;
  let chain: Promise<void> = Promise.resolve();

  const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  async function takeSlot(): Promise<void> {
    for (;;) {
      const now = Date.now();

      if (pausedUntil > now) {
        await sleep(pausedUntil - now);
        continue;
      }

      timestamps = timestamps.filter((at) => now - at < MINUTE_MS);
      const wait = rateLimitDelay(timestamps, now, limits);
      if (wait > 0) {
        await sleep(wait);
        continue;
      }

      timestamps.push(now);
      return;
    }
  }

  return {
    acquire() {
      // Цепочка гарантирует, что окна считаются последовательно: параллельные
      // вызовы не могут проскочить лимит «одновременно».
      const next = chain.then(takeSlot, takeSlot);
      chain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
    pause(ms: number) {
      if (!Number.isFinite(ms) || ms <= 0) return;
      pausedUntil = Math.max(pausedUntil, Date.now() + Math.min(ms, MAX_PAUSE_MS));
    },
    countLastMinute() {
      const now = Date.now();
      return timestamps.filter((at) => now - at < MINUTE_MS).length;
    },
    pausedForMs() {
      return Math.max(0, pausedUntil - Date.now());
    },
    reset() {
      timestamps = [];
      pausedUntil = 0;
      chain = Promise.resolve();
    },
  };
}

/** Один ограничитель на процесс: все запросы к Shikimori идут через него. */
export const shikimoriRateLimiter = createShikimoriRateLimiter();

/**
 * `Retry-After` бывает в секундах или датой. Возвращает миллисекунды паузы.
 */
export function parseRetryAfter(value: string | null, now = Date.now()): number {
  const raw = (value || "").trim();
  if (!raw) return 0;

  const seconds = Number.parseInt(raw, 10);
  if (Number.isFinite(seconds) && String(seconds) === raw) {
    return Math.max(0, seconds * 1_000);
  }

  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - now);
  return 0;
}
