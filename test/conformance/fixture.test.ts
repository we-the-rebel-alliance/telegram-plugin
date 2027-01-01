import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { verifyGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { DELETE_OUTPUT } from "../../src/handlers/delete.ts"
import { DRAFT_OUTPUT } from "../../src/handlers/draft.ts"
import { EDIT_OUTPUT } from "../../src/handlers/edit.ts"
import { FILE_READ_SCHEMA } from "../../src/handlers/file-read.ts"
import { INVITE_OUTPUT } from "../../src/handlers/invite.ts"
import { MARK_READ_OUTPUT } from "../../src/handlers/mark-read.ts"
import { NOTE_OUTPUT } from "../../src/handlers/note.ts"
import { POLL_OUTPUT } from "../../src/handlers/poll.ts"
import { POLL_READ_SCHEMA } from "../../src/handlers/poll-read.ts"
import { REACT_OUTPUT } from "../../src/handlers/react.ts"
import { REPLY_OUTPUT } from "../../src/handlers/reply.ts"
import { SCHEDULE_CANCEL_OUTPUT } from "../../src/handlers/schedule-cancel.ts"
import { SCHEDULE_OUTPUT } from "../../src/handlers/schedule.ts"
import { SCHEDULED_LIST_SCHEMA } from "../../src/handlers/scheduled-list.ts"
import { SEND_OUTPUT } from "../../src/handlers/send.ts"
import { manifest, packageName } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import { cancels, downloads, draftOf, drafts, edits, fakeTelegram, inviteCalls, markReads, memberIdsOf, ownReaction, pollCalls, queueOf, reactionCalls, removals, schedules, sends, WORK, WORK_USER, type FakeAccountData } from "../support/fake.ts"
import { FIXTURE_NOW, recordingBus, run, runtimeFor, type Method } from "../support/handlers.ts"

interface RecordedGrantCase {
  readonly name: string
  readonly token: string
  readonly input: unknown
  readonly request: Readonly<Record<string, unknown>>
  readonly store?: { readonly used?: readonly string[] }
  readonly expect: { readonly ok: boolean; readonly code?: string }
}

interface RecordedPageCase {
  readonly name: string
  readonly input: Readonly<Record<string, unknown>>
  readonly expect: string
  readonly answer: Record<string, unknown>
}

interface RecordedDetail {
  readonly id: string
  readonly event: Record<string, unknown>
  readonly input: {
    readonly account: string
    readonly scope?: Record<string, unknown>
    readonly fields: { readonly thread: string }
  }
  readonly answer: Record<string, unknown>
}

interface RecordedSource {
  readonly cases?: readonly RecordedPageCase[]
  readonly snapshot?: { readonly input?: Readonly<Record<string, unknown>>; readonly answer?: Record<string, unknown> }
  readonly probe?: { readonly answer?: Record<string, unknown> }
  readonly details?: readonly RecordedDetail[]
  readonly suggest?: { readonly answer?: Record<string, unknown> }
}

interface Fixture {
  readonly plugin: string
  readonly namespace: string
  readonly accounts: {
    readonly real: boolean
    readonly aliases: readonly string[]
    readonly required: { readonly method: string; readonly code: string }
    readonly unknown: { readonly method: string; readonly account: string; readonly code: string }
    readonly cursors?: ReadonlyArray<{
      readonly method: string
      readonly account: string
      readonly other: string
      readonly code: string
    }>
  }
  readonly probe: Readonly<Record<string, unknown>>
  readonly accounts_list: { readonly accounts: readonly unknown[]; readonly trust: string }
  readonly scheduled_list?: {
    readonly account: string
    readonly input: Readonly<Record<string, unknown>>
    readonly answer: Record<string, unknown>
  }
  readonly poll_read?: {
    readonly account: string
    readonly input: Readonly<Record<string, unknown>>
    readonly answer: Record<string, unknown>
  }
  readonly file_read?: {
    readonly account: string
    readonly input: Readonly<Record<string, unknown>>
    readonly answer: Record<string, unknown>
  }
  readonly probe_refusal: { readonly account: string; readonly refuses: string }
  readonly events: { readonly emitted: readonly string[]; readonly status: unknown }
  readonly sources?: Readonly<Record<string, RecordedSource>>
  readonly actions?: ReadonlyArray<{
    readonly id: string
    readonly preview?: { readonly answer?: unknown }
    readonly commit?: { readonly answer?: unknown }
  }>
  readonly grants?: { readonly publicKey: string; readonly cases: readonly RecordedGrantCase[] }
  readonly rpc?: {
    readonly inputs?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
    readonly calls?: readonly {
      readonly method?: unknown
      readonly ask?: unknown
      readonly expect?: { readonly code?: unknown }
    }[]
  }
}

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Fixture
const runtime = runtimeFor()
const WORK_SCHEDULED_CHAT = "-1000000700000001"
const FILE_CHAT = "1001"
const FILE_BYTES = new TextEncoder().encode("invented notes\n")
const WORK_FILE: FakeAccountData = {
  ...WORK,
  chats: [
    ...WORK.chats,
    {
      id: FILE_CHAT,
      kind: "user",
      title: "File Notes",
      username: "filenotes",
      unread: 0,
      mentions: 0,
      lastMessageAt: 1795000000,
    },
  ],
  messages: {
    ...WORK.messages,
    [FILE_CHAT]: [
      {
        chatId: FILE_CHAT,
        id: 2,
        date: 1795000000,
        out: false,
        from: { id: "2000101", name: "Kai Example" },
        text: "Notes attached.",
        mentioned: false,
        files: [{ kind: "document", name: "notes.txt", mime: "text/plain", size: FILE_BYTES.length }],
      },
    ],
  },
  fileBytes: { [FILE_CHAT]: { 2: [FILE_BYTES] } },
}
const WORK_SCHEDULED: FakeAccountData = {
  ...WORK,
  scheduled: {
    [WORK_SCHEDULED_CHAT]: [
      {
        chatId: WORK_SCHEDULED_CHAT,
        id: 1,
        sendAt: 1_800_000_000,
        out: true,
        from: { id: WORK_USER.id, name: WORK_USER.name },
        text: "A scheduled message for the work team.",
        files: [],
      },
    ],
  },
}

/** Values the fixture may hold by exact value, with the reason each is legitimate. */
const ALLOWED_VALUES: Readonly<Record<string, string>> = {
  "1000001": "the personal account's synthetic Telegram user id",
  "1000002": "the work account's synthetic Telegram user id",
  "2100101": "the work account's synthetic private chat id",
  "2000101": "the synthetic Kai sender id",
  "2000104": "the synthetic Lee sender id",
  "telegram:1000001": "the personal account's synthetic owner id",
  "telegram:1000002": "the work account's synthetic owner id",
  "telegram:2000101": "the synthetic Kai sender id",
  "telegram:2000104": "the synthetic Lee sender id",
  "telegram:2100101": "the work account's synthetic Priya sender id",
  "-1000000700000001": "the work account's synthetic supergroup id",
  "telegram:-1000000700000001": "the work account's synthetic supergroup party id",
  "chat:-1000000700000001": "the work synthetic supergroup label",
  "channel:-1000000700000001": "the work synthetic supergroup channel label",
  "https://t.me/c/999000700000001/2": "the work synthetic supergroup message link",
  "chat:2100101": "the work synthetic private chat label",
  "channel:2100101": "the work synthetic private chat channel label",
  "-1000000700000001:1": "a synthetic event id in the work supergroup",
  "-1000000700000001:2": "a synthetic event id in the work supergroup",
  "2100101:2": "a synthetic event id in the work private chat",
  "-1000000500000001": "the personal account's synthetic design supergroup id",
  "chat:-1000000500000001": "the personal synthetic design supergroup label",
  "-1000000500000001:1": "a synthetic event id in the personal design supergroup",
  "-1000000500000001:2": "a synthetic event id in the personal design supergroup",
  "-1000000500000001:3": "a synthetic event id in the personal design supergroup",
  "telegram-thread:-1000000500000001:1": "a synthetic thread key in the personal design supergroup",
  "1000002:1": "a synthetic event id in the work Saved Messages chat",
  "chat:1000002": "the work Saved Messages chat label",
  "Bo Team (-1000000700000001)": "the work synthetic supergroup note on a scheduled snapshot item",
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
  /^fixture\.(?:accounts\.(?:required|unknown|cursors\[\d+\])|grants\.cases\[\d+\]\.expect|rpc\.calls\[\d+\]\.expect)\.code$/.test(path)
const isManifestPath = (path: string): boolean =>
  /^fixture\.grants\.cases\[\d+\]\.request\.manifest$/.test(path) ||
  /^fixture\.grants\.cases\[\d+\]\.token\[payload\]\.(?:manifest|digest)$/.test(path)
const isUnixSecondsPath = (path: string): boolean =>
  /^fixture\.grants\.cases\[\d+\]\.request\.now$/.test(path) ||
  /^fixture\.grants\.cases\[\d+\]\.token\[payload\]\.(?:iat|exp)$/.test(path)
const isCursorPath = (path: string): boolean =>
  /^fixture\.sources\.[A-Za-z0-9_.]+\.(?:cases\[\d+\]\.(?:input|answer)\.cursor|details\[\d+\]\.answer\.cursor)$/.test(path)
const isCursorBindingPath = (path: string): boolean => /\.cursor\[decoded\]\.b$/.test(path)
const isCursorOwnerDigestPath = (path: string): boolean => /\.cursor\[decoded\]\.o$/.test(path)
const isCursorTimePath = (path: string): boolean => /\.cursor\[decoded\]\.t$/.test(path)
const isCursorMessageIdPath = (path: string): boolean =>
  /\.cursor\[decoded\]\.(?:i|m)$/.test(path) || /\.cursor\[decoded\]\.c\.[^.]+$/.test(path)
const isEventHashPath = (path: string): boolean =>
  /^fixture\.sources\.[A-Za-z0-9_.]+\.(?:cases\[\d+\]\.answer|details\[\d+\]\.answer)\.events\[\d+\]\.hash$/.test(path)
const CURSOR_TOKEN = /^[A-Za-z0-9_-]{1,1024}$/
const CURSOR_BINDING_HASH = /^[0-9a-f]{16}$/
const EVENT_HASH = /^sha256:[0-9a-f]{64}$/
const MAX_CURSOR_MESSAGE_ID = 2_147_483_647
const SERVICE_CHAT_NUMBER = Number(SERVICE_CHAT_ID)
const SERVICE_CHAT_TOKEN = new RegExp(`(?:^|[^0-9])${SERVICE_CHAT_ID}(?:[^0-9]|$)`)
const encodeCursorValue = (value: unknown): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64url")

const isUnixSeconds = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= UNIX_SECONDS_MIN && value <= UNIX_SECONDS_MAX
const isCursorMessageId = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= MAX_CURSOR_MESSAGE_ID
const holdsServiceChat = (value: string): boolean => SERVICE_CHAT_TOKEN.test(value)

function decodeGrantPart(part: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

/** Decode the readable JSON inside a bound cursor, whatever binding it claims. */
function decodeCursorPayload(token: string): Record<string, unknown> | undefined {
  try {
    const value = JSON.parse(Buffer.from(token, "base64url").toString("utf8")) as unknown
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
  if (isCursorPath(path)) return typeof value === "string" && CURSOR_TOKEN.test(value)
  if (isEventHashPath(path)) return typeof value === "string" && EVENT_HASH.test(value)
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
    } else if (isCursorPath(path)) {
      if (typeof entry === "string" && CURSOR_TOKEN.test(entry)) {
        const decoded = decodeCursorPayload(entry)
        if (decoded === undefined) {
          findings.push(`${path} does not hold a decodable cursor`)
          return
        }
        visit(decoded, `${path}[decoded]`)
        return
      }
      findings.push(`${path} is not a cursor token`)
    } else if (isCursorBindingPath(path)) {
      if (typeof entry === "string" && CURSOR_BINDING_HASH.test(entry)) return
      findings.push(`${path} is not a cursor binding hash`)
    } else if (isCursorOwnerDigestPath(path)) {
      if (typeof entry === "string" && CURSOR_BINDING_HASH.test(entry)) return
      findings.push(`${path} is not a cursor owner digest`)
    } else if (isCursorTimePath(path)) {
      if (isUnixSeconds(entry) || isCursorMessageId(entry)) return
      findings.push(`${path} is not a cursor time`)
    } else if (isCursorMessageIdPath(path)) {
      if (isCursorMessageId(entry)) return
      findings.push(`${path} is not a cursor message id`)
    } else if (isEventHashPath(path)) {
      if (typeof entry === "string" && EVENT_HASH.test(entry)) return
      findings.push(`${path} is not an event hash`)
    }
    if (typeof entry === "number") {
      if (Math.abs(entry) === SERVICE_CHAT_NUMBER) findings.push(`${path} is the service chat id`)
      if (String(Math.abs(entry)).replace(/[^0-9]/g, "").length >= 7) findings.push(`${path} is a number of 7 or more digits`)
      return
    }
    if (typeof entry === "string") {
      if (holdsServiceChat(entry)) findings.push(`${path} holds the service chat id`)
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
        if (holdsServiceChat(key)) findings.push(`${path} has the service chat id as a key`)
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
  assert.equal(fixture.accounts.real, false)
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

test("the recorded RPC confirmation cases refuse every commit with a valid synthetic plan when the ask is denied", () => {
  const calls = fixture.rpc?.calls ?? []
  const commits = manifest.actions.map((action) => action.commit).sort()
  assert.deepEqual(calls.map((call) => String(call.method)).sort(), commits)
  for (const call of calls) {
    assert.equal(call.ask, "denied", String(call.method))
    assert.equal(call.expect?.code, "PERMISSION_DENIED", String(call.method))
  }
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

test("the recorded edit preview replays through plan_edit, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.edit")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.edit action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const editInput = fixture.rpc?.inputs?.["plan_edit"]
  assert.ok(editInput !== undefined, "the fixture records no plan_edit input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_edit", editInput, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal((preview["output"] as Record<string, unknown>)["edited_at"], undefined)
  assert.equal(edits(fake).length, 0)
})

test("the recorded edit commit replays through commit_edit, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.edit")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const editInput = fixture.rpc?.inputs?.["plan_edit"]
  assert.ok(editInput !== undefined)
  const replayRuntime = runtimeFor()
  const plan = (await run(replayRuntime, "plan_edit", editInput, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_edit",
    { planId: "plan_fixture_edit_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "edit" } },
  ])
  const compiled = inlineOutputSchema(EDIT_OUTPUT)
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

test("the recorded delete preview replays through plan_delete, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.delete")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.delete action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const deleteInput = fixture.rpc?.inputs?.["plan_delete"]
  assert.ok(deleteInput !== undefined, "the fixture records no plan_delete input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_delete", deleteInput, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal((preview["output"] as Record<string, unknown>)["deleted"], undefined)
  assert.equal(removals(fake).length, 0)
})

test("the recorded delete commit replays through commit_delete, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.delete")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const deleteInput = fixture.rpc?.inputs?.["plan_delete"]
  assert.ok(deleteInput !== undefined)
  const replayRuntime = runtimeFor()
  const plan = (await run(replayRuntime, "plan_delete", deleteInput, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_delete",
    { planId: "plan_fixture_delete_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "delete" } },
  ])
  const compiled = inlineOutputSchema(DELETE_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  const read = (await run(replayRuntime, "chat_read", { chat: String(committed["chat_id"]), limit: 1 }, "work")) as Record<string, unknown>
  const messages = read["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.equal(messages.some((entry) => entry["id"] === committed["message_id"]), false)
})

test("the recorded mark-read preview replays through plan_mark_read, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.mark-read")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.mark-read action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_mark_read"]
  assert.ok(input !== undefined, "the fixture records no plan_mark_read input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_mark_read", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal("reaches" in preview, false)
  assert.equal(markReads(fake).length, 0)
})

test("the recorded mark-read commit replays through commit_mark_read, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.mark-read")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_mark_read"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_mark_read", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_mark_read",
    { planId: "plan_fixture_mark_read_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "mark_read" } },
  ])
  const compiled = inlineOutputSchema(MARK_READ_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal((await fake.chat("work", { id: "-1000000700000001" }))?.unread, 0)
})

test("the recorded draft preview replays through plan_draft, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.draft")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.draft action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_draft"]
  assert.ok(input !== undefined, "the fixture records no plan_draft input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_draft", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal("reaches" in preview, false)
  assert.equal(drafts(fake).length, 0)
})

test("the recorded draft commit replays through commit_draft, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.draft")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_draft"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_draft", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_draft",
    { planId: "plan_fixture_draft_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "draft" } },
    { event: "changed", data: { capability: "telegram.direct", account: "work", reason: "draft" } },
  ])
  const compiled = inlineOutputSchema(DRAFT_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(draftOf(fake, "work", "2100101"), committed["text"])
})

test("the recorded note preview replays through plan_note, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.note")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.note action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_note"]
  assert.ok(input !== undefined, "the fixture records no plan_note input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_note", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal("reaches" in preview, false)
  assert.equal(sends(fake).length, 0)
})

