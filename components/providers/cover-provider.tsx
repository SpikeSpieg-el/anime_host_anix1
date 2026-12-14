"use client"

import React, { createContext, useContext, useCallback, useEffect, useState, useRef } from "react"
import { isImageUrlFresh, isImageUrlSafeToPersist } from "@/lib/signed-image-url"
import { isPlaceholderPoster } from "@/lib/poster-url"

interface CoverCache {
  [animeId: string]: {
    poster: string
    backdrop: string | null
    timestamp: number
    sources: string[]
  }
}

interface CoverContextValue {
  getPoster: (animeId: string, shikimoriUrl: string, romajiName: string, russianName: string, disableExternalAPIs?: boolean, excludeShikimori?: boolean) => Promise<string>
  getBackdrop: (animeId: string, disableExternalAPIs?: boolean) => Promise<string | null>
  preloadBatch: (animes: Array<{ id: string; shikimoriUrl: string; romajiName: string; russianName: string }>) => Promise<Record<string, string>>
  getFromCache: (animeId: string) => { poster: string; backdrop: string | null } | null
  /** Забыть обложку тайтла — вызывается, когда картинка не загрузилась. */
  forgetPoster: (animeId: string) => void
  clearCache: () => void
  isLoading: boolean
}

const CoverContext = createContext<CoverContextValue | null>(null)

const CACHE_KEY = "cover-cache"
const CACHE_VERSION = "v3"
const CACHE_TTL = 7 * 24 * 60 * 60 * 1000 // 7 дней

function isReusablePoster(poster: string): boolean {
  return Boolean(
    poster &&
    // Заглушки (`data:`, `/api/fallback-poster`, missing_original.jpg) в кэш
    // не кладём: иначе временный сбой внешнего API закреплялся бы на 7 дней.
    !isPlaceholderPoster(poster) &&
    !/^https?:\/\/shikimori\.(one|io|org)\/animes\/\d+\/?(?:\?.*)?$/i.test(poster) &&
    isImageUrlFresh(poster)
  )
}

// SigV4 URLs can expire in minutes. Keep them in memory only, never in the
// seven-day localStorage cache where they would be replayed after expiry.
function isPersistablePoster(poster: string): boolean {
  return isReusablePoster(poster) && isImageUrlSafeToPersist(poster)
}

function loadCacheFromStorage(): CoverCache {
  if (typeof window === "undefined") return {}
  
  try {
    const raw = window.localStorage.getItem(CACHE_KEY)
    if (!raw) return {}
    
    const data = JSON.parse(raw)
    if (data.version !== CACHE_VERSION) {
      window.localStorage.removeItem(CACHE_KEY)
      return {}
    }
    
    // Drop expired, temporary, and invalid poster URLs before they reach UI.
    const now = Date.now()
    const cleaned: CoverCache = {}
    
    for (const [id, entry] of Object.entries(data.cache || {})) {
      const typedEntry = entry as { poster: string; backdrop: string | null; timestamp: number; sources: string[] }
      if (now - typedEntry.timestamp < CACHE_TTL && isPersistablePoster(typedEntry.poster)) {
        cleaned[id] = typedEntry
      }
    }

    // Rewrite storage so legacy signed URLs are removed instead of being
    // reconsidered on every page load.
    saveCacheToStorage(cleaned)
    return cleaned
  } catch {
    return {}
  }
}

function saveCacheToStorage(cache: CoverCache) {
  if (typeof window === "undefined") return
  
  try {
    const persistableCache = Object.fromEntries(
      Object.entries(cache).filter(([, entry]) => isPersistablePoster(entry.poster)),
    ) as CoverCache

    if (Object.keys(persistableCache).length === 0) {
      window.localStorage.removeItem(CACHE_KEY)
      return
    }

    const data = {
      version: CACHE_VERSION,
      cache: persistableCache,
      timestamp: Date.now()
    }
    window.localStorage.setItem(CACHE_KEY, JSON.stringify(data))
  } catch (e) {
    console.error('[CoverProvider] Failed to save cache:', e)
  }
}

