/**
 * Автоматический выбор зеркала Shikimori.
 *
 * Зачем: основной домен shikimori.one хрупкий — Cloudflare 522 (бэкенд
 * недоступен), блокировки, техработы. При этом зеркала (.me, .io, .org) отдают
 * те же API-данные и картинки. Раньше домен был зашит в BASE_URL, и падение
 * .one роняло весь контент сайта до ручной правки кода.
 *
 * Как работает:
 *  - весь исходящий трафик через lib/shikimori/client.ts подменяет origin
 *    с канонического `https://shikimori.one` на текущее живое зеркало
 *    (см. toActiveShikimoriOrigin);
 *  - живое зеркало — то, что отдало РАЗБИРАЕМЫЙ JSON API. Cloudflare на .one
 *    отвечает 403 или 200 со страницей-челленджем, а забаненный по IP клиент
 *    получает 403 на всех доменах — такой ответ живым не считается;
 *  - после сбоя (5xx/403/HTML вместо JSON/ошибка сети) перепроверяем зеркала и
 *    переключаемся на первое живое; если живых нет — не долбим API повторно
 *    (именно повторные попытки превращают 429 в 403 и далее в бан IP);
 *  - первый запрос холодного процесса дожидается выбора зеркала
 *    (ensureShikimoriMirrorReady), а не уходит в дефолтный .one;
 *  - если долго не было перепроверки — раз в 15 минут проверяем в фоне,
 *    чтобы вовремя вернуться на приоритетное .one, когда оно оживёт;
 *  - env-переменные:
 *      SHIKIMORI_DOMAIN  — жёстко зафиксировать домен (авточек отключается);
 *      SHIKIMORI_MIRRORS — свой список зеркал через запятую.
 *
 * Канонический BASE_URL в config.ts оставлен .one: он же ключ кэша и часть
 * URL'ов картинок в БД. Картинки в любом случае идут через image-service,
 * который делает свою ротацию зеркал (см. coolify-image-service/server.js).
 */

import { API_HEADERS } from "./config";
import { shikimoriRateLimiter } from "./rate-limit";

export const SHIKIMORI_CANONICAL_ORIGIN = "https://shikimori.one";

const FORCED_DOMAIN = (process.env.SHIKIMORI_DOMAIN || "").trim();

const DEFAULT_MIRRORS = ["shikimori.one", "shikimori.me", "shikimori.io", "shikimori.org"];

export const SHIKIMORI_MIRROR_DOMAINS: string[] = (() => {
  const fromEnv = (process.env.SHIKIMORI_MIRRORS || "").trim();
  const list = (fromEnv ? fromEnv.split(",") : DEFAULT_MIRRORS)
    .map(s => s.trim())
    .filter(Boolean);
  return list.length ? list : DEFAULT_MIRRORS;
})();

let activeDomain = FORCED_DOMAIN || SHIKIMORI_MIRROR_DOMAINS[0];
let lastResolvedAt = 0;
let lastProbeAttemptAt = 0;
let inflight: Promise<string> | null = null;

const PROBE_TIMEOUT_MS = 5_000;
const PROBE_COOLDOWN_MS = 3_000;
const PROBE_REFRESH_MS = 15 * 60_000;
/** После неудачной перепроверки не пробуем снова чаще, чем раз в 30 секунд. */
const PROBE_STORM_GUARD_MS = 30_000;

/** Текущий активный домен (синхронно, без сети). */
export function getShikimoriDomain(): string {
  return FORCED_DOMAIN || activeDomain;
}

/**
 * Подменить канонический origin на активное зеркало.
 * URL с другим origin (не shikimori.one) возвращается как есть.
 */
export function toActiveShikimoriOrigin(url: string): string {
  const domain = getShikimoriDomain();
  if (!url.startsWith(SHIKIMORI_CANONICAL_ORIGIN)) return url;
  if (domain === "shikimori.one") return url;
  return url.replace(SHIKIMORI_CANONICAL_ORIGIN, `https://${domain}`);
}

export type MirrorProbeResult = {
  domain: string;
  healthy: boolean;
  status: number | null;
  contentType: string | null;
  /** Короткая машинная причина: ok | http-403 | html-вместо-json | timeout | network. */
  reason: string;
  /** Похоже на блокировку по IP (403 или страница «banned/blocked»). */
  banned: boolean;
  /** Первые символы тела ответа — только для диагностики, не для логов. */
  detail?: string;
};

const BAN_MARKERS = /banned|blocked|access denied|too many requests|cloudflare ray/i;

function snippet(body: string): string {
  return body.replace(/\s+/g, " ").trim().slice(0, 160);
}

/**
 * Живое зеркало = отдаёт НАСТОЯЩИЙ JSON API, а не просто «статус < 500».
 *
 * Прежняя проверка принимала за живое зеркало любой ответ ниже 500: 403 и
 * 200-HTML от Cloudflare проходили как «здоровые». В итоге после рестарта
 * контейнера сайт выбирал shikimori.one, все `res.json()` падали, и страницы
 * рисовались пустыми — при том что .io в этот момент отдавал данные.
 *
 * Запрос идёт с UA приложения (см. config.API_HEADERS): мимикрия под браузер,
 * наоборот, провоцирует челлендж Cloudflare и бан по IP.
 */
