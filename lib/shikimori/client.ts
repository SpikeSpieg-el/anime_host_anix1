import { API_HEADERS } from "./config";
import {
  toActiveShikimoriOrigin,
  noteShikimoriFailure,
  maybeRefreshShikimoriMirror,
  resolveShikimoriMirror,
  ensureShikimoriMirrorReady,
} from "./mirror";
import { parseRetryAfter, shikimoriRateLimiter } from "./rate-limit";

type ShikimoriCacheEntry = {
  freshUntil: number;
  staleUntil: number;
  value: unknown;
};

const SHIKIMORI_JSON_CACHE = new Map<string, ShikimoriCacheEntry>();
// Запросы «в полёте» — по ключу кэша.
//
// Зачем это нужно. Главная страница делает шесть параллельных выборок, а
// `/watch` — аниме, франшизу и обзор редакции. `React.cache` в Next
// дедуплицирует запросы ТОЛЬКО внутри одного рендера (и только для
// `fetch`), поэтому два одновременных запроса страницы запускали штуку
// одинаковых обращений к Shikimori: второй ждал шимимори, стоял в
// 200-миллисекундном rate-limit'е и всё равно получал тот же ответ. На
// холодном старте это и давало секунды TTFB.
//
// Теперь второй запрос просто ждёт первый.
const SHIKIMORI_INFLIGHT = new Map<string, Promise<unknown>>();

// Сколько живёт запись в кэше, если вызывающий не передал ttlMs.
// 30 секунд было мало: любая пауза между посетителями выбрасывала запись, и
// следующий посетитель снова ждал полный сетевой круг. Ограничитель — то, что
// каждая выборка и так помечена своим `next.revalidate` в lib/shikimori/api.ts.
const DEFAULT_TTL_MS = 5 * 60_000;
const DEFAULT_STALE_TTL_MS = 60 * 60_000;

function shikimoriCacheKey(input: string, init?: RequestInit): string {
  const method = (init?.method ?? "GET").toUpperCase();
  const body = typeof init?.body === "string" ? init?.body : "";
  return `${method}:${input}:${body}`;
}

/**
 * Ответ — HTML-страница (челлендж Cloudflare, заглушка провайдера), а не JSON.
 *
 * Проверяем именно html, а не «есть ли слово json»: часть прокси и зеркал
 * отдаёт валидный JSON с content-type text/plain, такие ответы ломать нельзя.
 */
function isHtmlResponse(res: Response): boolean {
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  return contentType.includes("html");
}

/**
 * Сбой, из-за которого имеет смысл сменить зеркало.
 *
 * 404/422 — валидный ответ Shikimori («тайтла нет»), их нельзя путать с
 * поломкой зеркала: иначе каждый несуществующий id запускал бы перепроверку
 * всех зеркал. 429 обрабатывается отдельно (пауза по `Retry-After` + stale-кэш).
 */
function mirrorLooksBroken(res: Response, wantsJson: boolean): boolean {
  if (res.status === 429) return false;
  if (res.status >= 500) return true;
  if (res.status === 403) return true;
  if (res.ok && wantsJson && isHtmlResponse(res)) return true;
  return false;
}