export function CoverProvider({ children }: { children: React.ReactNode }) {
  const [cache, setCache] = useState<CoverCache>({})
  const [isLoading, setIsLoading] = useState(false)
  const pendingRequestsRef = useRef<Map<string, Promise<string>>>(new Map())
  const pendingBackdropRequestsRef = useRef<Map<string, Promise<string | null>>>(new Map())
  // Синхронное дополнение к setCache: forgetPoster зовут из onError и сразу
  // же повторно вызывают getPoster. setCache обновит state только на следующем
  // рендере, а getPoster в этот момент ещё держит старый `cache` в замыкании
  // и вернёт ту самую битую обложку. Ref виден сразу — круг не замыкается.
  const forgottenPostersRef = useRef<Set<string>>(new Set())

  // Загружаем кэш при монтировании
  useEffect(() => {
    const saved = loadCacheFromStorage()
    setCache(saved)
  }, [])

  // Сохраняем кэш при изменениях
  useEffect(() => {
    if (Object.keys(cache).length > 0) {
      saveCacheToStorage(cache)
    }
  }, [cache])

  const getPoster = useCallback(async (
    animeId: string,
    shikimoriUrl: string,
    romajiName: string,
    russianName: string,
    disableExternalAPIs: boolean = false,
    excludeShikimori: boolean = false
  ): Promise<string> => {
    // Проверяем кэш (но не возвращаем data URI заглушки).
    // `excludeShikimori` кэш не обходит намеренно: если постер без Shikimori
    // уже лежит в кэше, он и есть искомый.
    const cached = cache[animeId]
    if (cached && !forgottenPostersRef.current.has(animeId) && isReusablePoster(cached.poster)) {
      console.log(`[CoverProvider] Poster cache hit for ${animeId}`)
      return cached.poster
    }

    // Проверяем pending запросы
    const pending = pendingRequestsRef.current.get(animeId)
    if (pending) {
      console.log(`[CoverProvider] Using pending request for ${animeId}`)
      return pending
    }

    // Создаём новый запрос
    const promise = (async () => {
      try {
        console.log(`[CoverProvider] Fetching poster for ${animeId} (${russianName || romajiName})`)
        
        const response = await fetch('/api/posters', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            animes: [{
              id: animeId,
              shikimoriUrl,
              romajiName,
              russianName,
              excludeShikimori
            }]
          })
        });

        if (!response.ok) throw new Error('API response not ok');
        const data = await response.json();
        const poster = data.posters?.[0]?.poster;
        if (!poster) throw new Error('No poster in response');

        // Определяем источник
        const sources: string[] = []
        if (poster.includes('shikimori')) sources.push('shikimori')
        else if (poster.includes('kodik')) sources.push('kodik')
        else if (poster.includes('anilist')) sources.push('anilist')
        else if (poster.includes('myanimelist') || poster.includes('jikan')) sources.push('mal')
        else sources.push('fallback')

        console.log(`[CoverProvider] Poster for ${animeId} from: ${sources.join(', ')}`)

        // Обновляем кэш
        setCache(prev => ({
          ...prev,
          [animeId]: {
            poster,
            backdrop: prev[animeId]?.backdrop || null,
            timestamp: Date.now(),
            sources
          }
        }))
        forgottenPostersRef.current.delete(animeId)

        return poster
      } catch (error) {
        console.error(`[CoverProvider] Error fetching poster for ${animeId}:`, error)
        
        // Fallback - генерируем заглушку
        const fallback = generateFallbackPoster(russianName || romajiName || "Anime")
        
        setCache(prev => ({
          ...prev,
          [animeId]: {
            poster: fallback,
            backdrop: prev[animeId]?.backdrop || null,
            timestamp: Date.now(),
            sources: ['fallback']
          }
        }))

        return fallback
      } finally {
        // Удаляем из pending
        pendingRequestsRef.current.delete(animeId)
      }
    })()

    pendingRequestsRef.current.set(animeId, promise)
    return promise
  }, [cache])

  const getBackdrop = useCallback(async (
    animeId: string,
    disableExternalAPIs: boolean = false
  ): Promise<string | null> => {
    // Проверяем кэш
    const cached = cache[animeId]
    if (cached && cached.backdrop !== undefined) {
      console.log(`[CoverProvider] Backdrop cache hit for ${animeId}`)
      return cached.backdrop
    }

    // Проверяем pending запросы
    const pending = pendingBackdropRequestsRef.current.get(animeId)
    if (pending) {
      console.log(`[CoverProvider] Using pending backdrop request for ${animeId}`)
      return pending
    }

    // Создаём новый запрос
    const promise = (async () => {
      try {
        console.log(`[CoverProvider] Fetching backdrop for ${animeId}`)
        
        const response = await fetch(`/api/backdrops?shikimoriId=${animeId}&disableExternalAPIs=${disableExternalAPIs}`)
        if (!response.ok) throw new Error('API response not ok');
        
        const data = await response.json()
        const backdrop = data.backdrop

        console.log(`[CoverProvider] Backdrop for ${animeId}: ${backdrop ? 'found' : 'not found'}`)

        // Обновляем кэш
        setCache(prev => ({
          ...prev,
          [animeId]: {
            poster: prev[animeId]?.poster || '',
            backdrop,
            timestamp: Date.now(),
            sources: prev[animeId]?.sources || []
          }
        }))

        return backdrop
      } catch (error) {
        console.error(`[CoverProvider] Error fetching backdrop for ${animeId}:`, error)
        
        setCache(prev => ({
          ...prev,
          [animeId]: {
            poster: prev[animeId]?.poster || '',
            backdrop: null,
            timestamp: Date.now(),
            sources: prev[animeId]?.sources || []
          }
        }))

        return null
      } finally {
        // Удаляем из pending
        pendingBackdropRequestsRef.current.delete(animeId)
      }
    })()

    pendingBackdropRequestsRef.current.set(animeId, promise)
    return promise
  }, [cache])

  const preloadBatch = useCallback(async (
    animes: Array<{ id: string; shikimoriUrl: string; romajiName: string; russianName: string }>
  ) => {
    // Фильтруем те, которых нет в кэше и нет в активных запросах
    // Ограничиваем 30, чтобы не тратить лимит трансформаций на всё подряд
    const toFetch = animes.filter(anime => {
      const cached = cache[anime.id];
      // Don't skip invalid or data URI fallback posters - allow re-fetching
      if (cached && isReusablePoster(cached.poster)) return false;
      if (pendingRequestsRef.current.has(anime.id)) return false;
      return true;
    }).slice(0, 30);

    if (toFetch.length === 0) {
      // Всё уже в кэше — возвращаем его сразу: вызывающий не должен
      // перечитывать кэш провайдера (замыкание на момент старта устаревает).
      const cachedMap: Record<string, string> = {};
      for (const a of animes) {
        const c = cache[a.id];
        if (c && isReusablePoster(c.poster)) cachedMap[a.id] = c.poster;
      }
      return cachedMap;
    }

    console.log(`[CoverProvider] Preloading batch of ${toFetch.length} posters (out of ${animes.length})`);
    setIsLoading(true);

    const deferredResolvers = new Map<string, (url: string) => void>();

    try {
      // Создаем promise для каждого anime, чтобы другие getPoster запросы во время загрузки могли его переиспользовать

      toFetch.forEach(anime => {
        const promise = new Promise<string>((resolve) => {
          deferredResolvers.set(anime.id, resolve);
        });
        pendingRequestsRef.current.set(anime.id, promise);
      });

      // Отправляем батч-запрос на сервер
      const response = await fetch('/api/posters', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ animes: toFetch })
      });

      if (!response.ok) throw new Error('API response not ok');
      const data = await response.json();
      const results: Array<{ id: string; poster: string }> = data.posters || [];

      // Обновляем кэш одной пачкой
      const newCacheEntries: CoverCache = {};
      results.forEach(res => {
        const poster = res.poster;
        const sources: string[] = [];
        if (poster.includes('shikimori')) sources.push('shikimori');
        else if (poster.includes('kodik')) sources.push('kodik');
        else if (poster.includes('anilist')) sources.push('anilist');
        else if (poster.includes('myanimelist') || poster.includes('jikan')) sources.push('mal');
        else sources.push('fallback');

        newCacheEntries[res.id] = {
          poster,
          backdrop: cache[res.id]?.backdrop || null,
          timestamp: Date.now(),
          sources
        };

        // Разрешаем promise
        deferredResolvers.get(res.id)?.(poster);
      });

      // Если какие-то ID не вернулись в ответе, разрешаем их заглушкой
      toFetch.forEach(anime => {
        if (!newCacheEntries[anime.id]) {
          const fallback = generateFallbackPoster(anime.russianName || anime.romajiName || "Anime");
          newCacheEntries[anime.id] = {
            poster: fallback,
            backdrop: cache[anime.id]?.backdrop || null,
            timestamp: Date.now(),
            sources: ['fallback']
          };
          deferredResolvers.get(anime.id)?.(fallback);
        }
      });

      setCache(prev => ({
        ...prev,
        ...newCacheEntries
      }));

      // Возвращаем результат вызывающему напрямую: читать его потом через
      // getFromCache — гонка с устаревшим замыканием (кэш в нём ещё до батча),
      // из-за неё расписание показывало «Updated 0 posters» и шики-заглушки.
      return Object.fromEntries(
        Object.entries(newCacheEntries).map(([id, e]) => [id, e.poster]),
      );

    } catch (error) {
      console.error('[CoverProvider] Error in batch preload:', error);
      // При ошибке разрешаем все ожидающие заглушками
      const fallbackMap: Record<string, string> = {};
      toFetch.forEach(anime => {
        const fallback = generateFallbackPoster(anime.russianName || anime.romajiName || "Anime");
        fallbackMap[anime.id] = fallback;
        deferredResolvers.get(anime.id)?.(fallback);
      });
      return fallbackMap;
    } finally {
      setIsLoading(false);
      // Очищаем pending
      toFetch.forEach(anime => {
        pendingRequestsRef.current.delete(anime.id);
      });
    }
  }, [cache])

  const getFromCache = useCallback((animeId: string) => {
    const entry = cache[animeId]
    if (!entry) return null
    // The poster may have expired since this entry was first added to memory.
    if (!isReusablePoster(entry.poster)) return null
    
    return {
      poster: entry.poster,
      backdrop: entry.backdrop
    }
  }, [cache])

  /**
   * Забыть обложку тайтла.
   *
   * Кэш живёт 7 дней, и `isReusablePoster` умеет отсекать только data-URI и
   * HTML-страницы вида shikimori.one/animes/<id>. Ссылка на картинку, которая
   * отдаёт 404, под это описание не подходит — она оставалась в кэше и
   * возвращалась при каждом следующем заходе, снова ломая обложку.
   */
  const forgetPoster = useCallback((animeId: string) => {
    forgottenPostersRef.current.add(animeId)
    setCache(prev => {
      if (!prev[animeId]) return prev
      const next = { ...prev }
      delete next[animeId]
      return next
    })
    // Чистка в localStorage — отдельным эффектом по cache, но если запись
    // была единственной, эффект не сработает без записи в state. Поэтому
    // убираем ключ точечно здесь.
    if (typeof window !== "undefined") {
      try {
        const raw = window.localStorage.getItem(CACHE_KEY)
        if (raw) {
          const parsed = JSON.parse(raw) as CoverCache
          if (parsed[animeId]) {
            delete parsed[animeId]
            window.localStorage.setItem(CACHE_KEY, JSON.stringify(parsed))
          }
        }
      } catch {
        // кэш — оптимизация; его поломка не должна ломать страницу
      }
    }
    pendingRequestsRef.current.delete(animeId)
  }, [])

  const clearCache = useCallback(() => {
    forgottenPostersRef.current.clear()
    setCache({})
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(CACHE_KEY)
    }
    console.log('[CoverProvider] Cache cleared')
  }, [])

  const value: CoverContextValue = {
    getPoster,
    getBackdrop,
    preloadBatch,
    getFromCache,
    forgetPoster,
    clearCache,
    isLoading
  }

  return <CoverContext.Provider value={value}>{children}</CoverContext.Provider>
}

