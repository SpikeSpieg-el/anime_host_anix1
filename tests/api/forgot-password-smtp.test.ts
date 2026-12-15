import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const { createClient, resetPasswordForEmail } = vi.hoisted(() => ({
  createClient: vi.fn(),
  resetPasswordForEmail: vi.fn(),
}))
vi.mock("@supabase/supabase-js", () => ({ createClient }))

import { POST } from "@/app/api/auth/forgot-password/route"

const request = (email: string) => new Request("http://localhost/api/auth/forgot-password", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ email }),
})

describe("password reset via Supabase SMTP", () => {
  beforeEach(() => {
    vi.stubEnv("PASSWORD_RESET_VIA_SUPABASE_SMTP", "true")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key")
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "")
    createClient.mockReturnValue({ auth: { resetPasswordForEmail } })
    resetPasswordForEmail.mockResolvedValue({ error: null })
  })
  afterEach(() => vi.unstubAllEnvs())

  it("uses Supabase Auth instead of the service-role or external mail APIs", async () => {
    const response = await POST(request("user@example.com"))
    expect(await response.json()).toEqual({ success: true })
    expect(createClient).toHaveBeenCalledWith("https://example.supabase.co", "anon-key", {
      auth: { autoRefreshToken: false, persistSession: false, flowType: "implicit" },
    })
    expect(resetPasswordForEmail).toHaveBeenCalledWith("user@example.com", {
      redirectTo: "https://weeb-x.com/reset-password",
    })
  })

  it("does not disclose auth errors or email addresses to the caller", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    resetPasswordForEmail.mockResolvedValue({ error: { status: 429, code: "over_email_send_rate_limit" } })
    const response = await POST(request("user@example.com"))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ success: true })
  })

  it("reports missing configuration without calling Supabase", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "")
    vi.spyOn(console, "error").mockImplementation(() => {})
    const response = await POST(request("user@example.com"))
    expect(response.status).toBe(500)
    expect(createClient).not.toHaveBeenCalled()
  })

  it("rejects invalid input", async () => {
    const response = await POST(request("not-an-email"))
    expect(response.status).toBe(400)
    expect(createClient).not.toHaveBeenCalled()
  })
})