test("the recorded note commit replays through commit_note, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.note")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_note"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_note", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_note",
    { planId: "plan_fixture_note_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "note" } },
  ])
  const compiled = inlineOutputSchema(NOTE_OUTPUT)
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

test("the recorded react preview replays through plan_react, which writes nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.react")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.react action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_react"]
  assert.ok(input !== undefined, "the fixture records no plan_react input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_react", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.deepEqual(preview["reaches"], [{ id: "telegram:2100101", label: "Priya Example (@priyaexample)" }])
  assert.equal(reactionCalls(fake).length, 0)
})

test("the recorded react commit replays through commit_react, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.react")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_react"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_react", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_react",
    { planId: "plan_fixture_react_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "react" } },
    { event: "changed", data: { capability: "telegram.direct", account: "work", reason: "react" } },
  ])
  const compiled = inlineOutputSchema(REACT_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(ownReaction(fake, "work", "2100101", 2), committed["emoji"])
})

test("the recorded schedule preview replays through plan_schedule, which schedules nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.schedule")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.schedule action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_schedule"]
  assert.ok(input !== undefined, "the fixture records no plan_schedule input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })
  const preview = (await run(replayRuntime, "plan_schedule", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal((preview["output"] as Record<string, unknown>)["scheduled_id"], undefined)
  assert.equal(schedules(fake).length, 0)
})

test("the recorded schedule commit replays through commit_schedule, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.schedule")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_schedule"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })
  const plan = (await run(replayRuntime, "plan_schedule", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_schedule",
    { planId: "plan_fixture_schedule_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "schedule" } },
  ])
  const compiled = inlineOutputSchema(SCHEDULE_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(schedules(fake).length, 1)
  const queue = queueOf(fake, "work", WORK_SCHEDULED_CHAT)
  assert.equal(queue.length, 1)
  assert.equal(queue[0]?.id, committed["scheduled_id"])
  assert.equal(queue[0]?.text, committed["text"])
})

test("the recorded scheduled_list answer replays through scheduled_list", async () => {
  const recorded = fixture.scheduled_list
  assert.ok(recorded !== undefined, "the fixture records no scheduled_list answer")
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED } })
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const answer = (await run(replayRuntime, "scheduled_list", recorded.input, recorded.account)) as Record<string, unknown>
  assert.deepEqual(answer, recorded.answer)
  const compiled = inlineOutputSchema(SCHEDULED_LIST_SCHEMA)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.ok(fake.calls.some((call) => call.method === "scheduled"))
  assert.equal(fake.calls.some((call) => call.method === "markRead"), false)
})

