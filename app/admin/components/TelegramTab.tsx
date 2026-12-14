"use client"

import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"
import {
  Activity,
  BarChart3,
  Bell,
  Loader2,
  MessageSquare,
  RefreshCw,
  Send,
  UserPlus,
  Users,
} from "lucide-react"
import { getTelegramBotStats } from "../actions"
import type { TelegramBotStats } from "@/lib/telegram-stats"

function formatDateTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    })
  } catch {
    return iso
  }
}

/** Короткое «было N назад» — для строки «последняя активность». */
function formatRelative(iso: string | null): string {
  if (!iso) return "—"
  const time = new Date(iso).getTime()
  if (!Number.isFinite(time)) return "—"
  const diffMs = Date.now() - time
  if (diffMs < 0) return "сейчас"
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 1) return "только что"
  if (minutes < 60) return `${minutes} мин назад`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} ч назад`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days} дн назад`
  return formatDateTime(iso)
}

const COMMAND_LABELS: Record<string, string> = {
  "/start": "Запуск бота",
  "/link": "Привязка аккаунта",
  "/sync": "Проверка синхронизации",
  message: "Текстовое сообщение",
  media: "Стикер/медиа",
}

function commandLabel(command: string): string {
  return COMMAND_LABELS[command] || command
}

function StatCard({ label, value, icon }: { label: string; value: number; icon: React.ReactNode }) {
  return (
    <div className="bg-muted/40 border border-border rounded-lg p-3 sm:p-4">
      <div className="flex items-center gap-2 text-muted-foreground text-xs sm:text-sm">
        {icon}
        <span className="truncate">{label}</span>
      </div>
      <div className="mt-1 text-xl sm:text-2xl font-bold tabular-nums">{value.toLocaleString("ru-RU")}</div>
    </div>
  )
}

function Section({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="bg-card border border-border rounded-xl p-4 sm:p-6 space-y-3">
      <h3 className="text-base font-semibold flex items-center gap-2">
        {icon}
        {title}
      </h3>
      {children}
    </div>
  )
}

