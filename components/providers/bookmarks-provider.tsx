"use client"

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, useRef } from "react"
import type { Anime } from "@/lib/shikimori"
import { supabase, updateAccountStats } from "@/lib/supabase"
import { useAuth } from "@/components/auth/auth-provider"
import { activityRecorder } from "./account-stats-recorder"
import { AnalyticsEvent } from "@/lib/analytics"
import { loggers } from "@/lib/logger"
import { isPlaceholderPoster } from "@/lib/poster-url"

type BookmarkAnime = Anime & {
  is_completed?: boolean
  created_at?: string
}

type BookmarksContextValue = {
  items: BookmarkAnime[]
  isLoading: boolean
  isSaved: (id: string) => boolean
  add: (anime: BookmarkAnime) => void
  remove: (id: string) => void
  toggle: (anime: BookmarkAnime) => void
  toggleCompleted: (id: string) => void
}

const BookmarksContext = createContext<BookmarksContextValue | null>(null)

const STORAGE_KEY = "bookmarks_v1"

function safeParseBookmarks(raw: string | null): BookmarkAnime[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as BookmarkAnime[]
    if (!Array.isArray(parsed)) return []
    return parsed.filter((a) => a && typeof a === "object" && typeof (a as any).id === "string")
  } catch {
    return []
  }
}