test("the recorded schedule-cancel preview replays through plan_schedule_cancel, which cancels nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.schedule-cancel")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.schedule-cancel action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_schedule_cancel"]
  assert.ok(input !== undefined, "the fixture records no plan_schedule_cancel input")
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED } })
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_schedule_cancel", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal("reaches" in preview, false)
  assert.equal(cancels(fake).length, 0)
})

test("the recorded schedule-cancel commit replays through commit_schedule_cancel, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.schedule-cancel")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_schedule_cancel"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram({ data: { work: WORK_SCHEDULED } })
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_schedule_cancel", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_schedule_cancel",
    { planId: "plan_fixture_schedule_cancel_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "schedule_cancel" } },
  ])
  const compiled = inlineOutputSchema(SCHEDULE_CANCEL_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(cancels(fake).length, 1)
  const listed = (await run(replayRuntime, "scheduled_list", { chat: WORK_SCHEDULED_CHAT }, "work")) as Record<string, unknown>
  assert.deepEqual(listed["scheduled"], [])
})

test("the recorded poll preview replays through plan_poll, which creates nothing", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.poll")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.poll action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_poll"]
  assert.ok(input !== undefined, "the fixture records no plan_poll input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_poll", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal((preview["output"] as Record<string, unknown>)["message_id"], undefined)
  assert.equal(pollCalls(fake).length, 0)
})

