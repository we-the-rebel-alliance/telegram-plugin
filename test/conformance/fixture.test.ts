import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { manifest, packageName } from "../../src/manifest.ts"
import { fakeTelegram } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

interface Fixture {
  readonly plugin: string
  readonly namespace: string
  readonly accounts: {
    readonly real: boolean
    readonly aliases: readonly string[]
    readonly required: { readonly method: string; readonly code: string }
    readonly unknown: { readonly method: string; readonly account: string; readonly code: string }
  }
  readonly probe: Readonly<Record<string, unknown>>
  readonly accounts_list: { readonly accounts: readonly unknown[]; readonly trust: string }
  readonly probe_refusal: { readonly account: string; readonly refuses: string }
  readonly events: { readonly emitted: readonly string[]; readonly status: unknown }
}

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Fixture
const runtime = runtimeFor()

/** Values the fixture may hold by exact value, with the reason each is legitimate. */
const ALLOWED_VALUES: Readonly<Record<string, string>> = {
  "1000001": "the personal account's synthetic Telegram user id",
  "1000002": "the work account's synthetic Telegram user id",
  "telegram:1000001": "the personal account's synthetic owner id",
  "telegram:1000002": "the work account's synthetic owner id",
}

/** Paths the fixture may hold a long value at, with the reason each is legitimate. */
const ALLOWED_PATHS: Readonly<Record<string, string>> = {
  "fixture.accounts.required.code": "the conformance fixture's error code name",
  "fixture.accounts.unknown.code": "the conformance fixture's error code name",
}

const FORBIDDEN_KEYS = new Set([
  "phone",
  "phonenumber",
  "session",
  "sessionstring",
  "sessionid",
  "apiid",
  "apihash",
  "authkey",
  "registration",
  "registrationid",
  "password",
  "twosteppassword",
  "logincode",
  "otp",
  "secret",
  "token",
  "code",
])

/**
 * Every safety problem in a recorded fixture: a phone shape, a long hex run, an opaque word, a number of 7 or more
 * digits, or a phone, session, registration or secret key name. Values and paths may be allowed only by the named
 * allow lists above.
 */
export function fixtureSafetyFindings(value: unknown): string[] {
  const findings: string[] = []
  const visit = (entry: unknown, path: string): void => {
    if (typeof entry === "number") {
      if (String(Math.abs(entry)).replace(/[^0-9]/g, "").length >= 7) findings.push(`${path} is a number of 7 or more digits`)
      return
    }
    if (typeof entry === "string") {
      if (Object.hasOwn(ALLOWED_VALUES, entry) || Object.hasOwn(ALLOWED_PATHS, path)) return
      const iso = /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g
      const withoutDates = entry.replace(iso, " ")
      const plusJoined = withoutDates.replace(/\+(?=\d)[\d\s\-.()[\]]*/g, (run) => run.replace(/[\s\-.()[\]]+/g, ""))
      if (/\+\d{7,}/.test(plusJoined) || /\d{8,}/.test(withoutDates)) findings.push(`${path} holds a phone shape`)
      else if (/\d{7,}/.test(withoutDates)) findings.push(`${path} holds a run of 7 or more digits`)
      if (/[0-9a-fA-F]{32,}/.test(entry)) findings.push(`${path} holds a hex run of 32 or more`)
      if (/[A-Za-z0-9+/=_-]{40,}/.test(entry)) findings.push(`${path} holds an opaque word of 40 or more`)
      return
    }
    if (Array.isArray(entry)) {
      entry.forEach((item, index) => {
        visit(item, `${path}[${index}]`)
      })
      return
    }
    if (typeof entry === "object" && entry !== null) {
      for (const [key, child] of Object.entries(entry)) {
        const childPath = `${path}.${key}`
        const normalized = key.replace(/[_-]/g, "").toLowerCase()
        if (FORBIDDEN_KEYS.has(normalized) && !Object.hasOwn(ALLOWED_PATHS, childPath)) {
          findings.push(`${childPath} is a phone, session, registration or secret field`)
        }
        visit(child, childPath)
      }
    }
  }
  visit(value, "fixture")
  return findings
}