export function BookmarksProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<BookmarkAnime[]>([])
  const [isLoading, setIsLoading] = useState(true)
  const abortControllerRef = useRef<AbortController | null>(null)
  const { user } = useAuth() // Получаем юзера

  // 1. Загрузка данных
  useEffect(() => {
    let isMounted = true
    
    async function fetchBookmarks() {
      if (!isMounted) return
      
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }
      abortControllerRef.current = new AbortController()
      const signal = abortControllerRef.current.signal

      setIsLoading(true)
      try {
        if (user) {
          // Если залогинен - берем из Supabase
          if (signal.aborted) return
          const { data } = await supabase
            .from('bookmarks')
            .select('anime_data, is_completed, created_at')
            .eq('user_id', user.id)
            .order('created_at', { ascending: false })
          
          if (signal.aborted) return
          if (data && isMounted) {
            const remoteItems = data.map((row: any) => ({
              ...row.anime_data,
              // старые снимки с data:-заглушкой: чистим в памяти, карточка
              // догиружит настоящую обложку (см. AnimeCard)
              poster: isPlaceholderPoster(row.anime_data?.poster) ? "" : row.anime_data?.poster,
              is_completed: row.is_completed || false,
              created_at: row.created_at
            }))
            setItems(remoteItems)
          }
        } else {
          // Если нет - из LocalStorage (сортируем новые первыми)
          if (isMounted) {
            const local = safeParseBookmarks(window.localStorage.getItem(STORAGE_KEY)).map(
              (a) => ({ ...a, poster: isPlaceholderPoster(a.poster) ? "" : a.poster }),
            )
            local.sort((a, b) => {
              if (!a.created_at && !b.created_at) return 0
              if (!a.created_at) return 1
              if (!b.created_at) return -1
              return new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
            })
            setItems(local)
          }
        }
      } catch (err: any) {
        if (err.name !== 'AbortError') {
          console.error('[BookmarksProvider] Error fetching bookmarks:', err)
        }
      } finally {
        if (isMounted) {
          setIsLoading(false)
        }
      }
    }

    fetchBookmarks()
    
    const handleFocus = () => {
      if (document.visibilityState === "visible") {
        fetchBookmarks()
      }
    }

    document.addEventListener("visibilitychange", handleFocus)
    window.addEventListener("focus", handleFocus)
    
    // Слушаем событие синхронизации после входа
    window.addEventListener("auth-synced", fetchBookmarks)

    // Слушаем обновление данных аниме от EpisodeUpdatesProvider
    // и обновляем устаревшие данные в закладках
    const handleAnimeDataRefreshed = (e: Event) => {
      const detail = (e as CustomEvent).detail as Record<string, { status: string; episodesCurrent: number; episodesTotal: number; title: string }> | undefined
      if (!detail) return

      setItems((prev) => {
        let changed = false
        const updated = prev.map((item) => {
          const fresh = detail[String(item.id)]
          if (!fresh) return item

          // Map Shikimori status to our internal status
          const internalStatus = fresh.status === 'anons' ? 'Announcement' : fresh.status === 'ongoing' ? 'Ongoing' : 'Completed'

          // Only update if something actually changed
          if (item.status === internalStatus && item.episodesCurrent === fresh.episodesCurrent && item.episodesTotal === fresh.episodesTotal) {
            return item
          }

          changed = true
          return {
            ...item,
            status: internalStatus,
            episodesCurrent: fresh.episodesCurrent,
            episodesTotal: fresh.episodesTotal,
            title: fresh.title || item.title,
          }
        })

        if (changed && user) {
          // Persist updated anime_data to DB for each changed bookmark
          updated.forEach((item) => {
            const fresh = detail[String(item.id)]
            if (!fresh) return
            const { status: _s, episodesCurrent: _ec, episodesTotal: _et, title: _t, ...restData } = item
            supabase
              .from('bookmarks')
              .update({ anime_data: { ...restData, status: item.status, episodesCurrent: item.episodesCurrent, episodesTotal: item.episodesTotal, title: item.title } })
              .match({ user_id: user.id, anime_id: item.id })
              .then(({ error }: { error: any }) => {
                if (error) loggers.bookmarks.error('Failed to refresh bookmark data:', error)
              })
          })
        }

        return changed ? updated : prev
      })
    }

    window.addEventListener("anime-data-refreshed", handleAnimeDataRefreshed as EventListener)

    return () => {
      isMounted = false
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }
      document.removeEventListener("visibilitychange", handleFocus)
      window.removeEventListener("focus", handleFocus)
      window.removeEventListener("auth-synced", fetchBookmarks)
      window.removeEventListener("anime-data-refreshed", handleAnimeDataRefreshed as EventListener)
    }
  }, [user?.id])

  // 2. Сохранение (LocalStorage для гостей + cookie для сервера)
  useEffect(() => {
    if (!user) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
    }
    // Синхронизируем ID закладок в cookies для сервера (и гости, и залогиненные) — чтобы «Для вас» их исключал
    const bookmarkIds = items.map((a) => a.id).join(",")
    document.cookie = `bookmark_ids=${bookmarkIds}; path=/; max-age=31536000; SameSite=Lax`
  }, [items, user?.id])

  const isSaved = useCallback(
    (id: string) => {
      return items.some((a) => a.id === id)
    },
    [items],
  )

  const add = useCallback(async (anime: BookmarkAnime) => {
    // Заглушку (data:/fallback/missing) в закладку не пишем: снимок в БД
    // жил бы вечно, а AnimeCard теперь по пустому poster один раз
    // догиружает настоящую обложку через CoverProvider.
    const cleanAnime: BookmarkAnime = {
      ...anime,
      poster: isPlaceholderPoster(anime.poster) ? "" : anime.poster,
    }
    setItems((prev) => {
      if (prev.some((a) => a.id === anime.id)) return prev
      return [cleanAnime, ...prev]
    })

    // Dispatch event for auth prompt (for guests)
    if (!user) {
      window.dispatchEvent(new CustomEvent('bookmark-added', { detail: { anime: cleanAnime } }))
    }

    if (user) {
      const { error } = await supabase.from('bookmarks').insert({
        user_id: user.id,
        anime_id: anime.id,
        anime_data: cleanAnime,
        created_at: new Date().toISOString()
      })
      if (error && error.code !== '23505') {
        loggers.bookmarks.error('Failed to add bookmark', error)
      } else if (!error) {
        // Обновляем статистику аккаунта
        const { data: currentStats } = await supabase
          .from('account_stats')
          .select('bookmarks_added')
          .eq('user_id', user.id)
          .single()
        const currentCount = currentStats?.bookmarks_added ?? 0
        await updateAccountStats(user.id, { bookmarksAdded: currentCount + 1 })
        window.dispatchEvent(new CustomEvent('account-stats-updated'))
      }
    }

    // Трекаем и для гостей: в Umami событие уходит анонимно,
    // запись в Supabase внутри recordActivity сама проверит userId.
    try {
      activityRecorder.recordActivity({ eventType: AnalyticsEvent.BOOKMARK_ADD, category: 'viewing', payload: { anime_id: anime.id } })
    } catch (e) {
      console.error("Error recording bookmark_add:", e)
    }
  }, [user?.id])

  const remove = useCallback(async (id: string) => {
    setItems((prev) => prev.filter((a) => a.id !== id))

    try {
      activityRecorder.recordActivity({ eventType: AnalyticsEvent.BOOKMARK_REMOVE, category: 'viewing', payload: { anime_id: id } })
    } catch (e) {
      console.error("Error recording bookmark_remove:", e)
    }

    if (user) {
      try {
        const { error } = await supabase.from('bookmarks').delete().match({ user_id: user.id, anime_id: id })
        if (!error) {
          // Обновляем статистику аккаунта
          const { data: currentStats } = await supabase
            .from('account_stats')
            .select('bookmarks_added')
            .eq('user_id', user.id)
            .single()
          const currentCount = currentStats?.bookmarks_added ?? 0
          await updateAccountStats(user.id, { bookmarksAdded: Math.max(0, currentCount - 1) })
          window.dispatchEvent(new CustomEvent('account-stats-updated'))
        }
      } catch (error) {
        loggers.bookmarks.error('Failed to remove bookmark', error)
      }
    }

    // Trigger episode updates recheck after bookmark removal
    setTimeout(() => {
      window.dispatchEvent(new CustomEvent('episode-updates-check-needed'))
    }, 500)
  }, [user?.id])

  const toggle = useCallback(async (anime: BookmarkAnime) => {
    // ВАЖНО: флаг считаем синхронно из текущего стейта, а не внутри
    // setItems-апдейтера (апдейтер выполняется позже, во время рендера,
    // поэтому старый `isAdded` всегда был false: добавление через toggle
    // писало DELETE в БД и не трекалось в аналитике).
    const alreadySaved = items.some((a) => a.id === anime.id)
    const isAdded = !alreadySaved
    // как в add(): заглушку в снимок закладки не пишем (см. комментарий там)
    const cleanAnime: BookmarkAnime = {
      ...anime,
      poster: isPlaceholderPoster(anime.poster) ? "" : anime.poster,
    }
    setItems((prev) => {
      if (alreadySaved) {
        return prev.filter((a) => a.id !== anime.id)
      }
      if (prev.some((a) => a.id === anime.id)) return prev
      return [cleanAnime, ...prev]
    })

    // Dispatch event for auth prompt (for guests when adding)
    if (isAdded && !user) {
      window.dispatchEvent(new CustomEvent('bookmark-added', { detail: { anime: cleanAnime } }))
    }

    try {
      activityRecorder.recordActivity({
        eventType: isAdded ? AnalyticsEvent.BOOKMARK_ADD : AnalyticsEvent.BOOKMARK_REMOVE,
        category: 'viewing',
        payload: { anime_id: anime.id },
      })
    } catch (e) {
      console.error("Error recording bookmark toggle:", e)
    }

    if (user) {
      if (isAdded) {
        const { error } = await supabase.from('bookmarks').insert({
          user_id: user.id,
          anime_id: anime.id,
          anime_data: cleanAnime,
          created_at: new Date().toISOString()
        })
        if (error && error.code !== '23505') {
          loggers.bookmarks.error('Failed to toggle bookmark (insert)', error)
        } else if (!error) {
          // Обновляем статистику аккаунта
          const { data: currentStats } = await supabase
            .from('account_stats')
            .select('bookmarks_added')
            .eq('user_id', user.id)
            .single()
          const currentCount = currentStats?.bookmarks_added ?? 0
          await updateAccountStats(user.id, { bookmarksAdded: currentCount + 1 })
          window.dispatchEvent(new CustomEvent('account-stats-updated'))
        }
      } else {
        const { error } = await supabase.from('bookmarks').delete().match({ user_id: user.id, anime_id: anime.id })
        if (error) {
          loggers.bookmarks.error('Failed to toggle bookmark (delete)', error)
        } else {
          // Обновляем статистику аккаунта
          const { data: currentStats } = await supabase
            .from('account_stats')
            .select('bookmarks_added')
            .eq('user_id', user.id)
            .single()
          const currentCount = currentStats?.bookmarks_added ?? 0
          await updateAccountStats(user.id, { bookmarksAdded: Math.max(0, currentCount - 1) })
          window.dispatchEvent(new CustomEvent('account-stats-updated'))
        }
      }
    }

    if (!isAdded) {
      // Trigger episode updates recheck after bookmark removal
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('episode-updates-check-needed'))
      }, 500)
    }
  }, [user?.id, items])

  const toggleCompleted = useCallback(async (id: string) => {
    setItems((prev) => 
      prev.map((anime) => 
        anime.id === id 
          ? { ...anime, is_completed: !anime.is_completed }
          : anime
      )
    )

    if (user) {
      const anime = items.find(a => a.id === id)
      if (anime) {
        try {
          await supabase
            .from('bookmarks')
            .update({ is_completed: !anime.is_completed })
            .match({ user_id: user.id, anime_id: id })
        } catch (error) {
          loggers.bookmarks.error('Failed to toggle bookmark completion', error)
          // Revert on error
          setItems((prev) => 
            prev.map((a) => 
              a.id === id 
                ? { ...a, is_completed: anime.is_completed }
                : a
            )
          )
        }
      }
    }
  }, [user?.id, items])

  const value = useMemo<BookmarksContextValue>(() => ({ items, isLoading, isSaved, add, remove, toggle, toggleCompleted }), [items, isLoading, isSaved, add, remove, toggle, toggleCompleted])

  return <BookmarksContext.Provider value={value}>{children}</BookmarksContext.Provider>
}

export function useBookmarks() {
  const ctx = useContext(BookmarksContext)
  if (!ctx) throw new Error("useBookmarks must be used within BookmarksProvider")
  return ctx
}
