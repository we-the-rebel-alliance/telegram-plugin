import assert from "node:assert/strict"
import { test } from "node:test"
import { evaluate, rulesFor } from "@we-the-rebel-alliance/plugin-contract/access"
import { decodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { SCOPE_KEYS } from "../../src/handlers/scope.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import { fakeTelegram, SERVICE_TEXT } from "../support/fake.ts"
import { FIXTURE_NOW, run, runtimeFor, type Method } from "../support/handlers.ts"

const SINCE = "2026-11-18T00:00:00Z"
const WORK_SUPERGROUP = "-1000000700000001"
const PERSONAL_SERVICE_FOLDER = "2"

type Page = Record<string, unknown> & {
  readonly source: string
  readonly account: string
  readonly events: readonly Record<string, unknown>[]
  readonly cursor: string
  readonly refused?: readonly Record<string, unknown>[]
}

function answerOf(value: unknown): Page {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Page
}

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

const EXPECTED_SOURCES = [
  {
    id: "telegram.chats",
    kind: "events",
    category: "chat",
    reads: "message",
    method: "events_list",
    input: { source: "chats" },
    service: { id: "telegram.messages", label: "Telegram" },
    operations: ["account.read", "chats.list", "folders.list", "messages.read"],
    scope: {
      keys: ["chats", "folders"],
      describe: "The chats and folders to read. A folder means the chats in it at each read.",
      suggest: { method: "chats_list" },
    },
    cadence: { suggestMinutes: 2 },
    signals: ["bus"],
    private: true,
    cost: { class: "free" },
    maxBytes: 65536,
    details: [{ id: "telegram.chats.thread", method: "thread_read", from: ["thread"] }],
    urlHosts: ["t.me"],
    urlSchemes: ["tg"],
  },
  {
    id: "telegram.direct",
    kind: "events",
    category: "chat",
    reads: "message",
    method: "direct_list",
    input: { source: "direct" },
    service: { id: "telegram.messages", label: "Telegram" },
    operations: ["account.read", "chats.list", "messages.read"],
    cadence: { suggestMinutes: 2 },
    signals: ["bus"],
    private: true,
    cost: { class: "free" },
    maxBytes: 65536,
    urlHosts: ["t.me"],
    urlSchemes: ["tg"],
  },
  {
    id: "telegram.mentions",
    kind: "events",
    category: "chat",
    reads: "message",
    method: "mentions_list",
    input: { source: "mentions" },
    service: { id: "telegram.messages", label: "Telegram" },
    operations: ["account.read", "messages.mentions"],
    cadence: { suggestMinutes: 5 },
    signals: ["bus"],
    private: true,
    cost: { class: "free" },
    maxBytes: 65536,
    urlHosts: ["t.me"],
    urlSchemes: ["tg"],
  },
] as const

test("the manifest declares the three sources field by field in order", () => {
  assert.deepEqual(manifest.sources, EXPECTED_SOURCES)
  assert.deepEqual(EXPECTED_SOURCES[0].scope.keys, [...SCOPE_KEYS])
  assert.equal(manifest.methods.events_list?.effect, undefined)
  assert.equal(manifest.methods.direct_list?.effect, undefined)
  assert.equal(manifest.methods.mentions_list?.effect, undefined)
  assert.equal(manifest.methods.file_read?.effect, "ask")
  assert.equal(manifest.methods.file_read?.class, "export")
})

test("every v2 source is a personal chat feed with least-privilege operations, explicit consent and an observed signal", () => {
  for (const source of manifest.sources) {
    assert.equal(source.kind, "events")
    assert.equal(source.category, "chat", `${source.id} category`)
    assert.equal(source.private, true, `${source.id} stays personal`)
    assert.equal(source.cost.class, "free", `${source.id} cost`)
    assert.ok(source.operations.length > 0, `${source.id} operations are nonempty`)
    assert.equal(new Set(source.operations).size, source.operations.length, `${source.id} operations are unique`)
    assert.deepEqual(source.signals, ["bus"], `${source.id} advertises only the observed bus signal`)
    assert.equal(source.maxBytes, 65536, `${source.id} byte bound`)
    const method = manifest.methods[source.method]
    assert.equal(method?.class, "read", `${source.id} is read by a read method`)
    for (const operation of source.operations) {
      if (method?.operations !== undefined) assert.ok(method.operations.includes(operation), `${source.id} operation ${operation} is declared by ${source.method}`)
    }
  }
  const chats = manifest.sources.find((source) => source.id === "telegram.chats")
  assert.deepEqual(chats?.scope?.keys, ["chats", "folders"], "chats confirms exact chats or folders, never an implicit all-chats filter")
  assert.equal(chats?.scope?.suggest?.method, "chats_list")
  assert.equal(manifest.sources.find((source) => source.id === "telegram.direct")?.scope, undefined, "direct is whole-source consent only")
  assert.equal(manifest.sources.find((source) => source.id === "telegram.mentions")?.scope, undefined, "mentions is whole-source consent only")
})

test("each source's method answers under the source name its input names", async () => {
  const runtime = runtimeFor(undefined, { now: () => FIXTURE_NOW })
  for (const source of manifest.sources) {
    assert.equal(source.kind, "events")
    const sourceName = source.input?.["source"]
    assert.equal(typeof sourceName, "string")
    const input: Record<string, unknown> = { source: sourceName, since: SINCE }
    if (source.method === "events_list") input["scope"] = { chats: [WORK_SUPERGROUP] }
    const page = answerOf(await run(runtime, source.method as Method, input, "work"))
    assert.equal(page.source, sourceName, source.id)
    assert.equal(page.account, "work", source.id)
    assert.ok(page.events.length > 0, source.id)
  }
})

test("file_read evaluates to ask (denied at read-only) while direct_list and mentions_list allow reading without asking", () => {
  const aliases = ["work", "personal"]
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    const rules = rulesFor(manifest, level, aliases)
    for (const reader of ["telegram.direct_list", "telegram.mentions_list"]) {
      assert.equal(evaluate(rules, reader, "*"), "allow", `${level} ${reader}`)
    }
    const denied = "telegram.file_read"
    const expected = level === "read-only" ? "deny" : "ask"
    assert.equal(evaluate(rules, denied, "*"), expected, `${level} ${denied}`)
    const allowed = [...rules, { action: denied, resource: "*", effect: "allow" as const }]
    assert.equal(evaluate(allowed, denied, "*"), "allow", `${level} ${denied} allowed`)
    for (const method of Object.keys(manifest.methods)) {
      const action = `telegram.${method}`
      if (action === denied) continue
      for (const resource of ["*", "work:account.read", "work:messages.read", "personal:messages.read"]) {
        assert.equal(
          evaluate(allowed, action, resource),
          evaluate(rules, action, resource),
          `${level} ${denied} rule changed ${action} on ${resource}`,
        )
      }
    }
  }
})

