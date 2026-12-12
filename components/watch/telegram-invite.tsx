"use client"

import { useEffect, useRef } from "react"
import { ArrowUpRight, Send, X } from "lucide-react"
import { useConsent } from "@/components/providers/consent-provider"
import { isAnalyticsEnabled, trackEvent } from "@/lib/analytics"
import { watchTelegramLink, type TelegramPlacement } from "@/lib/telegram-watch"

interface Props {
  animeId: string
  title: string
  status: string
  placement: TelegramPlacement
  onClose: () => void
}

export function TelegramInvite({ animeId, title, status, placement, onClose }: Props) {
  const { consent } = useConsent()
  const link = useRef<HTMLAnchorElement>(null)
  const seen = useRef(false)
  const { href, campaign } = watchTelegramLink(animeId, placement)
  const data = { shikimori_id: animeId, status, placement, campaign }

  useEffect(() => {
    const node = link.current
    if (!node || !consent?.analytics || seen.current || !window.IntersectionObserver) return
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < 0.5 || seen.current || !isAnalyticsEnabled()) return
      seen.current = true
      trackEvent("telegram_watch_view", { shikimori_id: animeId, status, placement, campaign })
      observer.disconnect()
    }, { threshold: 0.5 })
    observer.observe(node)
    return () => observer.disconnect()
  }, [animeId, status, placement, campaign, consent?.analytics])

  const compact = placement === "header"
  const label = status === "Announcement" ? "Ждёте премьеру?" : status === "Ongoing" ? "Ждёте продолжения?" : "Понравилось аниме?"
  const message = placement === "waiting"
    ? "Пока ждёте серию, загляните в канал Weebx. Для подписки не нужен аккаунт на сайте."
    : "Оставайтесь с Weebx после просмотра — подпишитесь на наш канал."
  return (
    <div data-track="off" className={compact ? "flex items-center" : "flex items-center gap-2 rounded-2xl border border-sky-500/30 bg-sky-500/10 p-3 sm:p-4"}>
      <a
        ref={link}
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          if (!seen.current && isAnalyticsEnabled()) {
            seen.current = true
            trackEvent("telegram_watch_view", data)
          }
          trackEvent("telegram_watch_click", data)
          onClose()
        }}
        className={compact ? "inline-flex items-center gap-2 rounded-xl bg-sky-700 px-3 py-2.5 text-xs sm:text-sm font-semibold text-white hover:bg-sky-800" : "group flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"}
      >
        {!compact && (
          <span className="min-w-0 text-sm">
            <strong className="block truncate">{title}</strong>
            {message}
          </span>
        )}
        <span className={compact ? "contents" : "inline-flex w-fit shrink-0 items-center gap-2 rounded-xl bg-sky-700 px-4 py-2.5 text-sm font-semibold text-white group-hover:bg-sky-800"}>
          <Send aria-hidden className="size-4 shrink-0" />
          {compact ? `${label} Weebx в Telegram` : "Подписаться в Telegram"}
          <ArrowUpRight aria-hidden className="size-4 shrink-0" />
        </span>
      </a>
      {!compact && (
        <button type="button" className="self-start rounded-lg p-2 hover:bg-sky-500/15" aria-label="Скрыть приглашение в Telegram" onClick={() => {
          trackEvent("telegram_watch_dismiss", data)
          onClose()
        }}>
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}