async function probeMirror(domain: string): Promise<MirrorProbeResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

  try {
    await shikimoriRateLimiter.acquire();
    const res = await fetch(`https://${domain}/api/animes/1`, {
      headers: API_HEADERS,
      signal: controller.signal,
      cache: "no-store",
    });
    const contentType = (res.headers.get("content-type") || "").toLowerCase();

    if (!res.ok) {
      // Тело 403/429 часто содержит объяснение («banned», «blocked»), и оно
      // нужно, чтобы отличить бан по IP от лежащего бэкенда.
      let body = "";
      try {
        body = await res.text();
      } catch {
        body = "";
      }
      return {
        domain,
        healthy: false,
        status: res.status,
        contentType,
        reason: `http-${res.status}`,
        banned: res.status === 403 || res.status === 429 || BAN_MARKERS.test(body),
        detail: snippet(body),
      };
    }

    const body = await res.text();
    let isJson = false;
    try {
      JSON.parse(body);
      isJson = true;
    } catch {
      isJson = false;
    }

    if (!isJson) {
      return {
        domain,
        healthy: false,
        status: res.status,
        contentType,
        reason: contentType.includes("html") ? "html-вместо-json" : "не-json",
        banned: BAN_MARKERS.test(body),
        detail: snippet(body),
      };
    }

    return { domain, healthy: true, status: res.status, contentType, reason: "ok", banned: false };
  } catch (error: any) {
    const aborted = error?.name === "AbortError";
    return {
      domain,
      healthy: false,
      status: null,
      contentType: null,
      reason: aborted ? "timeout" : "network",
      banned: false,
    };
  } finally {
    clearTimeout(timer);
  }
}

/** Опросить все зеркала «как есть» — без учёта cooldown и активного домена. */
export async function probeShikimoriMirrors(): Promise<MirrorProbeResult[]> {
  // Последовательно, а не Promise.all: четыре параллельные пробы — это всплеск
  // сверх лимита, а лимит у Shikimori считается на IP.
  const results: MirrorProbeResult[] = [];
  for (const domain of SHIKIMORI_MIRROR_DOMAINS) {
    results.push(await probeMirror(domain));
  }
  return results;
}

let lastProbeResults: MirrorProbeResult[] = [];

/** Результат последней автоматической проверки (для диагностики). */
export function getLastMirrorProbeResults(): MirrorProbeResult[] {
  return lastProbeResults;
}

/** Опросить все зеркала и выбрать первое живое по приоритету. */
export async function resolveShikimoriMirror(): Promise<string> {
  if (FORCED_DOMAIN) return activeDomain;
  if (inflight) return inflight;

  inflight = (async () => {
    const probed = await probeShikimoriMirrors();
    lastProbeResults = probed;

    const best = probed.find(p => p.healthy)?.domain;
    if (best && best !== activeDomain) {
      console.log(`[Shikimori] Смена зеркала: ${activeDomain} → ${best}`);
      activeDomain = best;
    } else if (!best) {
      console.warn(
        `[Shikimori] Ни одно зеркало не отдало данные (${probed
          .map(p => `${p.domain}: ${p.reason}`)
          .join(", ")}); остаёмся на ${activeDomain}`,
      );
    }
    lastResolvedAt = Date.now();
    return activeDomain;
  })();

  inflight.finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Все зеркала ответили «бан/лимит» — значит блокировка на уровне IP. */
export function mirrorsLookBanned(results: MirrorProbeResult[]): boolean {
  return results.length > 0 && results.every(p => p.banned);
}

/**
 * Гарантировать, что зеркало выбрано, до первого сетевого запроса.
 *
 * Прогрев при старте процесса запускался «в фоне», поэтому первые запросы
 * холодного контейнера успевали уйти в дефолтный shikimori.one и вернуть
 * пустоту, даже когда живое зеркало уже было найдено. Теперь первый запрос
 * дожидается выбора (проба ограничена PROBE_TIMEOUT_MS на зеркало).
 */
export async function ensureShikimoriMirrorReady(): Promise<void> {
  if (FORCED_DOMAIN || lastResolvedAt) return;
  await resolveShikimoriMirror().catch(() => {});
}

/**
 * Вызывается после сбоя запроса: запускает фоновую перепроверку зеркал.
 * Не ждём её результата — провалившийся запрос всё равно уйдёт в fallback.
 */
export function noteShikimoriFailure(): void {
  if (FORCED_DOMAIN) return;
  const now = Date.now();
  if (now - lastProbeAttemptAt < PROBE_COOLDOWN_MS) return;
  // Только что перепроверяли и живых зеркал нет (бан/лежит всё) — не устраиваем
  // шторм проб: каждая проба это сетевые запросы к API, за которые и банят.
  if (lastResolvedAt && now - lastResolvedAt < PROBE_STORM_GUARD_MS) return;
  lastProbeAttemptAt = now;
  void resolveShikimoriMirror().catch(() => {});
}

/**
 * Вызывается перед очередным запросом: если зеркала давно не проверялись,
 * перепроверяем в фоне (в т.ч. чтобы вернуться на приоритетный .one).
 */
export function maybeRefreshShikimoriMirror(): void {
  if (FORCED_DOMAIN) return;
  const now = Date.now();
  if (now - lastProbeAttemptAt < PROBE_COOLDOWN_MS) return;
  if (lastResolvedAt && now - lastResolvedAt < PROBE_REFRESH_MS) return;
  lastProbeAttemptAt = now;
  void resolveShikimoriMirror().catch(() => {});
}

// Прогрев при старте процесса: до первых запросов выбрать живое зеркало.
// В тестах сеть не трогаем — тесты ожидают канонический .one.
if (process.env.NODE_ENV !== "test") {
  lastProbeAttemptAt = Date.now();
  void resolveShikimoriMirror().catch(() => {});
}
