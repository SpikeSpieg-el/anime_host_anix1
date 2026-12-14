/**
 * Shikimori: все API-запросы обязаны идти через систему зеркал.
 *
 * 14.12.2026 shikimori.one перестал отвечать, и сайт частично «сломался»:
 * главная и страницы тайтлов работали (lib/shikimori ходит через
 * shikimoriFetch и уже переключился на .io), а всё, что дёргало
 * `fetch("https://shikimori.one/api/...")` напрямую, молча отдавало пустоту —
 * например `/api/anime-batch` возвращал `{ anime: [] }`, из-за чего пропадали
 * постеры в истории и данные в модалке баннера. Таких мест было 17 в 10 файлах.
 *
 * Этот тест держит инвариант: канонический origin допустим только как СТРОКА
 * внутри shikimoriFetch/toActiveShikimoriOrigin (они подменяют его на живое
 * зеркало), но не как аргумент голого fetch.
 */
import { readFileSync, readdirSync, statSync } from "node:fs"
import path from "node:path"
import { afterEach, describe, expect, it, vi } from "vitest"
import { toActiveShikimoriOrigin } from "@/lib/shikimori/mirror"

const ROOT = process.cwd()
const SCANNED_DIRS = ["app", "lib", "components"]
const SKIP_DIRS = new Set(["node_modules", ".next", "coverage", "dist", "build"])

