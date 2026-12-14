import pg from 'pg'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { commandOf, createCode, errorLabel, eventCommandOf, scanEpisodes } from './core.mjs'

const token = process.env.TELEGRAM_BOT_TOKEN
const connectionString = process.env.DATABASE_URL
const siteUrl = new URL(process.env.SITE_URL || 'https://weeb-x.com').origin
const interval = Number(process.env.TELEGRAM_SCAN_INTERVAL_MS || 1800000)
if (!token || !connectionString) throw new Error('TELEGRAM_BOT_TOKEN and DATABASE_URL are required')
if (!Number.isFinite(interval) || interval < 60000) throw new Error('Scan interval must be >= 60000ms')
const db = new pg.Client({
  connectionString,
  ssl: { rejectUnauthorized: false },
})
let stopping = false
const abort = new AbortController()
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { stopping = true; abort.abort() })
db.on('error', error => { console.error(`[telegram] Database connection lost (${errorLabel(error)})`); process.exit(1) })

function httpError(service, status) {
  return Object.assign(new Error(`${service} HTTP ${status}`), { status })
}

async function telegram(method, body) {
  // Sequential requests, including deliveries, avoid global Telegram flood limits.
  await sleep(50)
  const response = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(40000)]),
  })
  if (!response.ok) throw httpError('Telegram API', response.status)
  const data = await response.json()
  if (!data?.ok) {
    if (Number.isInteger(data?.error_code)) throw httpError('Telegram API', data.error_code)
    throw new Error('Invalid Telegram API response')
  }
  return data.result
}

async function handle(message) {
  const command = commandOf(message)
  if (!command) return
  const chatId = message.chat.id
  const send = text => telegram('sendMessage', { chat_id: chatId, text })
  const settings = `${siteUrl}/link`
  if (command === '/link') {
    // Reuse a live code: repeated commands do not invalidate the user's browser tab.
    const { rows } = await db.query(`SELECT code FROM telegram_link_codes
      WHERE telegram_id = $1 AND status = 'pending' AND expires_at > now()
      ORDER BY created_at DESC LIMIT 1`, [message.from.id])
    const code = rows[0]?.code || createCode()
    if (!rows.length) await db.query(`INSERT INTO telegram_link_codes
      (code, telegram_id, telegram_username, expires_at) VALUES ($1, $2, $3, now() + interval '10 minutes')`,
    [code, message.from.id, message.from.username || null])
    return send(`Войдите в свой аккаунт на сайте и подтвердите привязку:\n${settings}?code=${code}\nКод: ${code} (действует до 10 минут). Никому его не сообщайте.\nПосле подтверждения: /sync`)
  }
  if (command === '/sync') {
    const { rows } = await db.query(`SELECT l.notifications_enabled,
      (SELECT count(*) FROM title_subscriptions s WHERE s.user_id = l.user_id AND s.notify_new_episodes) AS count
      FROM telegram_links l WHERE l.telegram_id = $1`, [message.from.id])
    if (!rows.length) return send('Аккаунт ещё не привязан. Отправьте /link.')
    return send(`Аккаунт подключён. Подписок на новые серии: ${rows[0].count}.\nTelegram-уведомления: ${rows[0].notifications_enabled ? 'включены' : 'выключены'}.\nПодписки синхронизируются автоматически с сайтом. Проверка серий — по расписанию.\nНастройки: ${settings}`)
  }
  return send(`Weebx · бот 0.1\n/link — привязать аккаунт через сайт\n/sync — проверить связь и подписки\nНовые серии проверяются автоматически. Подписки редактируются на страницах тайтлов, настройки Telegram — ${settings}`)
}

// Статистика использования для админки: одна строка на каждое личное
// сообщение (команда, текст или медиа). user_id подставляется сабквери из
// telegram_links — событие пишется и до привязки аккаунта. Тексты сообщений
// не хранятся, см. миграцию 20261213000000_telegram_bot_activity.sql.
async function recordEvent(message) {
  const command = eventCommandOf(message)
  if (!command) return
  await db.query(`INSERT INTO telegram_bot_events (telegram_id, user_id, command)
    VALUES ($1, (SELECT user_id FROM telegram_links WHERE telegram_id = $1), $2)`,
    [message.from.id, command])
}

