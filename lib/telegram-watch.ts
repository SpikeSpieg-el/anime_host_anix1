export const TELEGRAM_CHANNEL = "https://t.me/Weebix"

export type TelegramPlacement = "header" | "waiting" | "ending"

// Public Telegram links only. A malformed build setting must not break playback.
function readLinks(): Record<string, unknown> {
  try {
    const links = JSON.parse(process.env.NEXT_PUBLIC_TELEGRAM_WATCH_LINKS || "{}")
    if (links && typeof links === "object" && !Array.isArray(links)) return links
  } catch { /* Use the site's existing Telegram destination. */ }
  return {}
}

const links = readLinks()

export function watchTelegramLink(id: string, placement: TelegramPlacement) {
  for (const campaign of [`${id}_${placement}`, id, placement, "default"]) {
    const href = links[campaign]
    if (typeof href === "string" && /^https:\/\/t\.me\/(?:\+[\w-]+|[a-zA-Z][\w]{3,31})$/.test(href)) {
      return { href, campaign }
    }
  }
  return { href: TELEGRAM_CHANNEL, campaign: "weebix" }
}

export function nearEpisodeEnd({ currentTime, duration }: { currentTime?: number; duration?: number }) {
  return duration !== undefined && duration >= 120 && currentTime !== undefined &&
    currentTime >= duration * 0.9 && currentTime <= duration
}
