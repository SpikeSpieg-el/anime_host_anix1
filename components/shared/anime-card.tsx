"use client"

import Link from "next/link"
import Image from "next/image"
import { Bookmark, Star } from "lucide-react"
import { Anime } from "@/lib/shikimori"
import { Button } from "@/components/ui/button"
import { useBookmarks } from "@/components/providers/bookmarks-provider"
import { useCoverOptional } from "@/components/providers/cover-provider"
import { isPlaceholderPoster } from "@/lib/poster-url"
import { useEffect, useRef, useState } from "react"
import { cn } from "@/lib/utils"
import { getWatchPath } from "@/lib/seo/watch-url"

// Helper function for dynamic episode/series text
const getEpisodeText = (count: number): string => {
  if (count === 1) return "Серия"
  const lastDigit = count % 10
  const lastTwoDigits = count % 100
  
  if (lastTwoDigits >= 11 && lastTwoDigits <= 14) return "Серий"
  if (lastDigit === 1) return "Серия"
  if (lastDigit >= 2 && lastDigit <= 4) return "Серии"
  return "Серий"
}

// Функция для генерации запасного постера
function generateFallbackPoster(title: string): string {
  const hash = title.split('').reduce((acc, char) => char.charCodeAt(0) + ((acc << 5) - acc), 0);
  const index = Math.abs(hash) % 4;
  const letter = title.slice(0, 1).toUpperCase();
  
  const styles = [
    { bg: '#1a0505', textColor: '#fed7aa', accentColor: '#ea580c' },
    { bg: '#020617', textColor: '#bfdbfe', accentColor: '#3b82f6' },
    { bg: '#1e1b4b', textColor: '#e9d5ff', accentColor: '#8b5cf6' },
    { bg: '#18181b', textColor: '#e4e4e7', accentColor: '#22c55e' }
  ];
  
  const style = styles[index];
  const svg = `
    <svg width="400" height="600" viewBox="0 0 400 600" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="${style.bg}"/>
      <text x="50%" y="40%" font-family="sans-serif" font-weight="900" font-size="300" fill="${style.accentColor}" text-anchor="middle" dominant-baseline="middle" opacity="0.1">${letter}</text>
      <text x="50%" y="55%" font-family="sans-serif" font-size="24" fill="${style.textColor}" text-anchor="middle" font-weight="bold">${title}</text>
      <text x="50%" y="580" font-family="sans-serif" font-size="12" fill="${style.textColor}" opacity="0.6" text-anchor="middle">ANIME COLLECTION</text>
    </svg>
  `;
  
  const base64 = Buffer.from(svg).toString('base64');
  return `data:image/svg+xml;base64,${base64}`;
}

interface AnimeCardProps {
  anime: Anime
  className?: string
  variant?: 'default' | 'compact' | 'table'
  showUpdateBadge?: boolean
  updateInfo?: {
    newEpisode: number
    totalEpisodes?: number
  }
  priority?: boolean
  maxHeight?: string // Для адаптивной высоты в модалках
}

