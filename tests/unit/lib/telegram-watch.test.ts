import { describe, expect, it, vi } from "vitest"
import { nearEpisodeEnd } from "@/lib/telegram-watch"

async function configured(value: string) {
  vi.resetModules()
  vi.stubEnv("NEXT_PUBLIC_TELEGRAM_WATCH_LINKS", value)
  return (await import("@/lib/telegram-watch")).watchTelegramLink
}

describe("watch Telegram campaigns", () => {
  it("prefers the most specific invite and retains the campaign label", async () => {
    const link = await configured(JSON.stringify({
      "61987_header": "https://t.me/+title-header",
      "61987": "https://t.me/+title",
      ending: "https://t.me/+ending",
      default: "https://t.me/MyChannel",
    }))
    expect(link("61987", "header")).toEqual({ campaign: "61987_header", href: "https://t.me/+title-header" })
    expect(link("61987", "ending").campaign).toBe("61987")
    expect(link("63240", "ending").campaign).toBe("ending")
    expect(link("63240", "waiting").campaign).toBe("default")
  })

  it.each(["{", "null", '{"default":"https://t.me.example.org/Weebix"}', '{"default":"javascript:alert(1)"}'])("fails safely for %s", async value => {
    const link = await configured(value)
    expect(link("61987", "header").href).toBe("https://t.me/Weebix")
  })

  it("only triggers in the final tenth of a full episode", () => {
    expect(nearEpisodeEnd({})).toBe(false)
    expect(nearEpisodeEnd({ currentTime: 30, duration: 30 })).toBe(false)
    expect(nearEpisodeEnd({ currentTime: 899, duration: 1000 })).toBe(false)
    expect(nearEpisodeEnd({ currentTime: 900, duration: 1000 })).toBe(true)
    expect(nearEpisodeEnd({ currentTime: 1001, duration: 1000 })).toBe(false)
  })
})
