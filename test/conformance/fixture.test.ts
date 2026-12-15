import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { verifyGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { REPLY_OUTPUT } from "../../src/handlers/reply.ts"
import { SEND_OUTPUT } from "../../src/handlers/send.ts"
import { manifest, packageName } from "../../src/manifest.ts"
import { fakeTelegram, sends } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

interface RecordedGrantCase {
  readonly name: string
  readonly token: string
  readonly input: unknown
  readonly request: Readonly<Record<string, unknown>>
  readonly store?: { readonly used?: readonly string[] }
  readonly expect: { readonly ok: boolean; readonly code?: string }
}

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
  readonly actions?: ReadonlyArray<{
    readonly id: string
    readonly preview?: { readonly answer?: unknown }
    readonly commit?: { readonly answer?: unknown }
  }>
  readonly grants?: { readonly publicKey: string; readonly cases: readonly RecordedGrantCase[] }
  readonly rpc?: { readonly inputs?: Readonly<Record<string, Readonly<Record<string, unknown>>>> }
}

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Fixture
const runtime = runtimeFor()

/** Values the fixture may hold by exact value, with the reason each is legitimate. */
const ALLOWED_VALUES: Readonly<Record<string, string>> = {
  "1000001": "the personal account's synthetic Telegram user id",
  "1000002": "the work account's synthetic Telegram user id",
  "telegram:1000001": "the personal account's synthetic owner id",
  "telegram:1000002": "the work account's synthetic owner id",
  "-1000000700000001": "the work account's synthetic supergroup id",
  "telegram:-1000000700000001": "the work account's synthetic supergroup party id",
}

const CONTRACT_CODE = /^[A-Z][A-Z0-9_]{2,39}$/
const GRANT_TOKEN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/
const MANIFEST_HASH = /^(?:sha256:)?[0-9a-f]{64}$/
const PUBLIC_KEY_PEM = /^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\r?\n?$/
const UNIX_SECONDS_MIN = 946_684_800
const UNIX_SECONDS_MAX = 4_102_444_800

const isTokenPath = (path: string): boolean => /^fixture\.grants\.cases\[\d+\]\.token$/.test(path)
const isPublicKeyPath = (path: string): boolean => path === "fixture.grants.publicKey"
const isCodePath = (path: string): boolean =>
  /^fixture\.(?:accounts\.(?:required|unknown)|grants\.cases\[\d+\]\.expect)\.code$/.test(path)
const isManifestPath = (path: string): boolean =>
  /^fixture\.grants\.cases\[\d+\]\.request\.manifest$/.test(path) ||
  /^fixture\.grants\.cases\[\d+\]\.token\[payload\]\.(?:manifest|digest)$/.test(path)
const isUnixSecondsPath = (path: string): boolean =>
  /^fixture\.grants\.cases\[\d+\]\.request\.now$/.test(path) ||
  /^fixture\.grants\.cases\[\d+\]\.token\[payload\]\.(?:iat|exp)$/.test(path)

const isUnixSeconds = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= UNIX_SECONDS_MIN && value <= UNIX_SECONDS_MAX

