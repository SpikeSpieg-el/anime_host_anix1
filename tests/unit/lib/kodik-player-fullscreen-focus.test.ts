/**
 * Регресс: кнопка «полный экран» в самом плеере Kodik не нажималась.
 * Раньше прозрачный оверлей поверх iframe возвращался через 3.5 с, потому что
 * действия внутри iframe до родителя не доходят; теперь оверлей убран, UI
 * прячется, а клики по iframe доходят до контролов Kodik. Пока фокус в iframe,
 * UI не прячется.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { act, createElement, type ComponentProps } from "react"
import { createRoot, type Root } from "react-dom/client"
import { KodikPlayer } from "@/components/watch/kodik-player"

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const UI_HIDE_DELAY = 3500

function stubFetch() {
  const translations = [
    {
      id: "material-1",
      translationId: "640",
      title: "AniLibria",
      type: "voice",
      quality: "720p",
      episodesCount: 12,
      playerLink: "/embed/test-token-abc123",
      seasons: { "1": { episodes: { "1": "" } } },
    },
  ]
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/player/translations")) {
        return { ok: true, status: 200, json: async () => ({ translations }) }
      }
      return { ok: false, status: 500, json: async () => ({}) }
    })
  )
}

/** UI виден, пока хоть одна зона двойного тапа (z-30) в opacity-100. */
function uiVisible(container: HTMLElement): boolean {
  const zones = container.querySelectorAll("div.z-30")
  return Array.from(zones).some((el) => el.className.includes("opacity-100"))
}

describe("KodikPlayer: фокус в iframe не даёт спрятать UI", () => {
  let root: Root | null = null
  let container: HTMLDivElement | null = null

  beforeEach(() => {
    stubFetch()
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
    }
    container?.remove()
    root = null
    container = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function mountAndStart() {
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        createElement(KodikPlayer, {
          shikimoriId: "21",
          title: "One Piece",
          poster: "",
          episode: 1,
          maxEpisode: 12,
        } as ComponentProps<typeof KodikPlayer>)
      )
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    const start = Array.from(container.querySelectorAll("button")).find((el) =>
      (el.textContent || "").includes("Смотреть 1 серию")
    )
    if (start) {
      await act(async () => {
        start.dispatchEvent(new MouseEvent("click", { bubbles: true }))
      })
    }
    return container
  }

  it("без фокуса в iframe UI прячется через 3.5 с", async () => {
    const el = await mountAndStart()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UI_HIDE_DELAY + 100)
    })
    expect(uiVisible(el)).toBe(false)
  })

  it("при фокусе в iframe UI не прячется, даже после таймаута", async () => {
    const el = await mountAndStart()
    const frame = el.querySelector("iframe") as HTMLIFrameElement
    expect(frame).not.toBeNull()

    await act(async () => {
      frame.focus()
      window.dispatchEvent(new Event("blur"))
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UI_HIDE_DELAY * 3)
    })
    expect(uiVisible(el)).toBe(true)
  })
})