/** fetch(... "https://shikimori.one/api/...") без зеркала — ошибка. */
const RAW_FETCH = /fetch\(\s*(?:toActiveShikimoriOrigin\(\s*)?["'`]https:\/\/shikimori\.one\/api/

function sourceFiles(dir: string): string[] {
  const absolute = path.join(ROOT, dir)
  const files: string[] = []
  for (const entry of readdirSync(absolute)) {
    if (SKIP_DIRS.has(entry)) continue
    const full = path.join(absolute, entry)
    if (statSync(full).isDirectory()) {
      files.push(...sourceFiles(path.relative(ROOT, full)))
    } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) {
      files.push(full)
    }
  }
  return files
}

describe("API Shikimori всегда через зеркало", () => {
  it("в app/lib/components нет голых fetch к shikimori.one/api", () => {
    const offenders = SCANNED_DIRS
      .flatMap(sourceFiles)
      .filter((file) => RAW_FETCH.test(readFileSync(file, "utf8")))
      .map((file) => path.relative(ROOT, file))

    expect(offenders, "используйте shikimoriFetch из lib/shikimori/client").toEqual([])
  })
})

describe("toActiveShikimoriOrigin", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it("подменяет канонический origin на зафиксированное зеркало", async () => {
    vi.stubEnv("SHIKIMORI_DOMAIN", "shikimori.io")
    vi.resetModules()
    const { toActiveShikimoriOrigin: rewrite, getShikimoriDomain } = await import("@/lib/shikimori/mirror")

    expect(getShikimoriDomain()).toBe("shikimori.io")
    expect(rewrite("https://shikimori.one/api/animes/21")).toBe("https://shikimori.io/api/animes/21")
    expect(rewrite("https://shikimori.one/api/animes?ids=1,2&limit=2"))
      .toBe("https://shikimori.io/api/animes?ids=1,2&limit=2")
  })

  it("не трогает чужие origin и уже подменённые адреса", async () => {
    vi.stubEnv("SHIKIMORI_DOMAIN", "shikimori.io")
    vi.resetModules()
    const { toActiveShikimoriOrigin: rewrite } = await import("@/lib/shikimori/mirror")

    expect(rewrite("https://shikimori.io/api/animes/21")).toBe("https://shikimori.io/api/animes/21")
    expect(rewrite("https://s4.anilist.co/file/x.jpg")).toBe("https://s4.anilist.co/file/x.jpg")
    expect(rewrite("https://api.telegram.org/bot123/sendMessage")).toBe("https://api.telegram.org/bot123/sendMessage")
  })

  it("без явного домена остаётся на приоритетном .one", async () => {
    vi.stubEnv("SHIKIMORI_DOMAIN", "")
    vi.stubEnv("SHIKIMORI_MIRRORS", "")
    vi.resetModules()
    const { toActiveShikimoriOrigin: rewrite, getShikimoriDomain } = await import("@/lib/shikimori/mirror")

    expect(getShikimoriDomain()).toBe("shikimori.one")
    expect(rewrite("https://shikimori.one/api/animes/21")).toBe("https://shikimori.one/api/animes/21")
  })
})

/**
 * Регресс 14.12.2026 (прод после редеплоя): главная без «Популярного» и
 * «Онгоингов», `/api/anime-batch` → `{ anime: [] }`, при этом shikimori.io
 * отдавал данные.
 *
 * Две причины, обе проверяются ниже:
 *  1. «живым» считалось зеркало с любым статусом ниже 500, а Cloudflare на .one
 *     отвечает 403 или 200 со страницей-челленджем — сайт застревал на мёртвом
 *     домене, JSON не разбирался, списки молча становились пустыми;
 *  2. запросы шли с браузерным User-Agent. Документация Shikimori: «Don't mimic
 *     a browser. Your IP address may be banned if you use API without properly
 *     set User-Agent header» — то есть прямой риск бана адреса сервера.
 */
describe("выбор живого зеркала Shikimori", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  function fastLimits() {
    // В тестах темп не нужен: проверяем логику, а не 4 rps.
    vi.stubEnv("SHIKIMORI_RATE_LIMIT_RPS", "1000")
    vi.stubEnv("SHIKIMORI_RATE_LIMIT_RPM", "1000")
  }

  function stubMirrorFetch(handlers: Record<string, () => Response>) {
    const fetch = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const host = new URL(String(input)).host
      const handler = handlers[host]
      if (!handler) throw new TypeError("fetch failed")
      return handler()
    })
    vi.stubGlobal("fetch", fetch)
    return fetch
  }

  it("не считает живым зеркало с HTML-челленджем (200) и зеркало с 403", async () => {
    fastLimits()
    vi.stubEnv("SHIKIMORI_DOMAIN", "")
    vi.stubEnv("SHIKIMORI_MIRRORS", "")
    vi.resetModules()

    stubMirrorFetch({
      "shikimori.one": () => new Response("<html>Just a moment…</html>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
      "shikimori.me": () => new Response("forbidden", { status: 403 }),
      "shikimori.io": () => new Response(JSON.stringify({ id: 1, name: "One Piece" }), {
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8" },
      }),
      // .org не стабим: он падает в TypeError — это «сеть недоступна»
    })

    const { resolveShikimoriMirror, getShikimoriDomain, probeShikimoriMirrors } =
      await import("@/lib/shikimori/mirror")

    const probes = await probeShikimoriMirrors()
    expect(probes.find((p) => p.domain === "shikimori.one")?.healthy).toBe(false)
    expect(probes.find((p) => p.domain === "shikimori.one")?.reason).toBe("html-вместо-json")
    expect(probes.find((p) => p.domain === "shikimori.me")?.healthy).toBe(false)
    expect(probes.find((p) => p.domain === "shikimori.me")?.banned).toBe(true)
    expect(probes.find((p) => p.domain === "shikimori.io")?.healthy).toBe(true)

    await resolveShikimoriMirror()
    expect(getShikimoriDomain()).toBe("shikimori.io")
  })

  it("shikimoriFetch сам переезжает на живое зеркало и отдаёт данные с первого запроса", async () => {
    fastLimits()
    vi.stubEnv("SHIKIMORI_DOMAIN", "")
    vi.stubEnv("SHIKIMORI_MIRRORS", "")
    vi.resetModules()

    const fetch = stubMirrorFetch({
      "shikimori.one": () => new Response("<html>Attention Required! | Cloudflare</html>", {
        status: 403,
        headers: { "content-type": "text/html" },
      }),
      "shikimori.io": () => new Response(JSON.stringify([{ id: 21, name: "One Piece" }]), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    })

    const { shikimoriFetch } = await import("@/lib/shikimori/client")
    const res = await shikimoriFetch("https://shikimori.one/api/animes?ids=21&limit=1")

    expect(res.ok).toBe(true)
    expect(await res.json()).toEqual([{ id: 21, name: "One Piece" }])
    const hosts = fetch.mock.calls.map((call) => new URL(String(call[0])).host)
    expect(hosts).toContain("shikimori.io")
    expect(hosts[hosts.length - 1]).toBe("shikimori.io")
  })

  it("404 по конкретному тайтлу не считается поломкой зеркала", async () => {
    fastLimits()
    vi.stubEnv("SHIKIMORI_DOMAIN", "shikimori.io")
    vi.resetModules()

    const fetch = stubMirrorFetch({
      "shikimori.io": () => new Response("Not Found", { status: 404 }),
    })

    const { shikimoriFetch } = await import("@/lib/shikimori/client")
    const res = await shikimoriFetch("https://shikimori.one/api/animes/40750")

    expect(res.status).toBe(404)
    // Одна попытка: 404 — валидный ответ, перепроверять зеркала незачем.
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it("ходит в API с UA приложения, а не под браузер", async () => {
    fastLimits()
    vi.stubEnv("SHIKIMORI_DOMAIN", "shikimori.io")
    vi.resetModules()

    const fetch = stubMirrorFetch({
      "shikimori.io": () => new Response(JSON.stringify({ id: 21 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    })

    const { shikimoriFetch } = await import("@/lib/shikimori/client")
    await shikimoriFetch("https://shikimori.one/api/animes/21")

    const headers = (fetch.mock.calls[0][1] as RequestInit).headers as Record<string, string>
    expect(headers["User-Agent"]).toContain("weeb-x.com")
    expect(headers["User-Agent"]).not.toMatch(/Chrome|Safari|Mozilla/i)
  })

  it("429 с Retry-After ставит все запросы на паузу", async () => {
    fastLimits()
    vi.stubEnv("SHIKIMORI_DOMAIN", "shikimori.io")
    vi.resetModules()

    stubMirrorFetch({
      "shikimori.io": () => new Response("slow down", {
        status: 429,
        headers: { "retry-after": "7" },
      }),
    })

    const { shikimoriFetch } = await import("@/lib/shikimori/client")
    const { shikimoriRateLimiter } = await import("@/lib/shikimori/rate-limit")

    const res = await shikimoriFetch("https://shikimori.one/api/animes/21")

    expect(res.status).toBe(429)
    expect(shikimoriRateLimiter.pausedForMs()).toBeGreaterThan(5_000)
  })
})
