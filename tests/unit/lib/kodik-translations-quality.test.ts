/**
 * Стартовый ярус качества в ссылке на плеер Kodik.
 *
 * Контекст. В iframe раньше уходил `quality=720`, а в ссылке из API стоял
 * суффикс `/720p` — то есть 720 был захардкожен дважды. Параметр `quality`
 * Kodik не читает вообще (в его iframe-API нет команды качества, а `/ftor`
 * отдаёт по одному манифесту на ярус), поэтому единственное, чем мы реально
 * управляем, — суффикс `/<N>p` в самой ссылке.
 *
 * Правило: ярус берётся из данных Kodik (метка качества релиза и/или ссылка),
 * а не из константы. Ниже — реальные формы ответа API, снятые с kodik-api.com.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const searchResponse = {
  total: 2,
  time: "0.01",
  results: [
    {
      id: "serial-123",
      type: "anime-serial",
      // Kodik кладёт в link свой «рекомендуемый» ярус — обычно 720p.
      link: "//kodikplayer.com/serial/123/hash123/720p",
      title: "Тайтл",
      translation: { id: "609", title: "AniDUB", type: "voice" },
      episodes_count: 12,
      quality: "BDRip 1080p",
      seasons: { "1": { episodes: { "1": "//kodikplayer.com/serial/123/hash123/720p/1" } } },
    },
    {
      id: "serial-124",
      type: "anime-serial",
      link: "//kodikplayer.com/serial/124/hash124/720p",
      title: "Тайтл",
      translation: { id: "610", title: "AniLibria.TV", type: "voice" },
      episodes_count: 12,
      quality: "WEB-DL 720p",
      seasons: {},
    },
  ],
}

let kodikSearch: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.resetModules()
  kodikSearch = vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => searchResponse,
  }))
  vi.stubGlobal("fetch", kodikSearch)
  vi.stubEnv("KODIK_API_TOKEN", "test-token")
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

async function loadTranslations() {
  const { getAnimeTranslationsResult } = await import("@/lib/kodik")
  return getAnimeTranslationsResult("21", "Тайтл")
}

describe("getAnimeTranslationsResult: стартовый ярус ссылки", () => {
  it("поднимает ярус до 1080, когда это заявлено в метке качества", async () => {
    const { translations } = await loadTranslations()
    const anidub = translations.find((t) => t.translationId === "609")

    expect(anidub?.quality).toBe("BDRip 1080p")
    expect(anidub?.playerLink).toBe("//kodikplayer.com/serial/123/hash123/1080p")
  })

  it("оставляет 720 там, где источник выше не заявляет", async () => {
    const { translations } = await loadTranslations()
    const anilibria = translations.find((t) => t.translationId === "610")

    expect(anilibria?.playerLink).toBe("//kodikplayer.com/serial/124/hash124/720p")
  })

  it("не выдумывает ярус, если метка без разрешения", async () => {
    kodikSearch.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ...searchResponse,
        results: [{ ...searchResponse.results[0], quality: "BDRip" }],
      }),
    }))

    const { translations } = await loadTranslations()
    // «BDRip» без цифр — ярус неизвестен, оставляем то, что дал сам Kodik.
    expect(translations[0].playerLink).toBe("//kodikplayer.com/serial/123/hash123/720p")
  })
})