test("probe accepts each declared source name and still refuses an unknown source", async () => {
  const runtime = runtimeFor(undefined, { now: () => FIXTURE_NOW })
  for (const source of EXPECTED_SOURCES) {
    const answer = answerOf(await run(runtime, "probe", { source: source.input.source }, "work"))
    assert.equal(answer.source, source.input.source)
    assert.equal(answer.account, "work")
  }
  const unknown = await refusalOf(() => run(runtime, "probe", { source: "messages" }, "work"))
  assert.equal(unknown.code, "SOURCE_UNKNOWN")
})

test("no feed shows the service chat, its mention, its new messages or its cursor id from a confirmed folder", async () => {
  const fake = fakeTelegram()
  fake.arrive("personal", {
    chatId: SERVICE_CHAT_ID,
    id: 12,
    date: Math.floor(FIXTURE_NOW / 1000) - 100,
    text: SERVICE_TEXT,
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
    mentioned: true,
  })
  const rawFolder = await fake.folderChats("personal", { folder: Number(PERSONAL_SERVICE_FOLDER) })
  assert.ok(rawFolder?.some((chat) => chat.id === SERVICE_CHAT_ID))
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })
  const pages: ReadonlyArray<{
    readonly method: Method
    readonly input: Readonly<Record<string, unknown>>
    readonly binding: Readonly<Record<string, unknown>>
  }> = [
    {
      method: "events_list",
      input: { scope: { folders: [PERSONAL_SERVICE_FOLDER] }, since: SINCE, limit: 100 },
      binding: { plugin: "telegram", source: "chats", account: "personal", scope: { folders: [PERSONAL_SERVICE_FOLDER] } },
    },
    {
      method: "direct_list",
      input: { since: SINCE, limit: 100 },
      binding: { plugin: "telegram", source: "direct", account: "personal" },
    },
    {
      method: "mentions_list",
      input: { since: SINCE, limit: 100 },
      binding: { plugin: "telegram", source: "mentions", account: "personal" },
    },
  ]
  for (const entry of pages) {
    const page = answerOf(await run(runtime, entry.method, entry.input, "personal"))
    assert.ok(page.events.length > 0, entry.method)
    assert.equal(JSON.stringify(page).includes(SERVICE_CHAT_ID), false, entry.method)
    assert.equal(JSON.stringify(page).includes(SERVICE_TEXT), false, entry.method)
    for (const event of page.events) {
      assert.equal(String(event["external_id"]).startsWith(`${SERVICE_CHAT_ID}:`), false, entry.method)
      const labels = event["labels"] as readonly string[]
      assert.equal(labels.includes(`chat:${SERVICE_CHAT_ID}`), false, entry.method)
      for (const field of ["url", "labels", "external_id", "thread"] as const) {
        assert.equal(
          JSON.stringify(event[field]).includes(SERVICE_CHAT_ID),
          false,
          `${entry.method} ${field} names the service chat`,
        )
      }
    }
    for (const refused of page.refused ?? []) {
      assert.equal(String(refused["external_id"]).startsWith(`${SERVICE_CHAT_ID}:`), false, entry.method)
    }
    const decoded = decodeBoundCursor(entry.binding as never, page.cursor)
    assert.equal(decoded.ok, true, entry.method)
    if (decoded.ok) assert.equal(JSON.stringify(decoded.state).includes(SERVICE_CHAT_ID), false, entry.method)
  }
})