export async function shikimoriFetch(input: string, init?: RequestInit & { next?: any }, retries = 1) {
  // Первый запрос холодного процесса обязан дождаться выбора зеркала: прогрев
  // при старте идёт в фоне, и запрос успевал уйти в лежащий .one, вернув пустоту
  // (главная без «Популярного» и «Онгоингов» 14.12.2026).
  await ensureShikimoriMirrorReady();

  // Единая очередь на процесс: не больше 4 rps и 80 rpm — лимит Shikimori
  // считается на IP, а не на соединение.
  await shikimoriRateLimiter.acquire();

  const controller = new AbortController();
  const timeoutMs = 15_000;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const targetUrl = toActiveShikimoriOrigin(input);
    console.log(`[Shikimori] Fetching: ${targetUrl}${targetUrl !== input ? ` (зеркало для ${input})` : ""}`);
    const res = await fetch(targetUrl, {
      ...init,
      headers: { ...API_HEADERS, ...(init?.headers ?? {}) },
      signal: controller.signal
    });

    console.log(`[Shikimori] Response status: ${res.status} for ${input}`);

    if (res.status === 429) {
      // Игнорировать Retry-After — прямой путь к бану по IP: сначала 429, потом
      // 403, дальше блокировка на часы. Ставим паузу для всех запросов.
      const pauseMs = parseRetryAfter(res.headers.get("retry-after")) || 10_000;
      shikimoriRateLimiter.pause(pauseMs);
      console.warn(`[Shikimori] Rate limited for ${input}; пауза ${Math.round(pauseMs / 1000)} с`);
      return res; // Rate limit
    }

    const wantsJson = input.includes("/api/");
    if (mirrorLooksBroken(res, wantsJson)) {
      console.error(
        `[Shikimori] Похоже на сбой зеркала (статус ${res.status}, content-type ${res.headers.get("content-type") || "нет"}) для ${targetUrl}`,
      );
      // Фоновая перепроверка — чтобы последующие запросы ушли на живое зеркало.
      noteShikimoriFailure();

      if (retries > 0) {
        // Дожидаемся результата: повтор должен уйти уже на новое зеркало,
        // иначе текущая выборка (и рендер страницы) останется пустой.
        await resolveShikimoriMirror().catch(() => {});
        return shikimoriFetch(input, init, retries - 1);
      }
    }
    return res;
  } catch (error) {
    console.error(`[Shikimori] Fetch error for ${input}:`, error);
    noteShikimoriFailure();
    if (retries > 0) {
      // Exponential backoff: wait 2^retries * 100ms before retry
      const backoffMs = Math.pow(2, retries) * 100;
      await new Promise(resolve => setTimeout(resolve, backoffMs));
      await resolveShikimoriMirror().catch(() => {});
      return shikimoriFetch(input, init, retries - 1);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function loadFromNetwork<T>(
  input: string,
  init: (RequestInit & { next?: any }) | undefined,
  options: { ttlMs: number; staleTtlMs: number; fallback: T },
  cached: ShikimoriCacheEntry | undefined,
  cacheKey = shikimoriCacheKey(input, init),
  onSuccess?: (data: T) => void,
): Promise<T> {
  const { ttlMs, staleTtlMs, fallback } = options;
  const initialEntry = SHIKIMORI_JSON_CACHE.get(cacheKey);

  try {
    // Темп запросов держит shikimoriRateLimiter внутри shikimoriFetch.
    const res = await shikimoriFetch(input, init);

    if (res.status === 429) {
      console.warn(`[Shikimori] Rate limit hit for ${input}, using stale cache if available`);
      if (cached && Date.now() <= cached.staleUntil) {
        console.log(`[Shikimori] Using stale cache for ${input}`);
        return cached.value as T;
      }
      console.log(`[Shikimori] No cache available, returning fallback for ${input}`);
      return fallback;
    }

    if (!res.ok) {
      console.error(`[Shikimori] Non-OK response ${res.status} for ${input}`);
      if (cached && Date.now() <= cached.staleUntil) return cached.value as T;
      return fallback;
    }

    const data = (await res.json()) as T;
    if ((init?.method ?? "GET").toUpperCase() === "GET" && SHIKIMORI_JSON_CACHE.get(cacheKey) === initialEntry) {
      SHIKIMORI_JSON_CACHE.set(cacheKey, {
        freshUntil: Date.now() + ttlMs,
        staleUntil: Date.now() + Math.max(staleTtlMs, ttlMs),
        value: data
      });
    }
    onSuccess?.(data);
    return data;
  } catch (error) {
    console.error(`[Shikimori] JSON parse or fetch error for ${input}:`, error);
    if (cached && Date.now() <= cached.staleUntil) {
      console.log(`[Shikimori] Using stale cache for ${input} after error`);
      return cached.value as T;
    }
    console.log(`[Shikimori] No cache available after error, returning fallback for ${input}`);
    return fallback;
  }
}

export async function shikimoriJson<T>(
  input: string,
  init?: RequestInit & { next?: any },
  options?: { ttlMs?: number; staleTtlMs?: number; fallback: T; bypassCache?: boolean }
): Promise<T> {
  // Фоновая перепроверка зеркал, если долго не проверяли
  maybeRefreshShikimoriMirror();

  const ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  const staleTtlMs = options?.staleTtlMs ?? DEFAULT_STALE_TTL_MS;
  const key = shikimoriCacheKey(input, init);
  const method = (init?.method ?? "GET").toUpperCase();

  const cached = SHIKIMORI_JSON_CACHE.get(key);

  // A requested episode newer than the normal cache needs a real network
  // read, not Next's Data Cache or an ordinary SWR request in flight. Keep a
  // separate, short-lived cache and deduplicate concurrent retries, so invalid
  // links cannot cause an unbounded stream of requests to Shikimori. Never
  // let an older SWR response overwrite the result of this fresh request.
  if (options?.bypassCache && method === "GET") {
    const freshKey = `${key}:watch-fresh`;
    const recent = SHIKIMORI_JSON_CACHE.get(freshKey);
    if (recent && Date.now() <= recent.freshUntil) return recent.value as T;
    const inflight = SHIKIMORI_INFLIGHT.get(freshKey);
    if (inflight) return inflight as Promise<T>;
    const freshInit = { ...init, cache: "no-store" as const, next: { revalidate: 0 } };
    const request = loadFromNetwork(
      input, freshInit, { ttlMs: 15_000, staleTtlMs: 15_000, fallback: options.fallback },
      undefined, freshKey, (data) => {
        // Publish the confirmed result for ordinary page visits too. A slower
        // request started earlier must not overwrite this newer entry.
        SHIKIMORI_JSON_CACHE.set(key, {
          freshUntil: Date.now() + ttlMs,
          staleUntil: Date.now() + Math.max(staleTtlMs, ttlMs),
          value: data,
        });
      },
    ).finally(() => SHIKIMORI_INFLIGHT.delete(freshKey));
    SHIKIMORI_INFLIGHT.set(freshKey, request);
    return request;
  }

  if (cached) {
    if (Date.now() <= cached.freshUntil) {
      return cached.value as T;
    }

    // Запись протухла, но ещё в stale-окне: отдаём её СРАЗУ и обновляем в
    // фоне (stale-while-revalidate). Именно этого не хватало watch-страницам:
    // вместо ожидания Shikimori посетитель получает готовый HTML, а свежесть
    // догоняется следующим запросом.
    if (Date.now() <= cached.staleUntil && method === "GET" && !SHIKIMORI_INFLIGHT.has(key)) {
      const revalidation = loadFromNetwork(
        input,
        init,
        { ttlMs, staleTtlMs, fallback: cached.value as T },
        cached,
      ).finally(() => {
        SHIKIMORI_INFLIGHT.delete(key);
      });
      SHIKIMORI_INFLIGHT.set(key, revalidation);
      return cached.value as T;
    }
  }

  // Дедупликация параллельных запросов одного и того же URL.
  const inflight = SHIKIMORI_INFLIGHT.get(key);
  if (inflight) {
    return inflight as Promise<T>;
  }

  const request = loadFromNetwork(input, init, { ttlMs, staleTtlMs, fallback: options!.fallback }, cached)
    .finally(() => {
      SHIKIMORI_INFLIGHT.delete(key);
    });
  SHIKIMORI_INFLIGHT.set(key, request);
  return request;
}
