import { NextResponse } from 'next/server'
import { BASE_URL } from '@/lib/shikimori/config'
import {
  getShikimoriDomain,
  mirrorsLookBanned,
  probeShikimoriMirrors,
  SHIKIMORI_MIRROR_DOMAINS,
} from '@/lib/shikimori/mirror'
import { shikimoriFetch } from '@/lib/shikimori/client'
import { shikimoriRateLimiter } from '@/lib/shikimori/rate-limit'

/**
 * Диагностика Shikimori: какие зеркала реально отдают API и не забанен ли IP.
 *
 * Зачем публичная ручка. 14.12.2026 прод отдавал пустые списки (главная без
 * «Популярного» и «Онгоингов», `/api/anime-batch` → `{ anime: [] }`), при этом
 * снаружи невозможно было понять причину: сайт живой, данные не приходят.
 * Гадать по логам Coolify — плохой путь; теперь ручка из самого контейнера
 * показывает, какое зеркало выбрано, что ответило каждое и чем именно.
 *
 * Ответ содержит только публичные домены, HTTP-статусы и короткие обрывки
 * страниц-ошибок. Ключи, токены и переменные окружения не выводятся.
 *
 *   /api/health/shikimori          — состояние зеркал
 *   /api/health/shikimori?ip=1     — плюс внешний IP контейнера (проверка,
 *                                    совпадает ли он с ожидаемым адресом)
 */
export const dynamic = 'force-dynamic'
export const revalidate = 0
export const runtime = 'nodejs'

async function outboundIp(): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 3_000)
  try {
    const res = await fetch('https://api.ipify.org?format=json', {
      cache: 'no-store',
      signal: controller.signal,
    })
    if (!res.ok) return null
    const data = (await res.json()) as { ip?: string }
    return data.ip ?? null
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export async function GET(request: Request) {
  const startedAt = Date.now()
  const wantIp = new URL(request.url).searchParams.get('ip') === '1'

  // Свежая проверка всех зеркал — без учёта cooldown и текущего выбора.
  const probes = await probeShikimoriMirrors().catch(() => [])
  const healthy = probes.filter((probe) => probe.healthy).map((probe) => probe.domain)

  // Контрольный запрос тем же путём, которым ходит сайт.
  let sample:
    | { ok: boolean; status: number; contentType: string | null; bytes: number; head: string }
    | { ok: false; error: string } = { ok: false, error: 'not-run' }
  try {
    const res = await shikimoriFetch(`${BASE_URL}/animes/21`, {
      cache: 'no-store',
      next: { revalidate: 0 },
    })
    const text = await res.text()
    sample = {
      ok: res.ok,
      status: res.status,
      contentType: res.headers.get('content-type'),
      bytes: text.length,
      head: text.replace(/\s+/g, ' ').slice(0, 120),
    }
  } catch (error) {
    sample = { ok: false, error: error instanceof Error ? error.message : String(error) }
  }

  /**
   * Односложный вывод, чтобы не расшифровывать таблицу:
   *  ok      — хотя бы одно зеркало отдаёт данные;
   *  banned  — все зеркала ответили 403/429 или «banned/blocked» => блокировка по IP;
   *  network — ни одно зеркало не ответило вообще (сеть контейнера/файрвол);
   *  no-json — отвечают, но не данными (челлендж, заглушка, другой контент).
   */
  const verdict = healthy.length > 0
    ? 'ok'
    : mirrorsLookBanned(probes)
      ? 'banned'
      : probes.length > 0 && probes.every((probe) => probe.status === null)
        ? 'network'
        : 'no-json'

  return NextResponse.json(
    {
      verdict,
      activeDomain: getShikimoriDomain(),
      pinnedByEnv: Boolean((process.env.SHIKIMORI_DOMAIN || '').trim()),
      mirrors: SHIKIMORI_MIRROR_DOMAINS,
      healthy,
      probes,
      sample,
      rateLimit: {
        usedLastMinute: shikimoriRateLimiter.countLastMinute(),
        pausedForMs: shikimoriRateLimiter.pausedForMs(),
      },
      outboundIp: wantIp ? await outboundIp() : undefined,
      elapsedMs: Date.now() - startedAt,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