test("the recorded poll commit replays through commit_poll, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.poll")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_poll"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_poll", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_poll",
    { planId: "plan_fixture_poll_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "poll" } },
  ])
  const compiled = inlineOutputSchema(POLL_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(pollCalls(fake).length, 1)
})

test("the recorded poll_read answer replays through poll_read", async () => {
  const recorded = fixture.poll_read
  assert.ok(recorded !== undefined, "the fixture records no poll_read answer")
  const input = fixture.rpc?.inputs?.["plan_poll"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_poll", input, "work")) as Record<string, unknown>
  await run(replayRuntime, "commit_poll", { planId: "plan_fixture_poll_1" }, "work", { ok: true, agents: [] }, { plan })
  const answer = (await run(replayRuntime, "poll_read", recorded.input, recorded.account)) as Record<string, unknown>
  assert.deepEqual(answer, recorded.answer)
  const compiled = inlineOutputSchema(POLL_READ_SCHEMA)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
})

test("the recorded file_read answer replays through file_read", async () => {
  const recorded = fixture.file_read
  assert.ok(recorded !== undefined, "the fixture records no file_read answer")
  assert.deepEqual(fixture.rpc?.inputs?.["file_read"], recorded.input)
  const folder = await mkdtemp(join(tmpdir(), "tg-fixture-"))
  try {
    const fake = fakeTelegram({ data: { work: WORK_FILE } })
    const replayRuntime = runtimeFor(undefined, { provider: fake, workingFolder: folder })
    const answer = (await run(replayRuntime, "file_read", recorded.input, recorded.account)) as Record<string, unknown>
    assert.deepEqual(answer, recorded.answer)
    assert.equal(answer["path"], "telegram-files/work-1001-2-0-notes.txt")
    assert.equal(String(answer["path"]).startsWith("telegram-files/"), true)
    assert.equal(String(answer["path"]).includes(folder), false)
    const compiled = inlineOutputSchema(FILE_READ_SCHEMA)
    assert.equal(compiled.problem, undefined, compiled.problem)
    assert.ok(compiled.check !== undefined)
    const checked = compiled.check(answer)
    assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
    assert.equal(downloads(fake).length, 1)
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("the recorded invite preview replays through plan_invite, which invites nobody", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.invite")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.invite action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  const plan = recorded as Record<string, unknown>
  const input = fixture.rpc?.inputs?.["plan_invite"]
  assert.ok(input !== undefined, "the fixture records no plan_invite input")
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(replayRuntime, "plan_invite", input, "work")) as Record<string, unknown>
  assert.deepEqual(preview["output"], plan["output"])
  assert.deepEqual(preview["reaches"], plan["reaches"])
  assert.deepEqual(preview["changes"], plan["changes"])
  assert.equal(preview["cost"], plan["cost"])
  assert.equal(preview["trust"], "untrusted")
  assert.equal(inviteCalls(fake).length, 0)
})

test("the recorded invite commit replays through commit_invite, answers the action's output and nudges changed", async () => {
  const action = fixture.actions?.find((entry) => entry.id === "telegram.invite")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const input = fixture.rpc?.inputs?.["plan_invite"]
  assert.ok(input !== undefined)
  const fake = fakeTelegram()
  const replayRuntime = runtimeFor(undefined, { provider: fake })
  const plan = (await run(replayRuntime, "plan_invite", input, "work")) as Record<string, unknown>
  const { bus, emitted } = recordingBus()
  const committed = (await run(
    replayRuntime,
    "commit_invite",
    { planId: "plan_fixture_invite_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.deepEqual(committed, recorded)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "invite" } },
  ])
  const compiled = inlineOutputSchema(INVITE_OUTPUT)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(committed)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  assert.equal(inviteCalls(fake).length, 1)
  assert.ok(memberIdsOf(fake, "work", WORK_SCHEDULED_CHAT).includes(String(committed["user_id"])))
})

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

function recordedCaseExpectation(expectation: unknown, label: string): "page" {
  switch (expectation) {
    case "page":
      return "page"
    default:
      assert.fail(`${label} records the unknown expectation ${JSON.stringify(expectation)}`)
  }
}

test("the recorded source pages, probes, details and suggest replay through the handlers", async () => {
  const recordedSources = fixture.sources
  assert.ok(recordedSources !== undefined, "the fixture records no sources")
  assert.deepEqual(
    Object.keys(recordedSources),
    manifest.sources.map((source) => source.id),
  )
  const sourceRuntime = runtimeFor(undefined, { now: () => FIXTURE_NOW })
  const scheduledSourceRuntime = runtimeFor(undefined, { provider: fakeTelegram({ data: { work: WORK_SCHEDULED } }), now: () => FIXTURE_NOW })
  for (const source of manifest.sources) {
    const recorded: RecordedSource | undefined = recordedSources[source.id]
    assert.ok(recorded !== undefined, `${source.id} records no answers`)
    if (source.kind === "events") {
      const cases: readonly RecordedPageCase[] = recorded.cases ?? []
      assert.ok(cases.length > 0, `${source.id} records no page`)
      let sawEvent = false
      for (const item of cases) {
        const expectation = recordedCaseExpectation(item.expect, `${source.id}: ${item.name}`)
        assert.equal(expectation, "page")
        const { account = "work", ...input } = item.input
        const answer = (await run(sourceRuntime, source.method as Method, input, String(account))) as Record<string, unknown>
        assert.deepEqual(answer, item.answer, `${source.id}: ${item.name}`)
        assert.equal(answer["source"], source.input?.["source"], `${source.id}: ${item.name}`)
        if (Array.isArray(answer["events"]) && answer["events"].length > 0) sawEvent = true
      }
      assert.equal(sawEvent, true, `${source.id} records no event`)
    } else {
      assert.ok(recorded.snapshot?.answer !== undefined, `${source.id} records no snapshot`)
      const { account = "work", ...input } = recorded.snapshot.input ?? {}
      const rt = source.id === "telegram.scheduled" ? scheduledSourceRuntime : sourceRuntime
      const answer = (await run(rt, source.method as Method, input, String(account))) as Record<string, unknown>
      assert.deepEqual(answer, recorded.snapshot.answer, `${source.id} snapshot`)
    }
    assert.ok(recorded.probe?.answer !== undefined, `${source.id} records no probe`)
    assert.deepEqual(
      await run(sourceRuntime, "probe", { source: source.input?.["source"] }, "work"),
      recorded.probe.answer,
      `${source.id} probe`,
    )
    const details: readonly RecordedDetail[] = recorded.details ?? []
    for (const detail of details) {
      const declared = source.details?.some((entry: { readonly id: string }) => entry.id === detail.id)
      assert.equal(declared, true, `${source.id} records undeclared detail ${detail.id}`)
      const thread = detail.event["thread"]
      assert.equal(typeof thread, "string", `${detail.id} has no thread field`)
      assert.equal(detail.input.fields.thread, thread, `${detail.id} records another thread field`)
      assert.ok(
        detail.input.scope !== undefined && Object.keys(detail.input.scope).length > 0,
        `${detail.id} records no scope`,
      )
      const { account, scope, fields } = detail.input
      assert.equal(typeof account, "string", `${detail.id} records no account`)
      assert.deepEqual(
        await run(sourceRuntime, "thread_read", { scope, fields }, account),
        detail.answer,
        detail.id,
      )
    }
    if (source.scope?.suggest !== undefined) {
      const suggestMethod = source.scope.suggest.method
      assert.equal(typeof suggestMethod, "string", `${source.id} suggest records no method`)
      assert.ok(recorded.suggest?.answer !== undefined, `${source.id} records no suggest answer`)
      assert.deepEqual(
        await run(sourceRuntime, suggestMethod as Method, { limit: 64 }, "work"),
        recorded.suggest.answer,
        `${source.id} suggest`,
      )
    }
  }
  const chatsCases = recordedSources["telegram.chats"]?.cases ?? []
  assert.ok(
    chatsCases.some((item) => typeof item.input["cursor"] === "string"),
    "telegram.chats records no second page by cursor",
  )
})

test("the recorded account cursor refusal replays under the other alias", async () => {
  const cursors = fixture.accounts.cursors
  assert.ok(cursors !== undefined && cursors.length > 0, "the fixture records no account cursor")
  const sourceRuntime = runtimeFor(undefined, { now: () => FIXTURE_NOW })
  for (const entry of cursors) {
    const source = manifest.sources.find((candidate) => candidate.method === entry.method)
    assert.ok(source !== undefined, `no source uses ${entry.method}`)
    const recorded = fixture.sources?.[source.id]
    const caseWithCursor = (recorded?.cases ?? []).find(
      (item) =>
        item.input["account"] === entry.account &&
        typeof (item.answer as Record<string, unknown>)["cursor"] === "string",
    )
    assert.ok(caseWithCursor !== undefined, `no recorded page has a cursor for ${entry.method}`)
    const { account: _account, ...input } = caseWithCursor.input
    const error = await refusalOf(() =>
      run(
        sourceRuntime,
        entry.method as Method,
        { ...input, cursor: String(caseWithCursor.answer["cursor"]) },
        entry.other,
      ),
    )
    assert.equal(error.code, entry.code)
  }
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
      "edit-valid",
      "edit-wrong-audience",
      "edit-digest-mismatch",
      "edit-expired",
      "edit-replayed",
      "delete-valid",
      "delete-wrong-audience",
      "delete-digest-mismatch",
      "delete-expired",
      "delete-replayed",
      "schedule-valid",
      "schedule-wrong-audience",
      "schedule-digest-mismatch",
      "schedule-expired",
      "schedule-replayed",
      "poll-valid",
      "poll-wrong-audience",
      "poll-digest-mismatch",
      "poll-expired",
      "poll-replayed",
      "invite-valid",
      "invite-wrong-audience",
      "invite-digest-mismatch",
      "invite-expired",
      "invite-replayed",
      "react-valid",
      "react-wrong-audience",
      "react-digest-mismatch",
      "react-expired",
      "react-replayed",
      "forward-valid",
      "forward-wrong-audience",
      "forward-digest-mismatch",
      "forward-expired",
      "forward-replayed",
      "pin-valid",
      "pin-wrong-audience",
      "pin-digest-mismatch",
      "pin-expired",
      "pin-replayed",
      "poll-close-valid",
      "poll-close-wrong-audience",
      "poll-close-digest-mismatch",
      "poll-close-expired",
      "poll-close-replayed",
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
    ["service chat id as a chat id", { id: SERVICE_CHAT_ID }],
    ["service chat id as an event id prefix", { external_id: `${SERVICE_CHAT_ID}:11` }],
    ["service chat id as a label", { labels: [`chat:${SERVICE_CHAT_ID}`] }],
    ["service chat id as an actor id", { actors: [{ id: `telegram:${SERVICE_CHAT_ID}` }] }],
    ["service chat id as an option id", { options: [{ id: SERVICE_CHAT_ID }] }],
    [
      "service chat id and secrets inside a cursor",
      {
        sources: {
          "telegram.chats": {
            cases: [
              {
                input: {
                  cursor: encodeCursorValue({ c: SERVICE_CHAT_ID, phone, session: "a-session-value" }),
                },
              },
            ],
          },
        },
      },
    ],
    [
      "undecodable cursor",
      { sources: { "telegram.chats": { cases: [{ input: { cursor: "not-json" } }] } } },
    ],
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
    [
      "a recorded cursor with a Unix time and a known synthetic chat",
      {
        sources: {
          "telegram.chats": {
            cases: [
              {
                input: {
                  cursor: encodeCursorValue({
                    v: 2,
                    s: "chats",
                    b: "102ba552bdf2fa7f",
                    t: 1794960000,
                    c: { "-1000000700000001": 1 },
                  }),
                },
              },
            ],
          },
        },
      },
    ],
  ]
  for (const [name, value] of honest) {
    assert.deepEqual(fixtureSafetyFindings(value), [], `${name} was reported`)
  }
  assert.deepEqual(fixtureSafetyFindings({ label: "Telegram registration", count: 3 }), [])
})