test("the fixture was recorded for this package and names two accounts", () => {
  assert.equal(fixture.plugin, packageName)
  assert.equal(fixture.namespace, manifest.plugin.summary)
  assert.equal(fixture.accounts.real, true)
  assert.deepEqual(fixture.accounts.aliases, ["work", "personal"])
  assert.deepEqual(fixture.accounts.required, { method: "probe", code: "ACCOUNT_REQUIRED" })
  assert.deepEqual(fixture.accounts.unknown, { method: "probe", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" })
})

test("the recorded status, accounts_list and probe answers are what the handlers answer today", async () => {
  assert.deepEqual(await run(runtime, "status", {}), fixture.events.status)
  assert.deepEqual(await run(runtime, "accounts_list", {}), fixture.accounts_list)
  assert.equal(fixture.accounts_list.trust, "untrusted")
  for (const alias of fixture.accounts.aliases) {
    assert.deepEqual(await run(runtime, "probe", {}, alias), fixture.probe[alias], alias)
  }
})

test("the recorded probe refusal is what the handler answers today", async () => {
  assert.equal(fixture.probe_refusal.account, "work")
  const signedOut = runtimeFor(undefined, { provider: fakeTelegram({ signedOut: [fixture.probe_refusal.account] }) })
  let message: string | undefined
  try {
    await run(signedOut, "probe", {}, fixture.probe_refusal.account)
  } catch (error) {
    message = error instanceof Error ? error.message : String(error)
  }
  assert.equal(message, fixture.probe_refusal.refuses)
})

test("the fixture declares no bus event", () => {
  assert.deepEqual(fixture.events.emitted, [])
  assert.deepEqual(manifest.events, {})
})

test("the fixture holds nothing shaped like a phone number, a session or a registration value", () => {
  const data = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as unknown
  assert.deepEqual(fixtureSafetyFindings(data), [])
})

test("the fixture safety scan reports each planted shape", () => {
  const country = ["+", "44"].join("")
  const phone = [country, "7700", "900", "123"].join(" ")
  const compact = phone.replaceAll(" ", "")
  const bare = compact.slice(1)
  const hexWord = ["0123456789abcdef", "0123456789abcdef"].join("")
  const opaque = ["abcdefghij", "abcdefghij", "abcdefghij", "abcdefghij", "abcdefghij"].join("")
  const seven = ["123", "4567"].join("")
  const ten = ["12345", "67890"].join("")
  const planted: ReadonlyArray<readonly [string, unknown]> = [
    ["label with a spaced phone", { label: `Bo Example ${phone}` }],
    ["label with a bracketed phone", { label: [country, "(7700)", "[900]", "123"].join(" ") }],
    ["label with a compact phone", { label: `Bo Example ${compact}` }],
    ["spaced phone inside a sentence", { text: `Please call Bo on ${phone} before noon` }],
    ["bare ten-digit run inside a sentence", { text: `Reference ${ten} is ready` }],
    ["bare phone string", { label: bare }],
    ["hex run", { value: hexWord }],
    ["seven-digit number", { value: Number(seven) }],
    ["numeric phone", { value: Number(bare) }],
    ["seven-digit string", { value: seven }],
    ["opaque word", { value: opaque }],
    ["phone at the removed public key path", { grants: { publicKey: phone } }],
    ["snake_case phone key", { phone_number: "" }],
    ["camelCase phone key", { phoneNumber: "" }],
    ["session key", { session: "" }],
    ["snake_case api id key", { api_id: "" }],
    ["camelCase api id key", { apiId: "" }],
    ["snake_case api hash key", { api_hash: "" }],
    ["camelCase api hash key", { apiHash: "" }],
    ["snake_case auth key", { auth_key: "" }],
    ["camelCase auth key", { authKey: "" }],
    ["registration key", { registration: "" }],
    ["password key", { password: "" }],
    ["code key", { code: "" }],
    ["snake_case login code key", { login_code: "" }],
    ["camelCase login code key", { loginCode: "" }],
    ["otp key", { otp: "" }],
    ["secret key", { secret: "" }],
    ["token key", { token: "" }],
    ["snake_case two step password key", { two_step_password: "" }],
    ["camelCase two step password key", { twoStepPassword: "" }],
  ]
  for (const [name, value] of planted) {
    assert.ok(fixtureSafetyFindings(value).length > 0, `${name} was not reported`)
  }
  const honest: ReadonlyArray<readonly [string, unknown]> = [
    ["an ISO date", { at: "2026-12-15" }],
    ["an ISO date-time with Z", { at: "2026-12-15T10:30:00Z" }],
    ["an ISO date-time with an offset", { at: "2026-12-15T10:30:00.000+01:00" }],
    ["a dotted date and time in prose", { text: "Meet at 10.30 on 15.12.2026" }],
    ["a hyphenated message id", { id: "msg-12-34-56-78" }],
  ]
  for (const [name, value] of honest) {
    assert.deepEqual(fixtureSafetyFindings(value), [], `${name} was reported`)
  }
  assert.deepEqual(fixtureSafetyFindings({ label: "Telegram registration", count: 3 }), [])
})
