"use client"

import { ArrowUpRight, Send } from "lucide-react"
import { AnalyticsEvent, trackEvent } from "@/lib/analytics"
import { TELEGRAM_CHANNEL } from "@/lib/telegram-watch"

export function TelegramChannelLink({ location }: { location: "subscriptions" | "link_guest" | "link" | "linked" }) {
  return (
    <a href={TELEGRAM_CHANNEL} target="_blank" rel="noopener noreferrer" data-track="off"
      onClick={() => trackEvent(AnalyticsEvent.SOCIAL_CLICK, { platform: "telegram", location })}
      className="flex items-center gap-3 rounded-xl border border-sky-500/25 bg-sky-500/10 p-3 text-left text-sm transition-colors hover:bg-sky-500/15">
      <Send aria-hidden className="size-5 shrink-0 text-sky-700 dark:text-sky-400" />
      <span className="flex-1">
        <strong className="block text-sky-800 dark:text-sky-300">Канал Weebx · @Weebix</strong>
        <span className="text-xs text-muted-foreground">Можно подписаться без привязки аккаунта к боту.</span>
      </span>
      <ArrowUpRight aria-hidden className="size-4 shrink-0" />
    </a>
  )
}