function decodeGrantPart(part: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function allowedAtPath(path: string, value: unknown): boolean {
  if (isTokenPath(path)) return typeof value === "string" && GRANT_TOKEN.test(value)
  if (isPublicKeyPath(path)) return typeof value === "string" && PUBLIC_KEY_PEM.test(value) && !value.includes("PRIVATE KEY")
  if (isCodePath(path)) return typeof value === "string" && CONTRACT_CODE.test(value)
  if (isManifestPath(path)) return typeof value === "string" && MANIFEST_HASH.test(value)
  if (isUnixSecondsPath(path)) return isUnixSeconds(value)
  return false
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
 * digits, or a phone, session, registration or secret key name. Values and paths may be allowed only by shape: a grant
 * token's decoded header and payload are scanned too, with the token's own fields allowed by shape.
 */
export function fixtureSafetyFindings(value: unknown): string[] {
  const findings: string[] = []
  const visit = (entry: unknown, path: string): void => {
    if (isTokenPath(path)) {
      if (typeof entry === "string" && GRANT_TOKEN.test(entry)) {
        const [headerPart, payloadPart] = entry.split(".")
        const header = headerPart === undefined ? undefined : decodeGrantPart(headerPart)
        const payload = payloadPart === undefined ? undefined : decodeGrantPart(payloadPart)
        if (header === undefined || payload === undefined) {
          findings.push(`${path} does not hold a decodable grant token`)
        } else {
          visit(header, `${path}[header]`)
          visit(payload, `${path}[payload]`)
        }
        return
      }
      findings.push(`${path} is not a grant token`)
    } else if (isPublicKeyPath(path)) {
      if (typeof entry === "string" && PUBLIC_KEY_PEM.test(entry) && !entry.includes("PRIVATE KEY")) return
      findings.push(`${path} is not a PEM public key`)
    } else if (isCodePath(path)) {
      if (typeof entry === "string" && CONTRACT_CODE.test(entry)) return
      findings.push(`${path} is not a contract error code`)
    } else if (isManifestPath(path)) {
      if (typeof entry === "string" && MANIFEST_HASH.test(entry)) return
      findings.push(`${path} is not a manifest hash`)
    } else if (isUnixSecondsPath(path)) {
      if (isUnixSeconds(entry)) return
      findings.push(`${path} is not a plausible Unix time in seconds`)
    }
    if (typeof entry === "number") {
      if (String(Math.abs(entry)).replace(/[^0-9]/g, "").length >= 7) findings.push(`${path} is a number of 7 or more digits`)
      return
    }
    if (typeof entry === "string") {
      if (Object.hasOwn(ALLOWED_VALUES, entry)) return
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
        if (FORBIDDEN_KEYS.has(normalized) && !allowedAtPath(childPath, child)) {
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

test("the fixture declares the changed event and no other", () => {
  assert.deepEqual(fixture.events.emitted, ["changed"])
  assert.deepEqual(manifest.events, { changed: {} })
})

test("the recorded send preview replays through plan_send, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.send")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.send action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const sendInput = fixture.rpc?.inputs?.["plan_send"]
  assert.ok(sendInput !== undefined, "the fixture records no plan_send input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_send", sendInput, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal((preview["output"] as Record<string, unknown>)["message_id"], undefined)
  assert.equal(sends(fake).length, 0)
})

test("the recorded send commit replays through commit_send, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.send")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const sendInput = fixture.rpc?.inputs?.["plan_send"]
  assert.ok(sendInput !== undefined)
  const replayRuntime = runtimeFor()
  const plan = (await run(replayRuntime, "plan_send", sendInput, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_send",
    { planId: "plan_fixture_send_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "send" } },
  ])
  const compiled = inlineOutputSchema(SEND_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  const read = (await run(replayRuntime, "chat_read", { chat: String(committed["chat_id"]), limit: 1 }, "work")) as Record<string, unknown>
  const newest = (read["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.equal(newest?.["id"], committed["message_id"])
  assert.equal(newest?.["out"], true)
  assert.equal(newest?.["text"], committed["text"])
})

test("the recorded reply preview replays through plan_reply, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.reply")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.reply action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const replyInput = fixture.rpc?.inputs?.["plan_reply"]
  assert.ok(replyInput !== undefined, "the fixture records no plan_reply input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_reply", replyInput, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal((preview["output"] as Record<string, unknown>)["message_id"], undefined)
  assert.equal(sends(fake).length, 0)
})

test("the recorded reply commit replays through commit_reply, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.reply")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const replyInput = fixture.rpc?.inputs?.["plan_reply"]
  assert.ok(replyInput !== undefined)
  const replayRuntime = runtimeFor()
  const plan = (await run(replayRuntime, "plan_reply", replyInput, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_reply",
    { planId: "plan_fixture_reply_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "reply" } },
  ])
  const compiled = inlineOutputSchema(REPLY_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  const read = (await run(replayRuntime, "chat_read", { chat: String(committed["chat_id"]), limit: 1 }, "work")) as Record<string, unknown>
  const newest = (read["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.equal(newest?.["id"], committed["message_id"])
  assert.equal(newest?.["out"], true)
  assert.equal(newest?.["text"], committed["text"])
  assert.equal(newest?.["replyTo"], committed["reply_to"])
})

test("the recorded grant cases verify and refuse with their recorded codes", async () => {
  const grants = fixture.grants
  assert.ok(grants !== undefined, "the fixture records no grants")
  assert.match(grants.publicKey, /^-----BEGIN PUBLIC KEY-----/)
  assert.equal(grants.publicKey.includes("PRIVATE KEY"), false)
  assert.deepEqual(
    grants.cases.map((entry) => entry.name),
    [
      "valid",
      "wrong-audience",
      "digest-mismatch",
      "expired",
      "replayed",
      "reply-valid",
      "reply-wrong-audience",
      "reply-digest-mismatch",
      "reply-expired",
      "reply-replayed",
    ],
  )
  for (const entry of grants.cases) {
    const header = JSON.parse(Buffer.from(entry.token.split(".")[0] ?? "", "base64url").toString("utf8")) as { readonly kid?: string }
    const kid = header.kid ?? "host"
    const used = new Set(entry.store?.used ?? [])
    const outcome = await verifyGrant({
      ...entry.request,
      grant: entry.token,
      input: entry.input,
      keys: { keys: { [kid]: grants.publicKey } },
      store: {
        consume: async (claims: { readonly jti: string }) => {
          if (used.has(claims.jti)) return false
          used.add(claims.jti)
          return true
        },
      },
    } as unknown as Parameters<typeof verifyGrant>[0])
    assert.equal(outcome.ok, entry.expect.ok, entry.name)
    if (!entry.expect.ok) {
      assert.equal(outcome.ok ? undefined : outcome.code, entry.expect.code, entry.name)
    }
  }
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
  const phoneNumber = Number(["4477", "0090", "0123"].join(""))
  const privateKey = ["-----BEGIN", "PRIVATE KEY-----", "abc", "-----END", "PRIVATE KEY-----"].join("\n")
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
    ["private key at the public key path", { grants: { publicKey: privateKey } }],
    ["phone at a grant token path", { grants: { cases: [{ token: phone }] } }],
    ["phone-shaped number at request.now", { grants: { cases: [{ request: { now: phoneNumber } }] } }],
    ["secret object at a grant token path", { grants: { cases: [{ token: { session: "", phone: "" } }] } }],
    ["phone at expect.code", { grants: { cases: [{ expect: { code: phone } }] } }],
    ["phone at request.manifest", { grants: { cases: [{ request: { manifest: phone } }] } }],
    ["phone in the reply action's cases", { grants: { cases: [{}, {}, {}, {}, {}, { token: phone }] } }],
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
