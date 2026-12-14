import { createClient } from "@supabase/supabase-js"
import { NextResponse } from "next/server"

export const dynamic = "force-dynamic"

const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{8}$/

function getSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !supabaseServiceKey) return null
  return createClient(supabaseUrl, supabaseServiceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
}

async function getAuthenticatedUser(request: Request) {
  const authHeader = request.headers.get("authorization")
  if (!authHeader?.startsWith("Bearer ")) return null

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !supabaseAnonKey) return null

  const supabaseAuth = createClient(supabaseUrl, supabaseAnonKey)
  const { data, error } = await supabaseAuth.auth.getUser(authHeader.substring(7))
  if (error || !data?.user) return null
  return data.user
}

/** GET — статус привязки текущего пользователя */
export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser(request)
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const supabaseAdmin = getSupabaseAdmin()
    if (!supabaseAdmin) {
      return NextResponse.json({ success: false, error: "Server configuration error" }, { status: 500 })
    }

    const { data, error } = await supabaseAdmin
      .from("telegram_links")
      .select("telegram_username, linked_at, notifications_enabled")
      .eq("user_id", user.id)
      .limit(1)
      .maybeSingle()

    if (error) {
      console.error("[telegram/link] GET failed:", error)
      return NextResponse.json({ success: false, error: "Failed to load link" }, { status: 500 })
    }

    const row = data as {
      telegram_username?: string | null
      linked_at?: string | null
      notifications_enabled?: boolean
    } | null

    return NextResponse.json({
      success: true,
      linked: Boolean(row),
      telegramUsername: row?.telegram_username ?? null,
      linkedAt: row?.linked_at ?? null,
      notificationsEnabled: row?.notifications_enabled ?? true,
    })
  } catch (error) {
    console.error("[telegram/link] GET error:", error)
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 })
  }
}

/** POST — подтвердить код и привязать аккаунт */
export async function POST(request: Request) {
  try {
    const user = await getAuthenticatedUser(request)
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    let code: unknown
    try {
      const body = await request.json()
      code = body?.code
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 })
    }

    if (typeof code !== "string" || !CODE_PATTERN.test(code.trim().toUpperCase())) {
      return NextResponse.json({ success: false, error: "Invalid code format" }, { status: 400 })
    }

    const supabaseAdmin = getSupabaseAdmin()
    if (!supabaseAdmin) {
      return NextResponse.json({ success: false, error: "Server configuration error" }, { status: 500 })
    }

    const normalized = code.trim().toUpperCase()

    // Вся привязка — одна транзакция в БД (миграция
    // 20261214000002_consume_telegram_link_code.sql): проверка срока, погашение
    // кода, удаление прежних привязок и вставка новой. Раньше это были четыре
    // отдельных запроса, поэтому падение INSERT оставляло человека без
    // привязки вообще, а код уже был потрачен.
    const { data, error } = await supabaseAdmin.rpc("consume_telegram_link_code", {
      p_code: normalized,
      p_user_id: user.id,
    })

    if (error) {
      console.error("[telegram/link] consume link code failed:", error)
      // PGRST202/42883 — на сервере не применена миграция. Это ошибка
      // развёртывания, и сообщать «не удалось привязать» было бы враньём.
      const missingFunction = error.code === "PGRST202" || error.code === "42883"
      return NextResponse.json(
        { success: false, error: missingFunction ? "Server misconfigured" : "Failed to link account" },
        { status: 500 },
      )
    }

    const result = (data ?? {}) as { ok?: boolean; error?: string; telegram_username?: string | null }

    if (!result.ok) {
      if (result.error === "expired") {
        return NextResponse.json({ success: false, error: "Code has expired" }, { status: 410 })
      }
      if (result.error === "invalid_code") {
        return NextResponse.json({ success: false, error: "Invalid code format" }, { status: 400 })
      }
      return NextResponse.json(
        { success: false, error: "Code not found or already used" },
        { status: 404 },
      )
    }

    return NextResponse.json({
      success: true,
      telegramUsername: result.telegram_username ?? null,
    })
  } catch (error) {
    console.error("[telegram/link] POST error:", error)
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 })
  }
}

/**
 * PATCH — включить/выключить уведомления в Telegram.
 *
 * Зачем это отдельный метод, а не `POST` с флагом
 * -----------------------------------------------
 * Флаг `notifications_enabled` существует, читается ботом и никем не менялся:
 * при привязке записывался `true`, и всё. Человек не мог ни заглушить
 * Telegram, ни включить его обратно — единственным способом было отвязать
 * аккаунт, то есть потерять и привязку, и подписки.
 *
 * Семантика флага
 * ---------------
 * Он управляет ТОЛЬКО каналом Telegram. Web-push живёт отдельно и
 * разрешается самим браузером (`push_subscriptions`), колокольчик на сайте —
 * тоже отдельная вещь. Поэтому выключение здесь не значит «уведомлений не
 * будет»: колокольчик и push продолжат приходить, а сообщения в Telegram
 * перестанут. Так и написано в интерфейсе, чтобы человек не гадал.
 *
 * Тело: `{ "notificationsEnabled": boolean }`.
 */
export async function PATCH(request: Request) {
  try {
    const user = await getAuthenticatedUser(request)
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ success: false, error: "Invalid JSON" }, { status: 400 })
    }

    // Строго boolean: `notificationsEnabled: "false"` — это строка, и её
    // неявное приведение к true означало бы, что человек нажал «выключить»,
    // а уведомления остались включены. Тихий отказ от действия хуже ошибки.
    const value = (body as { notificationsEnabled?: unknown } | null)?.notificationsEnabled
    if (typeof value !== "boolean") {
      return NextResponse.json(
        { success: false, error: "notificationsEnabled must be a boolean" },
        { status: 400 },
      )
    }

    const supabaseAdmin = getSupabaseAdmin()
    if (!supabaseAdmin) {
      return NextResponse.json({ success: false, error: "Server configuration error" }, { status: 500 })
    }

    // .select("id") нужен, чтобы отличить «обновили» от «строки нет»: UPDATE
    // без совпадений Supabase ошибкой не считает, и человек получал
    // success: true, хотя Telegram уже отвязан (например, в другой вкладке).
    const { data, error } = await supabaseAdmin
      .from("telegram_links")
      .update({ notifications_enabled: value })
      .eq("user_id", user.id)
      .select("id")

    if (error) {
      console.error("[telegram/link] PATCH failed:", error)
      return NextResponse.json({ success: false, error: "Failed to update" }, { status: 500 })
    }

    if (!data || data.length === 0) {
      return NextResponse.json({ success: false, error: "Telegram is not linked" }, { status: 404 })
    }

    return NextResponse.json({ success: true, notificationsEnabled: value })
  } catch (error) {
    console.error("[telegram/link] PATCH error:", error)
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 })
  }
}

/** DELETE — отвязать Telegram от текущего аккаунта */
export async function DELETE(request: Request) {
  try {
    const user = await getAuthenticatedUser(request)
    if (!user) {
      return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 })
    }

    const supabaseAdmin = getSupabaseAdmin()
    if (!supabaseAdmin) {
      return NextResponse.json({ success: false, error: "Server configuration error" }, { status: 500 })
    }

    const { error } = await supabaseAdmin
      .from("telegram_links")
      .delete()
      .eq("user_id", user.id)

    if (error) {
      console.error("[telegram/link] DELETE failed:", error)
      return NextResponse.json({ success: false, error: "Failed to unlink account" }, { status: 500 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error("[telegram/link] DELETE error:", error)
    return NextResponse.json({ success: false, error: "Internal error" }, { status: 500 })
  }
}