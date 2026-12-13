/**
 * Регрессия: на холодном кэше CoverProvider (первый заход с главной)
 * расписание оставалось с шики-заглушкой missing_original.jpg навсегда.
 *
 * ScheduleClient после preloadBatch перечитывал постеры через
 * getFromCache — замыкание на состояние кэша ДО батча, то есть пустое.
 * Итог в прод-браузере: «[ScheduleClient] Updated 0 posters for day N»,
 * день помечался loaded, и повторной попытки не было. При тёплом
 * localStorage (прямой заход после первого) кэш к моменту чтения уже
 * был — поэтому «с главной не работает, напрямую работает».
 *
 * Фикс: preloadBatch возвращает карту id→poster, клиент применяет её
 * напрямую из результата промиса.
 */
import { act, createElement } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { CoverProvider } from "@/components/providers/cover-provider"
import { ScheduleClient } from "@/components/shared/schedule-client"
import type { Anime } from "@/lib/shikimori"

vi.mock("@/components/providers/bookmarks-provider", () => ({
  useBookmarks: () => ({
    items: [],
    isLoading: false,
    isSaved: () => false,
    add: vi.fn(),
    remove: vi.fn(),
    toggle: vi.fn(),
    toggleCompleted: vi.fn(),
  }),
}))

const MISSING = "https://shikimori.one/assets/globals/missing_original.jpg"
const REAL = "https://s4.anilist.co/file/anilistcdn/media/anime/cover/large/bx190327-riJNCFL7w9y4.jpg"

const anime: Anime = {
  id: "61469",
  shikimoriId: "61469",
  title: "Стальной шар",
  originalTitle: "Steel Ball Run",
  poster: MISSING,
  rating: 8.5,
  year: 2026,
  episodesCurrent: 3,
  episodesTotal: 12,
  status: "Ongoing",
  description: "",
  genres: [],
  quality: "TV",
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true)
  window.localStorage.clear()
  // jsdom не умеет scrollIntoView, ScheduleClient дёргает его на монтировании
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse((init?.body as string) || "{}")
      const animes = (body.animes || []) as Array<{ id: string }>
      // небольшая задержка, как холодный /api/posters в проде
      await new Promise((r) => setTimeout(r, 30))
      return {
        ok: true,
        status: 200,
        json: async () => ({ posters: animes.map((a) => ({ id: a.id, poster: REAL })) }),
      }
    }),
  )
  host = document.createElement("div")
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe("ScheduleClient / подгрузка постеров на холодном кэше", () => {
  it("применяет постеры из батча, а не остаётся на missing_original", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})
    // все дни недели — один тайтл с отсутствующей обложкой на Shikimori
    const schedule = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [d, [anime]]))

    await act(async () => {
      root.render(
        createElement(
          CoverProvider,
          null,
          createElement(ScheduleClient, { schedule }),
        ),
      )
    })
    // таймеры 500/800/1100 мс + мок-фе́тч 30 мс
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1800))
    })

    const updatedLines = logSpy.mock.calls.map((c) => String(c[0]))
    expect(updatedLines.some((l) => /Updated [1-9]\d* posters/.test(l))).toBe(true)

    const img = host.querySelector("img")
    expect(img?.getAttribute("src") || "").toContain("anilist.co")
  })
})
