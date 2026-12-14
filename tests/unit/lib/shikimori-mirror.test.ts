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