export function AnimeCard({ anime, className, variant = 'default', showUpdateBadge, updateInfo, priority, maxHeight }: AnimeCardProps) {
  const { isSaved, toggle } = useBookmarks()
  const saved = isSaved(anime.id)
  const [imageError, setImageError] = useState(false)
  const [imageLoading, setImageLoading] = useState(true)

  // Восстановление обложки-заглушки: в «Сохранённом» постеры — снимок
  // anime_data из БД, и туда могла попасть data:-заглушка (закладка с
  // /watch до того, как CoverProvider успел подобрать настоящую). Такая
  // картинка валидна и onError не вызовет — её надо распознавать по виду
  // URL (isPlaceholderPoster) и один раз догиружать через /api/posters,
  // как это делает страница просмотра.
  const cover = useCoverOptional()
  const [recovered, setRecovered] = useState<{ key: string; url: string } | null>(null)
  const recoveryKeyRef = useRef<string | null>(null)
  const posterKey = `${anime.id}:${anime.poster || ""}`

  useEffect(() => {
    if (!cover || recoveryKeyRef.current === posterKey) return
    if (!isPlaceholderPoster(anime.poster)) return
    recoveryKeyRef.current = posterKey
    let cancelled = false
    cover
      .getPoster(
        String(anime.shikimoriId || anime.id),
        "",
        anime.originalTitle || anime.title || "",
        anime.title || "",
        false,
        true,
      )
      .then((p) => {
        if (!cancelled && p && !isPlaceholderPoster(p)) {
          setRecovered({ key: posterKey, url: p })
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
    // cover пересоздаётся при каждом изменении кэша провайдера; от повторов
    // страхует recoveryKeyRef, а не deps — названия берём из posterKey/anime
    // на момент первого рендера с этим ключом.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cover, posterKey])

  const effectivePoster =
    recovered && recovered.key === posterKey ? recovered.url : anime.poster
  const posterSrc =
    imageError || isPlaceholderPoster(effectivePoster)
      ? generateFallbackPoster(anime.title)
      : effectivePoster

  // Битая/просроченная ссылка (например, истёкший SigV4 у Kitsu в снимке
  // закладки): один раз забываем её в кэше CoverProvider и подбираем заново,
  // а не показываем заглушку до перезагрузки. recoveryKeyRef не даст циклов.
  const handleImageError = () => {
    setImageLoading(false)
    if (cover && recoveryKeyRef.current !== posterKey && !isPlaceholderPoster(effectivePoster)) {
      recoveryKeyRef.current = posterKey
      const animeId = String(anime.shikimoriId || anime.id)
      cover.forgetPoster(animeId)
      cover
        .getPoster(
          animeId,
          "",
          anime.originalTitle || anime.title || "",
          anime.title || "",
          false,
          true,
        )
        .then((p) => {
          if (p && !isPlaceholderPoster(p)) {
            setRecovered({ key: posterKey, url: p })
            setImageError(false)
            setImageLoading(true)
          } else {
            setImageError(true)
          }
        })
        .catch(() => setImageError(true))
      return
    }
    setImageError(true)
  }
  const isCompact = variant === 'compact'
  const isTable = variant === 'table'

  // Table variant - horizontal layout
  if (isTable) {
    return (
      // Внешний элемент — div, а НЕ Link: кнопки действий должны быть
      // соседями ссылки, а не её потомками. Объяснение — в конце файла,
      // там же причина, по которой раньше клик по кнопке уводил на /watch.
      <div className={cn("group relative block bg-secondary/50 rounded-lg border hover:border-primary/50 transition-all p-3", className, "border-border dark:bg-zinc-900/50 dark:border-zinc-800 dark:hover:border-orange-500/50")}>
        <Link href={getWatchPath(anime.id, anime.title)} className="block">
        <div className="flex gap-3">
          {/* Poster */}
          <div className="relative w-16 h-20 sm:w-20 sm:h-28 flex-shrink-0 overflow-hidden rounded-md bg-secondary dark:bg-zinc-800">
            <Image
              src={posterSrc}
              alt={anime.title}
              fill
              className="object-cover transition-transform duration-300 group-hover:scale-105"
              sizes="80px"
              priority={priority}
              placeholder="blur"
              blurDataURL="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjMjIyIi8+PC9zdmc+"
              onLoad={() => setImageLoading(false)}
              onError={handleImageError}
              unoptimized={imageError || posterSrc.startsWith('data:image')}
            />

            {imageLoading && (
              <div className="absolute inset-0 bg-neutral-200 dark:bg-zinc-800 animate-pulse flex items-center justify-center">
                <div className="w-4 h-4 rounded-full border border-orange-500/20 border-t-orange-500 animate-spin" />
              </div>
            )}

            {/* Status badge */}
            <div className="absolute top-1 right-1 flex flex-col items-end gap-1">
              <span className={cn(
                "rounded px-1 py-0.5 font-bold uppercase tracking-wide shadow-sm text-[8px]",
                anime.status === 'Ongoing' ? 'bg-orange-500 text-black' : 'bg-secondary text-secondary-foreground dark:bg-zinc-700 dark:text-white'
              )}>
                {anime.quality || 'TV'}
              </span>
              {showUpdateBadge && updateInfo && (
                <span className="bg-orange-500 text-black text-[8px] font-bold px-1 py-0.5 rounded shadow-sm animate-pulse">
                  новых серий + {updateInfo.newEpisode - anime.episodesCurrent}
                </span>
              )}
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0 flex flex-col justify-between">
            <div className="flex-1">
              <h3 className="font-bold text-foreground text-sm group-hover:text-primary transition-colors line-clamp-2 leading-tight mb-1 dark:text-white dark:group-hover:text-orange-500">
                {anime.title}
              </h3>
              <p className="text-muted-foreground text-xs mb-2 dark:text-zinc-500">
                {anime.year} • {(() => {
                  // episodesCurrent = Shikimori `episodes_aired`, то есть число УЖЕ вышедших
// серий. Раньше здесь стоял флаг `showPreviousEpisode`, который на расписании
// вычитал единицу: при 2 вышедших сериях карточка подписывалась «1 серия».
// Свойство удалено целиком — вычитать нечего, а флаг использовался только
// на /schedule, где и давал неверное число.
const episodeCount = anime.episodesCurrent
                  return episodeCount > 0 ? `${episodeCount} ${getEpisodeText(episodeCount)}` : 'Анонс'
                })()}
                {anime.status === 'Announcement' && anime.airedOn && (
                  <span className="text-primary ml-1 dark:text-orange-400">
                    • Выход: {new Date(anime.airedOn).toLocaleDateString('ru-RU', {
                      day: 'numeric',
                      month: 'long',
                      year: 'numeric'
                    })}
                  </span>
                )}
              </p>
            </div>
            
            {/* Footer with rating — рейтинг внутри ссылки */}
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1">
                <Star className="w-3 h-3 fill-yellow-500 text-yellow-500" />
                <span className="font-bold text-foreground text-xs dark:text-white">
                  {anime.rating}
                </span>
              </div>
            </div>
            </div>
          </div>
      </Link>

      {/* Кнопка — сосед ссылки, а не её потомок. Причина та же, что и в
          варианте постером: клик до гидрации React уходил в навигацию. */}
      <div className="absolute bottom-3 right-3 z-20 flex items-center gap-1">
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          className="bg-secondary/60 hover:bg-secondary/70 text-foreground border border-border backdrop-blur-sm h-6 w-6 dark:bg-black/60 dark:hover:bg-black/70 dark:text-white dark:border-white/10"
          aria-label={saved ? "Убрать из закладок" : "Сохранить на потом"}
          onClick={() => toggle(anime)}
        >
          <Bookmark className={cn(
            saved ? "fill-primary text-primary dark:fill-orange-500 dark:text-orange-500" : "text-foreground dark:text-white",
            "w-3 h-3"
          )} />
        </Button>
        </div>
    </div>
    )
  }

  return (
    // Внешний элемент — div, а НЕ Link. Кнопки действий вынесены из ссылки
    // в конец разметки (см. там комментарий): внутри <a> клик по кнопке до
    // гидрации уходил в навигацию на /watch.
    <div className={cn("group relative block h-full flex flex-col", className)}>
      <Link href={getWatchPath(anime.id, anime.title)} className="flex flex-col h-full">
      <div className={`relative aspect-[2/3] w-full overflow-hidden rounded-lg bg-secondary shadow-lg dark:bg-zinc-900 ${maxHeight ? `max-h-[${maxHeight}]` : ''}`}>
        <Image
          src={posterSrc}
          alt={anime.title}
          fill
          className="object-cover transition-transform duration-300 group-hover:scale-105"
          sizes="(max-width: 640px) 33vw, (max-width: 1024px) 20vw, 16vw"
          priority={priority}
          placeholder="blur"
          blurDataURL="data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjMjIyIi8+PC9zdmc+"
          onLoad={() => setImageLoading(false)}
          onError={handleImageError}
          unoptimized={imageError || posterSrc.startsWith('data:image')}
        />

        {imageLoading && (
          <div className="absolute inset-0 bg-neutral-200 dark:bg-zinc-800 animate-pulse flex items-center justify-center z-10">
            <div className="w-6 h-6 rounded-full border-2 border-orange-500/20 border-t-orange-500 animate-spin" />
          </div>
        )}

        {/* Градиент */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-transparent to-transparent opacity-60" />

        {/* Статус (справа сверху) */}
        <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
          <span className={cn(
            "rounded px-1.5 py-0.5 font-bold uppercase tracking-wide shadow-sm",
            isCompact ? "text-[8px]" : "text-[10px]",
            anime.status === 'Ongoing' ? 'bg-orange-500 text-black' : 'bg-secondary text-secondary-foreground dark:bg-zinc-700 dark:text-white'
          )}>
            {anime.quality || 'TV'}
          </span>
          {showUpdateBadge && updateInfo && (
            <span className={cn(
              "bg-orange-500 text-black font-bold px-1.5 py-0.5 rounded shadow-sm animate-pulse",
              isCompact ? "text-[8px]" : "text-[10px]"
            )}>
              новых серий + {updateInfo.newEpisode - anime.episodesCurrent}
            </span>
          )}
        </div>

        {/* Рейтинг (внизу) */}
        <div className="absolute bottom-2 left-2 flex items-center gap-1">
           <Star className="w-3 h-3 fill-yellow-500 text-yellow-500" />
           <span className={cn("font-bold text-foreground shadow-black drop-shadow-md dark:text-white", isCompact ? "text-[10px]" : "text-xs")}>
             {anime.rating}
           </span>
        </div>

        {/* Дата выхода для анонсов (внизу справа) */}
        {anime.status === 'Announcement' && anime.airedOn && (
          <div className="absolute bottom-2 right-2">
            <span className={cn(
              "bg-secondary/80 backdrop-blur-sm text-foreground px-2 py-1 rounded text-xs font-medium dark:bg-black/80 dark:text-white",
              isCompact ? "text-[8px] px-1.5 py-0.5" : "text-xs"
            )}>
              {new Date(anime.airedOn).toLocaleDateString('ru-RU', {
                day: 'numeric',
                month: 'long',
                year: 'numeric'
              })}
            </span>
          </div>
        )}
      </div>

      <div className={cn("mt-2 flex-1 min-h-0", isCompact ? "mt-1.5" : "mt-2")}>
        <h3 className={cn(
          "font-bold text-foreground line-clamp-2 group-hover:text-primary transition-colors leading-tight dark:text-white dark:group-hover:text-orange-500",
          isCompact ? "text-xs" : "text-sm"
        )}>
          {anime.title}
        </h3>
        <p className={cn("text-muted-foreground mt-0.5 dark:text-zinc-500", isCompact ? "text-[10px]" : "text-xs")}>
          {anime.year} • {(() => {
            // episodesCurrent = Shikimori `episodes_aired`, то есть число УЖЕ вышедших
// серий. Раньше здесь стоял флаг `showPreviousEpisode`, который на расписании
// вычитал единицу: при 2 вышедших сериях карточка подписывалась «1 серия».
// Свойство удалено целиком — вычитать нечего, а флаг использовался только
// на /schedule, где и давал неверное число.
const episodeCount = anime.episodesCurrent
            return episodeCount > 0 ? `${episodeCount} ${getEpisodeText(episodeCount)}` : 'Анонс'
          })()}
        </p>
      </div>
      </Link>

      {/*
        Кнопки действий — СОСЕДИ ссылки, а не её потомки.

        Почему не внутри <Link>: <button> внутри <a> — невалидная разметка, и
        главное, клик по кнопке до гидрации React уходит в навигацию. Браузер
        отдаёт клик ближайшему <a>, а обработчика на кнопке ещё нет — значит
        `preventDefault()` в `onClick` не выполняется, и человек уезжает на
        /watch вместо того, чтобы сохранить тайл. На каталоге окно между
        отрисовкой карточек и гидратацией — сотни миллисекунд, на главной с
        десятками карточек больше.

        Раньше здесь была ещё и кнопка подписки на уведомления — она убрана,
        см. комментарий ниже.
      */}
      <div className="absolute top-2 left-2 z-20 flex flex-col gap-1.5">
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          className={cn(
            "bg-secondary/60 hover:bg-secondary/70 text-foreground border border-border backdrop-blur-sm dark:bg-black/60 dark:hover:bg-black/70 dark:text-white dark:border-white/10",
            isCompact ? "h-6 w-6" : "h-7 w-7"
          )}
          aria-label={saved ? "Убрать из закладок" : "Сохранить на потом"}
          onClick={() => toggle(anime)}
        >
          <Bookmark className={cn(
            saved ? "fill-primary text-primary dark:fill-orange-500 dark:text-orange-500" : "text-foreground dark:text-white",
            isCompact ? "w-3 h-3" : "w-4 h-4"
          )} />
        </Button>
        {/*
          Подписки на уведомления здесь нет намеренно: колокольчик на
          постере обещал пользу даже для давно вышедшего тайтла, хотя
          подписываться на «новые серии» для завершённого аниме бессмысленно.
          Кнопка «Следить за тайтлом» живёт только на странице просмотра
          (`components/watch/watch-page-client.tsx`) — там, где человек уже
          смотрит тайтл и осознанно хочет узнавать о продолжении.
        */}
      </div>
    </div>
  )
}