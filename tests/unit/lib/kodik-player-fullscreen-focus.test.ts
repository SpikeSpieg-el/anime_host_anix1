/**
 * Регресс: кнопка «полный экран» в самом плеере Kodik не нажималась.
 * Прозрачный оверлей поверх iframe возвращался через 3.5 с, потому что
 * действия внутри iframe до родителя не доходят. Пока фокус в iframe,
 * UI (и оверлей, и зоны) не должны прятаться.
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

/** Оверлей (z-20) перехватывает клики, когда UI скрыт: там pointer-events-auto. */
function overlayCapturesClicks(container: HTMLElement): boolean {
  const overlay = container.querySelector(".z-20.absolute.inset-0")
  return !!overlay && overlay.className.includes("pointer-events-auto")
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

  it("без фокуса в iframe UI прячется через 3.5 с и оверлей снова ловит клики", async () => {
    const el = await mountAndStart()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(UI_HIDE_DELAY + 100)
    })
    expect(overlayCapturesClicks(el)).toBe(true)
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
    expect(overlayCapturesClicks(el)).toBe(false)
  })
})