async function fetchEpisodes(id) {
  await sleep(1100) // Shikimori: <= 1 request/second, cache per title within each scan.
  const response = await fetch(`https://shikimori.one/api/animes/${id}`, {
    headers: { 'User-Agent': 'Weebx-Telegram/0.1' },
    signal: AbortSignal.any([abort.signal, AbortSignal.timeout(15000)]),
  })
  if (!response.ok) throw httpError('Shikimori', response.status)
  return (await response.json())?.episodes_aired
}

let startupStage = 'database connection'
const instanceId = randomUUID()
const LEASE_SECONDS = 120
// Состояние фонового скана: один цикл за раз, следующий — по расписанию.
let nextScan = 0
let scanRunning = false

async function runScanCycle() {
  if (scanRunning || stopping) return
  scanRunning = true
  try {
    const stats = await scanEpisodes({ db, telegram, fetchEpisodes, siteUrl, shouldStop: () => stopping })
    console.log(`[telegram] Episode scan complete: ${JSON.stringify(stats)}`)
    nextScan = Date.now() + interval
  } catch (error) {
    if (!stopping) {
      console.error(`[telegram] Episode scan failed to load subscriptions (${errorLabel(error)}); retry in 60s`)
      nextScan = Date.now() + 60000
    }
  } finally {
    scanRunning = false
  }
  if (stopping) return
  // Чистка независима от результата скана: протухшие коды и старые события
  // надо убирать и тогда, когда Shikimori недоступен.
  try {
    await db.query('SELECT cleanup_telegram_link_codes()')
    await db.query('SELECT cleanup_telegram_bot_events()')
  } catch (error) {
    if (!stopping) console.error(`[telegram] Cleanup failed (${errorLabel(error)})`)
  }
}