export function TelegramTab() {
  const [stats, setStats] = useState<TelegramBotStats | null>(null)
  const [loading, setLoading] = useState(true)

  /**
   * `force` — кнопка «Обновить» и повтор после ошибки. Без него серверный
   * экшен отдаёт кэш до минуты: расчёт — это до ~16 запросов к базе, и
   * переключение вкладок админки не должно каждый раз читать всё заново.
   */
  const load = useCallback(async (force = false) => {
    try {
      setLoading(true)
      setStats(await getTelegramBotStats({ force }))
    } catch (err: any) {
      console.error("Failed to load telegram bot stats:", err)
      toast.error(String(err?.message || "Не удалось загрузить статистику Telegram-бота"))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (loading && !stats) {
    return (
      <div className="flex items-center justify-center py-16 text-muted-foreground">
        <Loader2 className="animate-spin mr-2" size={20} />
        Загрузка статистики…
      </div>
    )
  }

  if (!stats) {
    return (
      <div className="bg-card border border-border rounded-xl p-4 sm:p-6 text-center space-y-3">
        <p className="text-muted-foreground">Не удалось загрузить статистику.</p>
        <button
          onClick={() => load(true)}
          className="inline-flex items-center gap-2 min-h-11 px-4 py-2 bg-primary text-primary-foreground rounded hover:opacity-90 transition font-medium"
        >
          <RefreshCw size={16} />
          Повторить
        </button>
      </div>
    )
  }

  if (!stats.available) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg sm:text-2xl font-bold flex items-center gap-2 min-w-0">
            <Send size={24} className="w-5 h-5 sm:w-6 sm:h-6 text-primary shrink-0" />
            <span className="break-words">Telegram-бот — статистика</span>
          </h2>
        </div>
        <div className="bg-card border border-border rounded-xl p-4 sm:p-6 space-y-2 text-sm text-muted-foreground leading-relaxed">
          <p className="font-medium text-foreground">Таблица событий ещё не создана.</p>
          <p>
            Примените миграцию <code className="text-primary">20261213000000_telegram_bot_activity.sql</code> и
            пересоберите бота: он записывает каждое сообщение в личные чаты в таблицу{" "}
            <code className="text-primary">telegram_bot_events</code>, после чего здесь появится статистика.
          </p>
        </div>
      </div>
    )
  }

  const s = stats.summary
  const maxCommandCount = stats.commandBreakdown[0]?.count || 1

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <h2 className="text-lg sm:text-2xl font-bold flex items-center gap-2 min-w-0">
          <Send size={24} className="w-5 h-5 sm:w-6 sm:h-6 text-primary shrink-0" />
          <span className="break-words">Telegram-бот — статистика</span>
        </h2>
        <button
          onClick={() => load(true)}
          disabled={loading}
          className="inline-flex items-center gap-2 min-h-11 px-4 py-2 bg-muted border border-border rounded-lg hover:bg-muted/70 transition text-sm font-medium disabled:opacity-50"
        >
          {loading ? <Loader2 size={16} className="animate-spin" /> : <RefreshCw size={16} />}
          Обновить
        </button>
      </div>

      <Section title="Пользователи" icon={<Users size={18} className="text-primary shrink-0" />}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <StatCard label="Привязано всего" value={s.linkedTotal} icon={<Users size={14} className="shrink-0" />} />
          <StatCard label="Уведомления включены" value={s.notificationsEnabled} icon={<Bell size={14} className="shrink-0" />} />
          <StatCard label="Новых за 7 дней" value={s.linked7d} icon={<UserPlus size={14} className="shrink-0" />} />
          <StatCard label="Новых за 30 дней" value={s.linked30d} icon={<UserPlus size={14} className="shrink-0" />} />
        </div>
      </Section>

      <Section title="Активность" icon={<Activity size={18} className="text-primary shrink-0" />}>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <StatCard label="Активны за 24 ч" value={s.active24h} icon={<Activity size={14} className="shrink-0" />} />
          <StatCard label="Активны за 7 дней" value={s.active7d} icon={<Activity size={14} className="shrink-0" />} />
          <StatCard label="Активны за 30 дней" value={s.active30d} icon={<Activity size={14} className="shrink-0" />} />
          <StatCard label="Событий всего" value={s.eventsTotal} icon={<BarChart3 size={14} className="shrink-0" />} />
        </div>
        <p className="text-xs text-muted-foreground">
          «Активен» — человек написал боту в личный чат за указанный период. Событий за 24 ч:{" "}
          {s.events24h.toLocaleString("ru-RU")}, за 7 дней: {s.events7d.toLocaleString("ru-RU")}, за 30 дней:{" "}
          {s.events30d.toLocaleString("ru-RU")}.
        </p>
        {stats.eventsWindowTruncated && (
          <p className="text-xs text-amber-600 dark:text-amber-500">
            За 30 дней событий больше, чем помещается в одну выборку. «Активны за 30 дней», breakdown и топ
            построены по последним {s.events30d.toLocaleString("ru-RU")} событиям, поэтому это нижняя оценка.
            Счётчик «Событий всего» точный.
          </p>
        )}
      </Section>

      {stats.commandBreakdown.length > 0 && (
        <Section title="Команды и сообщения за 30 дней" icon={<MessageSquare size={18} className="text-primary shrink-0" />}>
          <div className="space-y-2">
            {stats.commandBreakdown.map((item) => (
              <div key={item.command} className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="truncate">
                    <code className="text-primary">{commandLabel(item.command)}</code>
                    {COMMAND_LABELS[item.command] && <span className="ml-2 text-muted-foreground">{item.command}</span>}
                  </span>
                  <span className="tabular-nums font-medium shrink-0">{item.count.toLocaleString("ru-RU")}</span>
                </div>
                <div className="h-1.5 bg-muted rounded-full overflow-hidden">
                  <div
                    className="h-full bg-primary rounded-full"
                    style={{ width: `${Math.max(2, Math.round((item.count / maxCommandCount) * 100))}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </Section>
      )}

      <Section title="Самые активные пользователи (30 дней)" icon={<BarChart3 size={18} className="text-primary shrink-0" />}>
        {stats.topUsers.length === 0 ? (
          <p className="text-sm text-muted-foreground">Пока нет событий за последние 30 дней.</p>
        ) : (
          <div className="overflow-x-auto overscroll-x-contain [scrollbar-width:thin]">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-muted-foreground border-b border-border">
                  <th className="py-2 pr-3 font-medium">Пользователь</th>
                  <th className="py-2 pr-3 font-medium">Привязка</th>
                  <th className="py-2 pr-3 font-medium text-right">7 дней</th>
                  <th className="py-2 pr-3 font-medium text-right">30 дней</th>
                  <th className="py-2 font-medium">Последняя активность</th>
                </tr>
              </thead>
              <tbody>
                {stats.topUsers.map((user) => (
                  <tr key={user.telegramId} className="border-b border-border/50 last:border-0">
                    <td className="py-2 pr-3">
                      <div className="font-medium">
                        {user.telegramUsername ? `@${user.telegramUsername}` : user.siteUsername || `id ${user.telegramId}`}
                      </div>
                      {user.telegramUsername && user.siteUsername && (
                        <div className="text-xs text-muted-foreground">сайт: {user.siteUsername}</div>
                      )}
                    </td>
                    <td className="py-2 pr-3">
                      {user.linked ? (
                        user.notificationsEnabled ? (
                          <span className="text-xs px-2 py-0.5 rounded-full bg-primary/10 text-primary">подключён</span>
                        ) : (
                          <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">уведомления выкл</span>
                        )
                      ) : (
                        <span className="text-xs px-2 py-0.5 rounded-full bg-muted text-muted-foreground">без привязки</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 text-right tabular-nums">{user.events7d.toLocaleString("ru-RU")}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{user.events30d.toLocaleString("ru-RU")}</td>
                    <td className="py-2 text-muted-foreground">{formatRelative(user.lastSeenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title="Последние события" icon={<MessageSquare size={18} className="text-primary shrink-0" />}>
        {stats.recentEvents.length === 0 ? (
          <p className="text-sm text-muted-foreground">Событий пока нет.</p>
        ) : (
          <ul className="divide-y divide-border/50">
            {stats.recentEvents.map((event, index) => (
              <li key={`${event.telegramId}-${event.createdAt}-${index}`} className="py-2 flex items-center justify-between gap-3 text-sm">
                <div className="min-w-0">
                  <span className="font-medium">
                    {event.telegramUsername ? `@${event.telegramUsername}` : `id ${event.telegramId}`}
                  </span>
                  <span className="mx-2 text-muted-foreground">·</span>
                  <code className="text-primary">{event.command}</code>
                </div>
                <span className="text-muted-foreground text-xs shrink-0">{formatRelative(event.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <p className="text-xs text-muted-foreground">
        Данные обновляются при каждом сообщении пользователя в бота. Тексты сообщений не хранятся — только имя
        команды или категория («текст», «медиа»). События старше 90 дней удаляются автоматически. Статистика
        кэшируется на минуту — кнопка «Обновить» перечитывает её сразу.
      </p>
    </div>
  )
}