export function useCover() {
  const ctx = useContext(CoverContext)
  if (!ctx) throw new Error("useCover must be used within CoverProvider")
  return ctx
}

/** Как useCover, но null вместо throw — для компонентов, которые могут
 *  рендериться вне CoverProvider (восстановление обложки там просто пропускается). */
export function useCoverOptional() {
  return useContext(CoverContext)
}

function generateFallbackPoster(title: string): string {
  const hash = title.split('').reduce((acc, char) => char.charCodeAt(0) + ((acc << 5) - acc), 0)
  const index = Math.abs(hash) % 4
  const letter = title.slice(0, 1).toUpperCase()
  
  const styles = [
    { bg: '#1a0505', textColor: '#fed7aa', accentColor: '#ea580c' },
    { bg: '#020617', textColor: '#bfdbfe', accentColor: '#3b82f6' },
    { bg: '#1e1b4b', textColor: '#e9d5ff', accentColor: '#8b5cf6' },
    { bg: '#18181b', textColor: '#e4e4e7', accentColor: '#22c55e' }
  ]
  
  const style = styles[index]
  const svg = `
    <svg width="400" height="600" viewBox="0 0 400 600" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="${style.bg}"/>
      <text x="50%" y="40%" font-family="sans-serif" font-weight="900" font-size="300" fill="${style.accentColor}" text-anchor="middle" dominant-baseline="middle" opacity="0.1">${letter}</text>
      <text x="50%" y="55%" font-family="sans-serif" font-size="24" fill="${style.textColor}" text-anchor="middle" font-weight="bold">${title}</text>
      <text x="50%" y="580" font-family="sans-serif" font-size="12" fill="${style.textColor}" opacity="0.6" text-anchor="middle">ANIME COLLECTION</text>
    </svg>
  `
  
  // Клиентский аналог Buffer.from(svg).toString('base64')
  const base64 = typeof window !== 'undefined' 
    ? window.btoa(unescape(encodeURIComponent(svg))) 
    : Buffer.from(svg).toString('base64');
  return `data:image/svg+xml;base64,${base64}`
}