async function main() {
  await db.connect()
  startupStage = 'single-instance lock'
  // Transaction pooler (port 6543) drops session state between queries, so
  // session-level advisory locks are unreliable. Use a lease row instead:
  // an owner id + expiry, renewed by a background heartbeat every 30 seconds.
  await db.query(`CREATE TABLE IF NOT EXISTS telegram_bot_lock (
    id int PRIMARY KEY CHECK (id = 1), owner text NOT NULL, expires_at timestamptz NOT NULL)`)
  const { rows } = await db.query(`INSERT INTO telegram_bot_lock (id, owner, expires_at)
    VALUES (1, $1, now() + make_interval(secs => $2))
    ON CONFLICT (id) DO UPDATE
    SET owner = $1, expires_at = now() + make_interval(secs => $2)
    WHERE telegram_bot_lock.expires_at < now()
    RETURNING owner`, [instanceId, LEASE_SECONDS])
  if (rows[0]?.owner !== instanceId) throw new Error('Instance lease is still held (another bot or a recent restart)')
  const heartbeat = setInterval(() => {
    db.query(`UPDATE telegram_bot_lock SET expires_at = now() + make_interval(secs => $2)
      WHERE id = 1 AND owner = $1 RETURNING id`, [instanceId, LEASE_SECONDS])
      .then(({ rows }) => {
        if (!rows.length) { console.error('[telegram] Lost instance lock; exiting'); process.exit(1) }
      })
      .catch(error => console.error(`[telegram] Lease heartbeat failed (${errorLabel(error)})`))
  }, 30000)
  heartbeat.unref()
  startupStage = 'database schema / migrations'
  await db.query('SELECT subscription_id FROM telegram_episode_cursors LIMIT 0')
  await db.query('SELECT telegram_id FROM telegram_links LIMIT 0')
  await db.query('SELECT code FROM telegram_link_codes LIMIT 0')
  await db.query('SELECT anime_id FROM title_subscriptions LIMIT 0')
  await db.query('SELECT telegram_id FROM telegram_bot_events LIMIT 0')
  await db.query('SELECT update_offset FROM telegram_bot_state LIMIT 0')
  // Смещение getUpdates переживает рестарт: иначе каждый деплой повторно
  // обрабатывал последние апдейты — дубль события в статистике, второй ответ
  // на команду и лишний код привязки. См. миграцию
  // 20261214000001_telegram_bot_update_offset.sql.
  const { rows: stateRows } = await db.query('SELECT update_offset FROM telegram_bot_state WHERE id = 1')
  let offset = Number(stateRows[0]?.update_offset || 0)
  startupStage = 'Telegram setMyCommands'
  await telegram('setMyCommands', { commands: [
    { command: 'start', description: 'Помощь' },
    { command: 'link', description: 'Привязать аккаунт' },
    { command: 'sync', description: 'Проверить синхронизацию' },
  ] })
  console.log(`[telegram] Bot 0.1 started; episode scan interval=${interval}ms; resume offset=${offset}`)
  while (!stopping) {
    // Скан серий идёт ФОНОМ и не задерживает команды. Раньше он выполнялся
    // прямо в этом цикле: на каждую проверяемую подписку уходит >=1.1 с
    // (лимит Shikimori), и на сотне тайтлов бот полторы-две минуты не читал
    // getUpdates — человек писал /link и ждал ответа молча.
    // pg.Client выполняет запросы последовательно, но запросы скана короткие
    // (долгие здесь только внешние HTTP-вызовы), поэтому очередь не копится.
    if (!scanRunning && Date.now() >= nextScan) void runScanCycle()
    if (stopping) break
    try {
      const updates = await telegram('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] })
      for (const update of updates) {
        // Статистика использования пишется отдельно от ответа на команду:
        // сбой записи не должен лишать пользователя ответа бота.
        try { await recordEvent(update.message) }
        catch (error) { console.error(`[telegram] Usage event logging failed (${errorLabel(error)})`) }
        try { await handle(update.message) }
        catch { console.error('[telegram] Command failed; user can retry') }
        offset = update.update_id + 1
        // Пишем смещение сразу после обработки: рестарт между апдейтами не
        // должен отдавать их заново. Гарантия — at-least-once, потерять
        // сообщение хуже, чем изредка повторить.
        try {
          // Upsert, а не UPDATE: если строку состояния кто-то удалил, бот не
          // должен молча терять смещение (UPDATE по несуществующей строке — не
          // ошибка, и рестарт снова пошёл бы с нуля).
          await db.query(`INSERT INTO telegram_bot_state (id, update_offset, updated_at)
            VALUES (1, $1, now())
            ON CONFLICT (id) DO UPDATE SET update_offset = EXCLUDED.update_offset, updated_at = now()`, [offset])
        } catch (error) {
          console.error(`[telegram] Offset persist failed (${errorLabel(error)})`)
        }
      }
    } catch (error) {
      if (!stopping) {
        console.error(`[telegram] Telegram getUpdates failed (${errorLabel(error)}); retrying`)
        await sleep(5000)
      }
    }
  }
  // Даём фоновому скану договориться с базой до её закрытия в finally:
  // abort() уже прервал внешние запросы, поэтому ожидание короткое.
  for (let i = 0; i < 100 && scanRunning; i++) await sleep(100)
}
main().catch(error => {
  const dbPass = (() => {
    try { return decodeURIComponent(new URL(connectionString).password) } catch { return '' }
  })()
  const redact = s => {
    let out = String(s || '').replace(/:\/\/[^/\s]+@/g, '://***@')
    for (const secret of [token, connectionString, dbPass]) {
      if (secret) out = out.replaceAll(secret, '[REDACTED]')
    }
    return out
  }
  const list = [error, error?.cause, ...(Array.isArray(error?.errors) ? error.errors : [])]
  const code = [...new Set(list.map(e => e?.code).filter(Boolean))].join(',')
  const msg = redact([...new Set(list.map(e => e?.message).filter(Boolean))].join(' | '))
  console.error(`[telegram] Startup failed at: ${startupStage}; type=${error?.name || 'Error'}${code ? `; code=${code}` : ''}${msg ? `; msg=${msg}` : ''}`)
  process.exitCode = 1
})
  .finally(async () => {
    // Release the lease so a restart does not wait out the remaining TTL.
    try { await db.query('DELETE FROM telegram_bot_lock WHERE id = 1 AND owner = $1', [instanceId]) } catch {}
    await db.end().catch(() => {})
  })
