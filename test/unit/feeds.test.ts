import assert from "node:assert/strict"
import { test } from "node:test"
import { decodeBoundCursor, encodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { eventHash, PAGE_SCHEMA, SourceError, type SourceEvent } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { manifest } from "../../src/manifest.ts"
import { handlersFor } from "../../src/handlers/index.ts"
import { ownerDigestOf } from "../../src/handlers/events.ts"
import { cursorBinding, cursorFor } from "../../src/handlers/inputs.ts"
import { messageLink } from "../../src/handlers/links.ts"
import { ownerOf } from "../../src/handlers/shared.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramChat, TelegramMessage, TelegramPort, TelegramSender } from "../../src/provider/port.ts"
import { fakeTelegram, PERSONAL, PERSONAL_USER, SERVICE_TEXT, WORK_USER, type FakeAccountData } from "../support/fake.ts"
import { run, runtimeFor, type Method } from "../support/handlers.ts"

interface PagedAnswer extends Record<string, unknown> {
  readonly source: string
  readonly account: string
  readonly owner: { readonly id: string; readonly label: string }
  readonly events: readonly Record<string, unknown>[]
  readonly cursor: string
  readonly more: boolean
  readonly trust: string
  readonly plugin?: string
  readonly asOf?: string
  readonly scope?: Record<string, unknown>
  readonly refused?: readonly Record<string, unknown>[]
}

const NOW = Date.parse("2026-11-21T09:00:00Z")
const AS_OF = new Date(NOW).toISOString()
const PACKAGE = "@we-the-rebel-alliance/telegram-plugin"
const PERSONAL_DIGEST = ownerDigestOf(ownerOf(PERSONAL_USER))
const KAI = "2000101"
const PRIYA = "2100101"
const DESIGN = "-1000000500000001"
const FORUM = "-1000000500000002"
const DISCUSSION = "-1000000500000003"
const CHANNEL = "-1000000600000001"
const WORK_SUPERGROUP = "-1000000700000001"

const KAI_SENDER: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
const ANA_SENDER: TelegramSender = { id: "1000001", name: "Ana Example", username: "anaexample" }
const LEE_SENDER: TelegramSender = { id: "2000104", name: "Lee Example", username: "lee_example" }

const compiledPage = inlineOutputSchema(PAGE_SCHEMA)

function answerOf(value: unknown): PagedAnswer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as PagedAnswer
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

function validates(schema: JsonSchema, answer: unknown): void {
  const compiled = inlineOutputSchema(schema)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
}

function validatePage(answer: unknown): void {
  assert.equal(compiledPage.problem, undefined, compiledPage.problem)
  assert.ok(compiledPage.check !== undefined)
  const checked = compiledPage.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
  validates(PAGE_SCHEMA, answer)
}

/** One id as the options name it for each of the two synthetic accounts. */
const bothAccounts = (id: string): string[] => [`work/${id}`, `personal/${id}`]

function runtimeWith(provider: TelegramPort = fakeTelegram(), now = NOW) {
  return runtimeFor(undefined, {
    provider,
    now: () => now,
    // Existing paging and ordering tests exercise synthetic private chats and folders explicitly.
    eventsChats: [
      KAI,
      PRIYA,
      DESIGN,
      FORUM,
      DISCUSSION,
      CHANNEL,
      WORK_SUPERGROUP,
      "-4000303",
      "-4000900",
      "-1000000800000001",
      "-1000000800000002",
      "2000501",
      "2000502",
      "2000801",
      "2000802",
      "2000901",
      "2001201",
      "2001501",
      "2003601",
      "2005005",
      "2005006",
      "2005203",
    ].flatMap(bothAccounts),
    eventsFolders: ["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"].flatMap(bothAccounts),
  })
}

async function pageOf(
  runtime: ReturnType<typeof runtimeFor>,
  method: Method,
  input: Readonly<Record<string, unknown>> = {},
  account = "personal",
): Promise<PagedAnswer> {
  const answer = answerOf(await run(runtime, method, input, account))
  validatePage(answer)
  assert.equal(answer.trust, "untrusted")
  return answer
}

function idsFor(event: Omit<SourceEvent, "hash">): Record<string, string | number> {
  const external = String(event.external_id)
  const at = external.lastIndexOf(":")
  const chatId = external.slice(0, at)
  const messageId = Number(external.slice(at + 1))
  const from = event.actors?.find((actor) => actor.role === "from")
  const thread = /^telegram-thread:(-?[1-9]\d*):([1-9]\d*)$/.exec(String(event.thread ?? ""))
  return {
    chatId,
    messageId,
    peerId: chatId,
    ...(from === undefined ? {} : { senderId: from.id.replace(/^telegram:/, "") }),
    ...(thread === null ? {} : { threadId: Number(thread[2]) }),
  }
}

function hashed(event: Omit<SourceEvent, "hash">): SourceEvent {
  const withIds = Object.hasOwn(event, "ids") ? event : { ...event, ids: idsFor(event) }
  return { ...withIds, hash: eventHash(withIds) }
}

function externalIdsOf(page: PagedAnswer): string[] {
  return page.events.map((event) => String(event["external_id"]))
}

function chatOf(
  id: string,
  kind: TelegramChat["kind"],
  title: string,
  lastMessageAt?: number,
  extra: Partial<TelegramChat> = {},
): TelegramChat {
  return {
    id,
    kind,
    title,
    unread: 0,
    mentions: 0,
    ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
    ...extra,
  }
}

function messageOf(
  chatId: string,
  id: number,
  date: number,
  from: TelegramSender,
  text: string,
  extra: Partial<TelegramMessage> = {},
): TelegramMessage {
  return {
    chatId,
    id,
    date,
    out: false,
    from,
    text,
    mentioned: false,
    files: [],
    ...extra,
  }
}

function personalWith(change: Partial<FakeAccountData>): FakeAccountData {
  return { ...PERSONAL, ...change }
}

function providerWith(personal: FakeAccountData) {
  return fakeTelegram({ data: { personal } })
}

async function drain(
  runtime: ReturnType<typeof runtimeFor>,
  method: Method,
  input: Readonly<Record<string, unknown>>,
  limit: number,
  account = "personal",
): Promise<{ readonly seen: string[]; readonly cursor: string; readonly last: PagedAnswer }> {
  const seen: string[] = []
  let cursor: string | undefined
  let last: PagedAnswer | undefined
  for (let page = 0; page < 50; page += 1) {
    const answer = await pageOf(runtime, method, { ...input, limit, ...(cursor === undefined ? {} : { cursor }) }, account)
    seen.push(...externalIdsOf(answer))
    cursor = answer.cursor
    last = answer
    if (!answer.more) break
  }
  assert.ok(last !== undefined)
  return { seen, cursor: last.cursor, last }
}

const TIE = Date.parse("2026-12-01T10:00:00Z") / 1000
const TIE_NEXT = TIE + 1
const TIE_SINCE = "2026-12-01T00:00:00Z"
const TIE_NOW = Date.parse("2026-12-02T12:00:00Z")

const EVENTS_TIE_A = "2000501"
const EVENTS_TIE_B = "2000502"
const EVENTS_TIE_DATA = personalWith({
  chats: [
    chatOf(EVENTS_TIE_A, "user", "Alpha Person", TIE_NEXT),
    chatOf(EVENTS_TIE_B, "user", "Beta Person", TIE_NEXT),
  ],
  messages: {
    [EVENTS_TIE_A]: [
      messageOf(EVENTS_TIE_A, 10, TIE, KAI_SENDER, "A ten"),
      messageOf(EVENTS_TIE_A, 11, TIE, KAI_SENDER, "A eleven"),
      messageOf(EVENTS_TIE_A, 14, TIE_NEXT, KAI_SENDER, "A fourteen"),
    ],
    [EVENTS_TIE_B]: [
      messageOf(EVENTS_TIE_B, 12, TIE, KAI_SENDER, "B twelve"),
      messageOf(EVENTS_TIE_B, 13, TIE_NEXT, KAI_SENDER, "B thirteen"),
    ],
  },
})

const DIRECT_TIE_A = "2000601"
const DIRECT_TIE_B = "2000602"
const DIRECT_TIE_DATA = personalWith({
  chats: [
    chatOf(DIRECT_TIE_A, "user", "Alpha Person", TIE),
    chatOf(DIRECT_TIE_B, "user", "Beta Person", TIE),
    chatOf("1000001", "self", "Saved Messages", TIE),
    chatOf("-4000901", "group", "A Group", TIE),
    chatOf("-1000000900000001", "channel", "A Channel", TIE),
  ],
  messages: {
    [DIRECT_TIE_A]: [
      messageOf(DIRECT_TIE_A, 20, TIE, KAI_SENDER, "A twenty"),
      messageOf(DIRECT_TIE_A, 22, TIE, KAI_SENDER, "A twenty two"),
    ],
    [DIRECT_TIE_B]: [
      messageOf(DIRECT_TIE_B, 21, TIE, KAI_SENDER, "B twenty one"),
      messageOf(DIRECT_TIE_B, 23, TIE, KAI_SENDER, "B twenty three"),
    ],
    "1000001": [messageOf("1000001", 100, TIE, ANA_SENDER, "Saved note", { out: true })],
    "-4000901": [messageOf("-4000901", 101, TIE, KAI_SENDER, "Group note")],
    "-1000000900000001": [messageOf("-1000000900000001", 102, TIE, KAI_SENDER, "Channel note")],
  },
})

const MENTIONS_TIE_A = "2000701"
const MENTIONS_TIE_B = "2000702"
const MENTIONS_TIE_DATA = personalWith({
  chats: [
    chatOf(MENTIONS_TIE_A, "user", "Alpha Person", TIE_NEXT),
    chatOf(MENTIONS_TIE_B, "user", "Beta Person", TIE_NEXT),
  ],
  messages: {
    [MENTIONS_TIE_A]: [
      messageOf(MENTIONS_TIE_A, 30, TIE, KAI_SENDER, "A mention 30", { mentioned: true }),
      messageOf(MENTIONS_TIE_A, 31, TIE, KAI_SENDER, "A mention 31", { mentioned: true }),
      messageOf(MENTIONS_TIE_A, 34, TIE, ANA_SENDER, "A own mention", { out: true, mentioned: true }),
    ],
    [MENTIONS_TIE_B]: [
      messageOf(MENTIONS_TIE_B, 32, TIE, KAI_SENDER, "B mention 32", { mentioned: true }),
      messageOf(MENTIONS_TIE_B, 33, TIE_NEXT, KAI_SENDER, "B mention 33", { mentioned: true }),
    ],
  },
})

test("events_list answers exact events oldest first, with labels for files and the owner", async () => {
  const page = await pageOf(
    runtimeWith(),
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 10 },
    "personal",
  )
  assert.equal(page.source, "chats")
  assert.equal(page.account, "personal")
  assert.deepEqual(page.owner, { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name })
  assert.equal(page.plugin, PACKAGE)
  assert.equal(page.asOf, AS_OF)
  assert.deepEqual(page.scope, { chats: [KAI] })
  assert.equal(page.more, false)
  assert.deepEqual(externalIdsOf(page), [`${KAI}:2`, `${KAI}:8`, `${KAI}:10`])
  assert.deepEqual(
    page.events.map((event) => event["labels"]),
    [
      [`chat:${KAI}`, "file:document"],
      [`chat:${KAI}`, "file:photo"],
      [`chat:${KAI}`, "file:voice"],
    ],
  )
  assert.deepEqual(page.events[0], hashed({
    source: "chats",
    account: "personal",
    external_id: `${KAI}:2`,
    kind: "message",
    occurred_at: "2026-11-18T09:00:00.000Z",
    thread: null,
    actors: [{ role: "from", id: "telegram:2000101", name: "Kai Example" }],
    title: "The release code is ready for review.",
    text: "The release code is ready for review.",
    url: "https://t.me/kaiexample",
    labels: [`chat:${KAI}`, "file:document"],
  }))
  const ownActors = page.events[1]?.["actors"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(ownActors[0], {
    role: "from",
    id: "telegram:1000001",
    name: "Ana Example",
    self: true,
  })
})

test("message events carry chat, message and peer ids under the specific message kind, and actions map them", async () => {
  const runtime = runtimeWith()
  for (const [method, input, source] of [
    ["events_list", { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 10 }, "chats"],
    ["direct_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "direct"],
    ["mentions_list", { since: "2026-11-18T00:00:00Z" }, "mentions"],
  ] as const) {
    const page = await pageOf(runtime, method, input, "personal")
    assert.ok(page.events.length > 0, method)
    for (const event of page.events) {
      assert.equal(event["kind"], "message", method)
      const external = String(event["external_id"])
      const at = external.lastIndexOf(":")
      const ids = event["ids"] as Record<string, unknown>
      assert.equal(ids["chatId"], external.slice(0, at), method)
      assert.equal(ids["messageId"], Number(external.slice(at + 1)), method)
      assert.equal(ids["peerId"], ids["chatId"], method)
      assert.equal(typeof ids["senderId"], "string", method)
    }
    assert.equal(page.source, source)
  }
  const mapped = Object.fromEntries(manifest.actions.flatMap((action) => (action.appliesTo?.events ?? []).length > 0 ? [[action.id, action.appliesTo]] : []))
  assert.deepEqual(Object.keys(mapped).sort(), [
    "telegram.archive",
    "telegram.delete",
    "telegram.draft",
    "telegram.edit",
    "telegram.file-export",
    "telegram.forward",
    "telegram.mark-read",
    "telegram.pin",
    "telegram.poll-close",
    "telegram.react",
    "telegram.reply",
    "telegram.unpin",
  ])
  for (const action of manifest.actions) {
    for (const binding of action.appliesTo?.events ?? []) {
      assert.equal((binding as { readonly kind?: unknown }).kind, "message", action.id)
      for (const field of Object.values(binding.input)) assert.match(String(field), /^(?:account|external_id|ids\.[a-zA-Z][a-zA-Z0-9_]*)$/u)
    }
  }
  assert.deepEqual(mapped["telegram.reply"], {
    sources: ["telegram.chats", "telegram.direct", "telegram.mentions"],
    events: [{ kind: "message", input: { account: "account", chat: "ids.chatId", message: "ids.messageId" }, promptField: "text" }],
  })
})

test("direct_list answers private messages both ways with self marked and leaves other chats out", async () => {
  const page = await pageOf(runtimeWith(), "direct_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal")
  assert.equal(page.source, "direct")
  assert.equal(page.account, "personal")
  assert.deepEqual(page.owner, { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name })
  assert.equal(page.plugin, PACKAGE)
  assert.equal(page.asOf, AS_OF)
  assert.equal(page.scope, undefined)
  assert.equal(page.more, false)
  assert.deepEqual(externalIdsOf(page), [
    `${KAI}:2`,
    "3000202:3",
    "2000102:5",
    "2000103:6",
    "2000104:7",
    `${KAI}:8`,
    `${KAI}:10`,
  ])
  assert.deepEqual(
    page.events.map((event) => String(event["external_id"]).split(":")[0]),
    [KAI, "3000202", "2000102", "2000103", "2000104", KAI, KAI],
  )
  assert.deepEqual(page.events[5], hashed({
    source: "direct",
    account: "personal",
    external_id: `${KAI}:8`,
    kind: "message",
    occurred_at: "2026-11-19T09:00:00.000Z",
    thread: null,
    actors: [{ role: "from", id: "telegram:1000001", name: "Ana Example", self: true }],
    title: "Thanks. I will check the photo.",
    text: "Thanks. I will check the photo.",
    url: "https://t.me/kaiexample",
    labels: [`chat:${KAI}`, "file:photo", "self", "dm", `channel:${KAI}`],
  }))
  assert.deepEqual(page.events[0]?.["actors"], [{ role: "from", id: "telegram:2000101", name: "Kai Example" }])
  const json = JSON.stringify(page)
  assert.equal(json.includes("Saved note"), false)
  assert.equal(json.includes("Group note"), false)
  assert.equal(json.includes("Channel note"), false)
})

test("direct_list labels another person's message, an own message and an own thread reply with links", async () => {
  const PERSON = "2000199"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(PERSON, "user", "Thread Person", T0 + 3, { username: "thread_person" })],
    messages: {
      [PERSON]: [
        messageOf(PERSON, 1, T0, KAI_SENDER, "Another person."),
        messageOf(PERSON, 2, T0 + 1, ANA_SENDER, "My own message.", { out: true }),
        messageOf(PERSON, 3, T0 + 2, ANA_SENDER, "My own thread reply.", { out: true, replyToId: 1, threadId: 1 }),
      ],
    },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), TIE_NOW),
    "direct_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${PERSON}:1`, `${PERSON}:2`, `${PERSON}:3`])
  assert.deepEqual(
    page.events.map((event) => event["labels"]),
    [
      [`chat:${PERSON}`, "direct", "dm", `channel:${PERSON}`],
      [`chat:${PERSON}`, "self", "dm", `channel:${PERSON}`],
      [`chat:${PERSON}`, "thread-reply", "self-reply", "dm", `channel:${PERSON}`],
    ],
  )
  assert.deepEqual(
    page.events.map((event) => event["url"]),
    ["https://t.me/thread_person", "https://t.me/thread_person", "https://t.me/thread_person"],
  )
})

test("a direct_list event for a person with no username keeps its tg://user?id= url matching messageLink", async () => {
  const PERSON = "2000196"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const chat = chatOf(PERSON, "user", "Plain Person", T0)
  const message = messageOf(PERSON, 1, T0, KAI_SENDER, "Hello.")
  const data = personalWith({
    chats: [chat],
    messages: { [PERSON]: [message] },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), TIE_NOW),
    "direct_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${PERSON}:1`])
  assert.equal(page.events[0]?.["url"], `tg://user?id=${PERSON}`)
  assert.equal(messageLink(message, chat), `tg://user?id=${PERSON}`)
})

test("mentions_list answers exact mentions, dropping own and login-code messages", async () => {
  const page = await pageOf(runtimeWith(), "mentions_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal")
  assert.equal(page.source, "mentions")
  assert.equal(page.account, "personal")
  assert.deepEqual(page.owner, { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name })
  assert.equal(page.plugin, PACKAGE)
  assert.equal(page.asOf, AS_OF)
  assert.equal(page.scope, undefined)
  assert.equal(page.more, false)
  assert.deepEqual(externalIdsOf(page), [`${DESIGN}:4`])
  assert.deepEqual(page.events[0], hashed({
    source: "mentions",
    account: "personal",
    external_id: `${DESIGN}:4`,
    kind: "message",
    occurred_at: "2026-11-20T09:00:00.000Z",
    thread: null,
    actors: [{ role: "from", id: "telegram:2000101", name: "Kai Example" }],
    title: "Ana, can you confirm the design code?",
    text: "Ana, can you confirm the design code?",
    url: "https://t.me/c/999000500000001/4",
    labels: [`chat:${DESIGN}`, "mention", "group", `channel:${DESIGN}`],
  }))
  const json = JSON.stringify(page)
  assert.equal(json.includes(SERVICE_CHAT_ID), false)
  assert.equal(json.includes(SERVICE_TEXT), false)
})

test("mentions_list labels a basic group with group and channel and has no link", async () => {
  const GROUP = "-4000999"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(GROUP, "group", "Basic Group", T0, { username: "groupname" })],
    messages: { [GROUP]: [messageOf(GROUP, 5, T0, KAI_SENDER, "Hello Ana.", { mentioned: true })] },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), TIE_NOW),
    "mentions_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${GROUP}:5`])
  assert.equal(page.events[0]?.["url"], null)
  assert.deepEqual(page.events[0]?.["labels"], [`chat:${GROUP}`, "mention", "group", `channel:${GROUP}`])
})

test("mentions_list labels a positive chat with direct and dm and keeps its tg://user?id= link", async () => {
  const PERSON = "2000198"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(PERSON, "user", "Plain Person", T0)],
    messages: { [PERSON]: [messageOf(PERSON, 6, T0, KAI_SENDER, "Hello there.", { mentioned: true })] },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), TIE_NOW),
    "mentions_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${PERSON}:6`])
  assert.equal(page.events[0]?.["url"], `tg://user?id=${PERSON}`)
  assert.deepEqual(page.events[0]?.["labels"], [`chat:${PERSON}`, "mention", "direct", "dm", `channel:${PERSON}`])
})

test("thread_read gives a supergroup reply with threadId equal to its replyToId the parent thread and thread-reply label", async () => {
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    messages: {
      ...PERSONAL.messages,
      [DESIGN]: [
        messageOf(DESIGN, 6, T0, KAI_SENDER, "Parent message.", { replies: 1 }),
        messageOf(DESIGN, 7, T0 + 1, LEE_SENDER, "Direct reply.", { replyToId: 6, threadId: 6 }),
      ],
    },
  })
  const page = await pageOf(runtimeWith(providerWith(data)), "thread_read", { chat: DESIGN, message: 6 }, "personal")
  assert.deepEqual(externalIdsOf(page), [`${DESIGN}:6`, `${DESIGN}:7`])
  assert.equal(page.events[1]?.["thread"], `telegram-thread:${DESIGN}:6`)
  assert.deepEqual(page.events[1]?.["labels"], [`chat:${DESIGN}`, "thread-reply"])
})

test("thread_read answers a supergroup reply thread the same from a reply and its top message", async () => {
  const runtime = runtimeWith()
  const fromTop = await pageOf(runtime, "thread_read", { chat: DESIGN, message: 1 }, "personal")
  const fromReply = await pageOf(runtime, "thread_read", { chat: DESIGN, message: 2 }, "personal")
  assert.deepEqual(fromReply, fromTop)
  assert.equal(fromTop.source, "chats")
  assert.equal(fromTop.account, "personal")
  assert.deepEqual(fromTop.owner, { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name })
  assert.equal(fromTop.plugin, PACKAGE)
  assert.equal(fromTop.asOf, AS_OF)
  assert.equal(fromTop.scope, undefined)
  assert.equal(fromTop.more, false)
  assert.equal(fromTop.refused, undefined)
  assert.deepEqual(externalIdsOf(fromTop), [`${DESIGN}:1`, `${DESIGN}:2`, `${DESIGN}:3`])
  assert.deepEqual(fromTop.events[0], hashed({
    source: "chats",
    account: "personal",
    external_id: `${DESIGN}:1`,
    kind: "message",
    occurred_at: "2026-11-19T10:00:00.000Z",
    thread: `telegram-thread:${DESIGN}:1`,
    actors: [{ role: "from", id: "telegram:2000101", name: "Kai Example" }],
    title: "Design review starts here. The code draft is linked.",
    text: "Design review starts here. The code draft is linked.",
    url: "https://t.me/alpha_design/1",
    labels: [`chat:${DESIGN}`, "thread-parent"],
  }))
  assert.equal(fromTop.events[1]?.["thread"], `telegram-thread:${DESIGN}:1`)
  assert.deepEqual(fromTop.events[1]?.["labels"], [`chat:${DESIGN}`, "thread-reply"])
  assert.deepEqual(fromTop.events[2]?.["actors"], [
    { role: "from", id: "telegram:1000001", name: "Ana Example", self: true },
  ])
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats.thread", account: "personal", scope: { chats: [DESIGN] } },
    fromTop.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { t: 1, o: PERSONAL_DIGEST })
})

test("thread_read answers a forum topic and starts at the first reply when the top is absent", async () => {
  const page = await pageOf(runtimeWith(), "thread_read", { chat: FORUM, message: 10 }, "personal")
  assert.deepEqual(externalIdsOf(page), [`${FORUM}:10`, `${FORUM}:11`])
  assert.equal(page.events[1]?.["thread"], `telegram-thread:${FORUM}:10`)
  assert.deepEqual(page.events[1]?.["labels"], [`chat:${FORUM}`, "thread-reply"])
  assert.deepEqual(page.events.map((event) => event["url"]), [
    "https://t.me/design_forum/10",
    "https://t.me/design_forum/11",
  ])

  const REPLY_CHAT = "-1000000500000010"
  const absentTop = personalWith({
    chats: [
      chatOf(REPLY_CHAT, "supergroup", "Absent Topic Forum", TIE, { forum: true }),
    ],
    messages: {
      [REPLY_CHAT]: [
        messageOf(REPLY_CHAT, 7, TIE, LEE_SENDER, "Only reply.", { replyToId: 5, threadId: 5 }),
      ],
    },
  })
  const absent = await pageOf(
    runtimeWith(providerWith(absentTop)),
    "thread_read",
    { fields: { thread: `telegram-thread:${REPLY_CHAT}:5` } },
    "personal",
  )
  assert.deepEqual(externalIdsOf(absent), [`${REPLY_CHAT}:7`])
  assert.equal(absent.events[0]?.["thread"], `telegram-thread:${REPLY_CHAT}:5`)
  assert.equal(absent.more, false)
})

test("thread_read answers a channel post's comments with the discussion group's chat id", async () => {
  const page = await pageOf(runtimeWith(), "thread_read", { chat: CHANNEL, message: 1 }, "personal")
  assert.deepEqual(externalIdsOf(page), [`${CHANNEL}:1`, `${DISCUSSION}:1`, `${DISCUSSION}:2`])
  assert.deepEqual(page.events[0]?.["labels"], [`chat:${CHANNEL}`, "thread-parent"])
  assert.equal(page.events[0]?.["url"], "https://t.me/release_notes/1")
  assert.equal(page.events[2]?.["url"], "https://t.me/c/999000500000003/2")
  assert.deepEqual(page.events[1], hashed({
    source: "chats",
    account: "personal",
    external_id: `${DISCUSSION}:1`,
    kind: "message",
    occurred_at: "2026-11-19T12:30:00.000Z",
    thread: `telegram-thread:${DISCUSSION}:1`,
    actors: [{ role: "from", id: "telegram:2000101", name: "Kai Example" }],
    title: "Great news.",
    text: "Great news.",
    url: "https://t.me/c/999000500000003/1",
    labels: [`chat:${DISCUSSION}`],
  }))
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats.thread", account: "personal", scope: { chats: [CHANNEL] } },
    page.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { t: 1, o: PERSONAL_DIGEST })
})

test("thread_read answers a reply chain in a private chat oldest first, ending with the message", async () => {
  const CHAIN_CHAT = "2000401"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const chainData = personalWith({
    chats: [chatOf(CHAIN_CHAT, "user", "Chain Person", T0 + 3)],
    messages: {
      [CHAIN_CHAT]: [
        messageOf(CHAIN_CHAT, 1, T0, KAI_SENDER, "Chain root"),
        messageOf(CHAIN_CHAT, 2, T0 + 1, KAI_SENDER, "Chain reply one", { replyToId: 1 }),
        messageOf(CHAIN_CHAT, 3, T0 + 2, ANA_SENDER, "Chain reply two", { out: true, replyToId: 2 }),
        messageOf(CHAIN_CHAT, 4, T0 + 3, KAI_SENDER, "Dangling reply", { replyToId: 999 }),
      ],
    },
  })
  const runtime = runtimeWith(providerWith(chainData))
  const page = await pageOf(runtime, "thread_read", { chat: CHAIN_CHAT, message: 3 }, "personal")
  assert.deepEqual(externalIdsOf(page), [`${CHAIN_CHAT}:1`, `${CHAIN_CHAT}:2`, `${CHAIN_CHAT}:3`])
  assert.deepEqual(page.events[2], hashed({
    source: "chats",
    account: "personal",
    external_id: `${CHAIN_CHAT}:3`,
    kind: "message",
    occurred_at: new Date((T0 + 2) * 1000).toISOString(),
    thread: null,
    actors: [{ role: "from", id: "telegram:1000001", name: "Ana Example", self: true }],
    title: "Chain reply two",
    text: "Chain reply two",
    url: `tg://user?id=${CHAIN_CHAT}`,
    labels: [`chat:${CHAIN_CHAT}`],
  }))
  const dangling = await pageOf(runtime, "thread_read", { chat: CHAIN_CHAT, message: 4 }, "personal")
  assert.deepEqual(externalIdsOf(dangling), [`${CHAIN_CHAT}:4`])

  const LONG_CHAT = "2000402"
  const longMessages = Array.from({ length: 25 }, (_, index) =>
    messageOf(
      LONG_CHAT,
      index + 1,
      T0 + index,
      KAI_SENDER,
      `Chain step ${index + 1}`,
      index === 0 ? {} : { replyToId: index },
    ),
  )
  const longData = personalWith({
    chats: [chatOf(LONG_CHAT, "user", "Long Chain Person", T0 + 25)],
    messages: { [LONG_CHAT]: longMessages },
  })
  const longPage = await pageOf(runtimeWith(providerWith(longData)), "thread_read", { chat: LONG_CHAT, message: 25 }, "personal")
  const longIds = externalIdsOf(longPage)
  assert.equal(longIds.length, 21)
  assert.equal(longIds[0], `${LONG_CHAT}:5`)
  assert.equal(longIds[20], `${LONG_CHAT}:25`)
})

test("thread_read takes fields.thread from an events_list event and refuses a scope that does not confirm it", async () => {
  const runtime = runtimeWith()
  const listed = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [DESIGN] }, since: "2026-11-19T00:00:00Z", limit: 100 },
    "personal",
  )
  const thread = listed.events[0]?.["thread"]
  assert.equal(thread, `telegram-thread:${DESIGN}:1`)
  const page = await pageOf(
    runtime,
    "thread_read",
    { fields: { thread }, scope: { chats: [DESIGN] } },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${DESIGN}:1`, `${DESIGN}:2`, `${DESIGN}:3`])
  assert.deepEqual(page.scope, { chats: [DESIGN] })
  assert.equal(page.more, false)

  const emptyScope = await refusalOf(() =>
    run(runtime, "thread_read", { fields: { thread }, scope: { chats: [] } }, "personal"),
  )
  assert.equal(emptyScope.code, "INPUT_INVALID")

  for (const input of [
    { fields: { thread }, scope: { chats: [KAI] } },
    { chat: DESIGN, message: 1, scope: { chats: [KAI] } },
  ]) {
    const error = await refusalOf(() => run(runtime, "thread_read", input, "personal"))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(error.what, "the thread holds messages of a chat the scope does not confirm")
    assert.equal(error.next, "Confirm that chat too, or read the thread without a scope.")
    assert.equal(error.message.includes(DESIGN), false)
    assert.match(error.message, /^PERMISSION_DENIED: .+\. Next step: .+\.$/)
  }

  const badKey = await refusalOf(() => run(runtime, "thread_read", { fields: { thread: "not-a-thread" } }, "personal"))
  assert.equal(badKey.code, "INPUT_INVALID")
  const foreignKey = await refusalOf(() =>
    run(runtime, "thread_read", { fields: { thread: `slack-thread:${DESIGN}:1` } }, "personal"),
  )
  assert.equal(foreignKey.code, "INPUT_INVALID")
})

test("events_list pages same-second messages across chats once in order, then lists only the new message", async () => {
  const expected = [`${EVENTS_TIE_A}:10`, `${EVENTS_TIE_A}:11`, `${EVENTS_TIE_B}:12`, `${EVENTS_TIE_A}:14`, `${EVENTS_TIE_B}:13`]
  for (const limit of [1, 2]) {
    const provider = providerWith(EVENTS_TIE_DATA)
    const runtime = runtimeWith(provider)
    const drained = await drain(
      runtime,
      "events_list",
      { scope: { chats: [EVENTS_TIE_A, EVENTS_TIE_B] }, since: TIE_SINCE },
      limit,
    )
    assert.deepEqual(drained.seen, expected, `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)

    const updated = personalWith({
      chats: EVENTS_TIE_DATA.chats.map((chat) =>
        chat.id === EVENTS_TIE_A ? { ...chat, lastMessageAt: TIE_NEXT + 1 } : chat,
      ),
      messages: {
        ...EVENTS_TIE_DATA.messages,
        [EVENTS_TIE_A]: [
          ...(EVENTS_TIE_DATA.messages[EVENTS_TIE_A] ?? []),
          messageOf(EVENTS_TIE_A, 15, TIE_NEXT + 1, KAI_SENDER, "A fifteen"),
        ],
      },
    })
    const later = await pageOf(
      runtimeWith(providerWith(updated)),
      "events_list",
      { scope: { chats: [EVENTS_TIE_A, EVENTS_TIE_B] }, cursor: drained.cursor, limit: 10 },
      "personal",
    )
    assert.deepEqual(externalIdsOf(later), [`${EVENTS_TIE_A}:15`], `limit ${limit} new message`)
    assert.equal(later.more, false, `limit ${limit} new message`)
  }
})

test("direct_list pages same-second private messages once in total order, then lists only the new message", async () => {
  const expected = [`${DIRECT_TIE_A}:20`, `${DIRECT_TIE_A}:22`, `${DIRECT_TIE_B}:21`, `${DIRECT_TIE_B}:23`]
  for (const limit of [1, 2]) {
    const runtime = runtimeWith(providerWith(DIRECT_TIE_DATA))
    const drained = await drain(runtime, "direct_list", { since: TIE_SINCE }, limit)
    assert.deepEqual(drained.seen, expected, `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)

    const updated = personalWith({
      chats: DIRECT_TIE_DATA.chats.map((chat) =>
        chat.id === DIRECT_TIE_A ? { ...chat, lastMessageAt: TIE + 1 } : chat,
      ),
      messages: {
        ...DIRECT_TIE_DATA.messages,
        [DIRECT_TIE_A]: [
          ...(DIRECT_TIE_DATA.messages[DIRECT_TIE_A] ?? []),
          messageOf(DIRECT_TIE_A, 24, TIE + 1, KAI_SENDER, "A twenty four"),
        ],
      },
    })
    const later = await pageOf(
      runtimeWith(providerWith(updated)),
      "direct_list",
      { cursor: drained.cursor, limit: 10 },
      "personal",
    )
    assert.deepEqual(externalIdsOf(later), [`${DIRECT_TIE_A}:24`], `limit ${limit} new message`)
    assert.equal(later.more, false, `limit ${limit} new message`)
  }
})

test("direct_list pages overlapping per-chat message ids by effective date, chat id and message id", async () => {
  const A = "2000611"
  const B = "2000612"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Alpha Person", T0 + 2), chatOf(B, "user", "Beta Person", T0 + 1)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, "A one"),
        messageOf(A, 3, T0 + 2, KAI_SENDER, "A three"),
      ],
      [B]: [
        messageOf(B, 1, T0, KAI_SENDER, "B one"),
        messageOf(B, 2, T0 + 1, KAI_SENDER, "B two"),
        messageOf(B, 3, T0 + 1, KAI_SENDER, "B three"),
      ],
    },
  })
  const expected = [`${A}:1`, `${B}:1`, `${B}:2`, `${B}:3`, `${A}:3`]
  for (const limit of [1, 2, 3]) {
    const runtime = runtimeWith(providerWith(data), TIE_NOW)
    const drained = await drain(runtime, "direct_list", { since: TIE_SINCE }, limit)
    assert.deepEqual(drained.seen, expected, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)
    const updated = personalWith({
      chats: data.chats.map((chat) => (chat.id === A ? { ...chat, lastMessageAt: T0 + 3 } : chat)),
      messages: { ...data.messages, [A]: [...(data.messages[A] ?? []), messageOf(A, 4, T0 + 3, KAI_SENDER, "A four")] },
    })
    const later = await pageOf(runtimeWith(providerWith(updated), TIE_NOW), "direct_list", { cursor: drained.cursor, limit: 10 }, "personal")
    assert.deepEqual(externalIdsOf(later), [`${A}:4`], `limit ${limit} new message`)
  }
})

test("direct_list includes a later chat whose newest message by id carries an older date", async () => {
  const A = "2001611"
  const B = "2001612"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Alpha Person", T0 + 5), chatOf(B, "user", "Beta Person", T0)],
    messages: {
      [A]: [messageOf(A, 1, T0 + 5, KAI_SENDER, "Alpha one")],
      [B]: [
        messageOf(B, 1, T0 + 5, KAI_SENDER, "Beta one"),
        messageOf(B, 2, T0, KAI_SENDER, "Beta two"),
      ],
    },
  })
  const expected = [`${A}:1`, `${B}:1`, `${B}:2`]
  for (const limit of [1, 2]) {
    const drained = await drain(runtimeWith(providerWith(data), TIE_NOW), "direct_list", { since: TIE_SINCE }, limit)
    assert.deepEqual(drained.seen, expected, `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)
  }
})

test("direct_list reaches the cursor chat on a later chat page whose last message is dated before t", async () => {
  const C = "2001621"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Cursor Chat", T0)],
    messages: {
      [C]: [
        messageOf(C, 1, T0 + 5, KAI_SENDER, "Cursor one"),
        messageOf(C, 2, T0, KAI_SENDER, "Cursor two"),
      ],
    },
  })
  const base = providerWith(data)
  let chatPages = 0
  const port: TelegramPort = {
    ...base,
    async chats(alias, input, signal) {
      if (alias !== "personal") return base.chats(alias, input, signal)
      chatPages += 1
      if (input.offset === undefined) {
        return { chats: [chatOf("2999001", "group", "Older Group", T0)], next: "page:2" }
      }
      return { chats: [chatOf(C, "user", "Cursor Chat", T0)] }
    },
  }
  const cursor = cursorFor(cursorBinding("telegram", "direct", "personal"), { o: PERSONAL_DIGEST, t: T0 + 5, c: C, i: 1 })
  const page = await pageOf(runtimeWith(port, TIE_NOW), "direct_list", { cursor, limit: 10 }, "personal")
  assert.deepEqual(externalIdsOf(page), [`${C}:2`])
  assert.equal(page.more, false)
  assert.equal(chatPages, 2)
})

test("mentions_list pages same-second mentions across chats once in order, then lists only the new message", async () => {
  const expected = [`${MENTIONS_TIE_A}:30`, `${MENTIONS_TIE_A}:31`, `${MENTIONS_TIE_B}:32`, `${MENTIONS_TIE_B}:33`]
  for (const limit of [1, 2]) {
    const runtime = runtimeWith(providerWith(MENTIONS_TIE_DATA), TIE_NOW)
    const drained = await drain(runtime, "mentions_list", { since: TIE_SINCE }, limit)
    assert.deepEqual(drained.seen, expected, `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.seen.includes(`${MENTIONS_TIE_A}:34`), false, `limit ${limit} own message`)
    assert.equal(drained.last.more, false, `limit ${limit}`)

    const updated = personalWith({
      chats: MENTIONS_TIE_DATA.chats.map((chat) =>
        chat.id === MENTIONS_TIE_B ? { ...chat, lastMessageAt: TIE + 2 } : chat,
      ),
      messages: {
        ...MENTIONS_TIE_DATA.messages,
        [MENTIONS_TIE_B]: [
          ...(MENTIONS_TIE_DATA.messages[MENTIONS_TIE_B] ?? []),
          messageOf(MENTIONS_TIE_B, 35, TIE + 2, KAI_SENDER, "B mention 35", { mentioned: true }),
        ],
      },
    })
    const later = await pageOf(
      runtimeWith(providerWith(updated), TIE_NOW),
      "mentions_list",
      { cursor: drained.cursor, limit: 10 },
      "personal",
    )
    assert.deepEqual(externalIdsOf(later), [`${MENTIONS_TIE_B}:35`], `limit ${limit} new message`)
    assert.equal(later.more, false, `limit ${limit} new message`)
  }
})

test("mentions_list interleaves mentions from two chats by date and leaves the person's own mention out", async () => {
  const A = "2000711"
  const B = "2000712"
  const D1 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [
      chatOf(A, "user", "Alpha Person", D1 + 3),
      chatOf(B, "user", "Beta Person", D1 + 4),
    ],
    messages: {
      [A]: [
        messageOf(A, 40, D1, KAI_SENDER, "A one", { mentioned: true }),
        messageOf(A, 42, D1 + 2, KAI_SENDER, "A two", { mentioned: true }),
        messageOf(A, 44, D1 + 2, ANA_SENDER, "A own", { out: true, mentioned: true }),
      ],
      [B]: [
        messageOf(B, 41, D1 + 1, KAI_SENDER, "B one", { mentioned: true }),
        messageOf(B, 43, D1 + 3, KAI_SENDER, "B two", { mentioned: true }),
      ],
    },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), TIE_NOW),
    "mentions_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${A}:40`, `${B}:41`, `${A}:42`, `${B}:43`])
})

test("since bounds the first read and a first read without since starts 24 hours before now", async () => {
  const A = "2000801"
  const B = "2000802"
  const MID_NOW = Date.parse("2026-12-02T12:00:00Z")
  const OLD = Date.parse("2026-12-01T11:00:00Z") / 1000
  const MID = Date.parse("2026-12-01T13:00:00Z") / 1000
  const NEW = Date.parse("2026-12-01T15:00:00Z") / 1000
  const data = personalWith({
    chats: [
      chatOf(A, "user", "Alpha Person", MID),
      chatOf(B, "user", "Beta Person", NEW),
    ],
    messages: {
      [A]: [
        messageOf(A, 1, OLD, KAI_SENDER, "Old message", { mentioned: true }),
        messageOf(A, 2, MID, KAI_SENDER, "Middle message", { mentioned: true }),
      ],
      [B]: [messageOf(B, 3, NEW, KAI_SENDER, "New message", { mentioned: true })],
    },
  })
  const runtime = runtimeWith(providerWith(data), MID_NOW)
  const cases: ReadonlyArray<readonly [Method, Readonly<Record<string, unknown>>]> = [
    ["events_list", { scope: { chats: [A, B] } }],
    ["direct_list", {}],
    ["mentions_list", {}],
  ]
  for (const [method, base] of cases) {
    const byDefault = await pageOf(runtime, method, { ...base, limit: 100 }, "personal")
    assert.deepEqual(externalIdsOf(byDefault), [`${A}:2`, `${B}:3`], method)
    assert.equal(byDefault.asOf, new Date(MID_NOW).toISOString(), method)
    const later = await pageOf(runtime, method, { ...base, since: "2026-12-01T14:00:00Z", limit: 100 }, "personal")
    assert.deepEqual(externalIdsOf(later), [`${B}:3`], method)
    const earlier = await pageOf(runtime, method, { ...base, since: "2026-12-01T10:00:00Z", limit: 100 }, "personal")
    assert.deepEqual(externalIdsOf(earlier), [`${A}:1`, `${A}:2`, `${B}:3`], method)
  }
})

test("events_list reads an ISO offset in since", async () => {
  const page = await pageOf(
    runtimeWith(),
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-20T09:00:00+01:00", limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${KAI}:10`])
})

test("a cursor wins over since on every list read", async () => {
  const runtime = runtimeWith()
  const eventsFirst = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 1 },
    "personal",
  )
  const eventsSecond = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [KAI] }, cursor: eventsFirst.cursor, since: "2030-01-01", limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(eventsFirst), [`${KAI}:2`])
  assert.deepEqual(externalIdsOf(eventsSecond), [`${KAI}:8`])

  const directFirst = await pageOf(runtime, "direct_list", { since: "2026-11-18T00:00:00Z", limit: 1 }, "personal")
  const directSecond = await pageOf(
    runtime,
    "direct_list",
    { cursor: directFirst.cursor, since: "2030-01-01", limit: 1 },
    "personal",
  )
  assert.notDeepEqual(externalIdsOf(directFirst), externalIdsOf(directSecond))
  assert.equal(directSecond.events.length, 1)

  const mentionsRuntime = runtimeWith(providerWith(MENTIONS_TIE_DATA), TIE_NOW)
  const mentionsFirst = await pageOf(mentionsRuntime, "mentions_list", { since: TIE_SINCE, limit: 1 }, "personal")
  const mentionsSecond = await pageOf(
    mentionsRuntime,
    "mentions_list",
    { cursor: mentionsFirst.cursor, since: "2030-01-01", limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(mentionsFirst), [`${MENTIONS_TIE_A}:30`])
  assert.deepEqual(externalIdsOf(mentionsSecond), [`${MENTIONS_TIE_A}:31`])
})

test("feed cursors are bound to account, method, scope and state shape", async () => {
  const runtime = runtimeWith()
  const events = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 1 },
    "personal",
  )
  const directPage = await pageOf(runtime, "direct_list", { since: "2026-11-18T00:00:00Z", limit: 1 }, "personal")
  const mentionsPage = await pageOf(
    runtimeWith(providerWith(MENTIONS_TIE_DATA), TIE_NOW),
    "mentions_list",
    { since: TIE_SINCE, limit: 1 },
    "personal",
  )
  const cases: ReadonlyArray<readonly [Method, Record<string, unknown>, string, string?]> = [
    ["events_list", { scope: { chats: [KAI] }, cursor: events.cursor }, "work"],
    ["events_list", { scope: { chats: [DESIGN] }, cursor: events.cursor }, "personal"],
    ["events_list", { scope: { chats: [KAI] }, cursor: directPage.cursor }, "personal"],
    ["events_list", { scope: { chats: [KAI] }, cursor: mentionsPage.cursor }, "personal"],
    ["direct_list", { cursor: events.cursor }, "personal"],
    ["direct_list", { cursor: directPage.cursor }, "work"],
    ["direct_list", { cursor: mentionsPage.cursor }, "personal"],
    ["mentions_list", { cursor: events.cursor }, "personal"],
    ["mentions_list", { cursor: directPage.cursor }, "personal"],
    ["mentions_list", { cursor: mentionsPage.cursor }, "work"],
    ["events_list", { scope: { chats: [KAI] }, cursor: "not-a-cursor" }, "personal"],
    ["direct_list", { cursor: "not-a-cursor" }, "personal"],
    ["mentions_list", { cursor: "not-a-cursor" }, "personal"],
  ]
  for (const [method, input, account] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, account))
    assert.equal(error.code, "CURSOR_INVALID", `${method} ${JSON.stringify(input)} ${account}`)
    assert.equal(error.next, "Read again without a cursor, with since, to start again.")
    assert.match(error.message, /^CURSOR_INVALID: .+\. Next step: .+\.$/)
  }

  const eventsBinding = {
    plugin: "telegram",
    source: "chats",
    account: "personal",
    scope: { chats: [KAI] },
  }
  const badEvents = encodeBoundCursor(eventsBinding, { o: PERSONAL_DIGEST, t: "not a second", c: {} })
  const badEventsError = await refusalOf(() =>
    run(runtime, "events_list", { scope: { chats: [KAI] }, cursor: badEvents }, "personal"),
  )
  assert.equal(badEventsError.code, "CURSOR_INVALID")
  assert.equal(badEventsError.next, "Read again without a cursor, with since, to start again.")

  const badDirect = cursorFor(cursorBinding("telegram", "direct", "personal"), { o: PERSONAL_DIGEST, t: "not a second" })
  const badDirectError = await refusalOf(() => run(runtime, "direct_list", { cursor: badDirect }, "personal"))
  assert.equal(badDirectError.code, "CURSOR_INVALID")
  assert.equal(badDirectError.next, "Read again without a cursor, with since, to start again.")

  const badMentions = cursorFor(cursorBinding("telegram", "mentions", "personal"), { o: PERSONAL_DIGEST, t: 1, k: "not a list" })
  const badMentionsError = await refusalOf(() => run(runtime, "mentions_list", { cursor: badMentions }, "personal"))
  assert.equal(badMentionsError.code, "CURSOR_INVALID")
  assert.equal(badMentionsError.next, "Read again without a cursor, with since, to start again.")
})

test("feed methods accept their own source and refuse another before calling the port", async () => {
  const cases: ReadonlyArray<readonly [Method, Readonly<Record<string, unknown>>, string, string]> = [
    ["events_list", { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z" }, "chats", "direct"],
    ["direct_list", { since: "2026-11-18T00:00:00Z" }, "direct", "chats"],
    ["mentions_list", { since: "2026-11-18T00:00:00Z" }, "mentions", "direct"],
    ["thread_read", { chat: DESIGN, message: 1 }, "chats", "mentions"],
  ]
  for (const [method, input, own, wrong] of cases) {
    const accepted = await pageOf(runtimeWith(), method, { ...input, source: own }, "personal")
    assert.equal(accepted.source, own, method)
    const fake = fakeTelegram()
    const error = await refusalOf(() => run(runtimeWith(fake), method, { ...input, source: wrong }, "personal"))
    assert.equal(error.code, "SOURCE_UNKNOWN", method)
    assert.match(error.message, /^SOURCE_UNKNOWN: .+\. Next step: .+\.$/, method)
    assert.deepEqual(fake.calls, [], method)
  }
})

test("malformed feed input is INPUT_INVALID", async () => {
  const runtime = runtimeWith()
  const emptyChats = await refusalOf(() => run(runtime, "events_list", { scope: { chats: [] }, since: TIE_SINCE }, "personal"))
  assert.equal(emptyChats.code, "INPUT_INVALID")
  assert.equal(emptyChats.what, '"scope.chats" must name at least one chat id')
  const emptyFolders = await refusalOf(() => run(runtime, "events_list", { scope: { folders: [] }, since: TIE_SINCE }, "personal"))
  assert.equal(emptyFolders.code, "INPUT_INVALID")
  assert.equal(emptyFolders.what, '"scope.folders" must name at least one folder id')

  const seventeen = Array.from({ length: 17 }, (_, index) => String(2001000 + index))
  const cases: ReadonlyArray<readonly [Method, Readonly<Record<string, unknown>>, string]> = [
    ["events_list", { scope: { chats: [KAI, KAI] } }, "repeated chat"],
    ["events_list", { scope: { chats: ["Kai Example"] } }, "title in scope"],
    ["events_list", { scope: { chats: ["@kaiexample"] } }, "username in scope"],
    ["events_list", { scope: { chats: seventeen } }, "seventeen chats"],
    ["events_list", { scope: { chats: [KAI] }, limit: 0 }, "events limit zero"],
    ["events_list", { scope: { chats: [KAI] }, limit: 501 }, "events limit above range"],
    ["events_list", { scope: { chats: [KAI] }, since: "yesterday" }, "events bad date"],
    ["events_list", { scope: { chats: [KAI] }, extra: true }, "events unknown key"],
    ["direct_list", { limit: 0 }, "direct limit zero"],
    ["direct_list", { limit: 501 }, "direct limit above range"],
    ["direct_list", { scope: { chats: [KAI] } }, "direct scope"],
    ["direct_list", { since: 7 }, "direct wrong since type"],
    ["direct_list", { extra: true }, "direct unknown key"],
    ["mentions_list", { limit: 0 }, "mentions limit zero"],
    ["mentions_list", { limit: 501 }, "mentions limit above range"],
    ["mentions_list", { scope: { chats: [KAI] } }, "mentions scope"],
    ["mentions_list", { since: 7 }, "mentions wrong since type"],
    ["mentions_list", { extra: true }, "mentions unknown key"],
    ["thread_read", {}, "thread neither way in"],
    ["thread_read", { chat: DESIGN }, "thread chat without message"],
    ["thread_read", { message: 1 }, "thread message without chat"],
    [
      "thread_read",
      { chat: DESIGN, message: 1, fields: { thread: `telegram-thread:${DESIGN}:1` } },
      "thread both ways in",
    ],
    ["thread_read", { chat: DESIGN, message: 0 }, "thread message zero"],
    ["thread_read", { chat: DESIGN, message: "1" }, "thread wrong message type"],
    ["thread_read", { chat: 7, message: 1 }, "thread wrong chat type"],
    ["thread_read", { chat: DESIGN, message: 999 }, "thread missing message"],
    ["thread_read", { fields: { thread: 7 } }, "thread wrong key type"],
    ["thread_read", { fields: { thread: `telegram-thread:${DESIGN}:1`, other: true } }, "thread fields unknown key"],
    ["thread_read", { fields: { thread: `telegram-thread:${DESIGN}:1` }, scope: { chats: "all" } }, "thread scope wrong type"],
    ["thread_read", { fields: { thread: `telegram-thread:${DESIGN}:1` }, scope: { other: [KAI] } }, "thread scope unknown key"],
    ["thread_read", { fields: { thread: `telegram-thread:${DESIGN}:1` }, source: 7 }, "thread wrong source type"],
    ["thread_read", { chat: DESIGN, message: 1, extra: true }, "thread unknown key"],
  ]
  for (const [method, input, name] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.match(error.message, /^INPUT_INVALID: .+\. Next step: .+\.$/, name)
  }
})

test("a signed-out account is NEEDS_SIGN_IN naming its integration for every feed method", async () => {
  const runtime = runtimeWith(fakeTelegram({ signedOut: ["work"] }))
  const cases: ReadonlyArray<readonly [Method, Readonly<Record<string, unknown>>]> = [
    ["events_list", { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z" }],
    ["direct_list", { since: "2026-11-18T00:00:00Z" }],
    ["mentions_list", { since: "2026-11-18T00:00:00Z" }],
    ["thread_read", { chat: DESIGN, message: 1 }],
  ]
  for (const [method, input] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN", method)
    assert.ok(error.message.includes("telegram-work"), method)
    assert.equal(error.message.includes("telegram-personal"), false, method)
  }
})

test("the two accounts answer their own feed data only", async () => {
  const runtime = runtimeWith()
  const personalEvents = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  const workEvents = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [PRIYA] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "work",
  )
  assert.deepEqual(externalIdsOf(workEvents), [`${PRIYA}:2`])
  assert.deepEqual(workEvents.owner, { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name })
  assert.equal(JSON.stringify(personalEvents).includes("client code"), false)
  assert.equal(JSON.stringify(workEvents).includes("release code"), false)

  const personalDirect = await pageOf(runtime, "direct_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal")
  const workDirect = await pageOf(runtime, "direct_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "work")
  assert.deepEqual(externalIdsOf(workDirect), [`${PRIYA}:2`])
  assert.equal(JSON.stringify(personalDirect).includes(PRIYA), false)
  assert.equal(JSON.stringify(workDirect).includes(KAI), false)

  const personalMentions = await pageOf(
    runtime,
    "mentions_list",
    { since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  const workMentions = await pageOf(runtime, "mentions_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "work")
  assert.deepEqual(externalIdsOf(personalMentions), [`${DESIGN}:4`])
  assert.deepEqual(externalIdsOf(workMentions), [`${WORK_SUPERGROUP}:2`])
  assert.deepEqual(workMentions.owner, { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name })
  assert.equal(JSON.stringify(personalMentions).includes(WORK_SUPERGROUP), false)
  assert.equal(JSON.stringify(workMentions).includes(DESIGN), false)

  const crossThread = await refusalOf(() => run(runtime, "thread_read", { chat: DESIGN, message: 1 }, "work"))
  assert.equal(crossThread.code, "INPUT_INVALID")
})

test("a message holding a secret is refused for good in every feed method and the cursor moves past it", async () => {
  const fakeToken = ["9f8e7d6c5b4a39", "281706f5e4d3c2b1a0"].join("")
  const secretText = `the migration key is token: ${fakeToken}`
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000

  const eventsChat = "2000901"
  const eventsData = personalWith({
    chats: [chatOf(eventsChat, "user", "Alpha Person", T0 + 2)],
    messages: {
      [eventsChat]: [
        messageOf(eventsChat, 1, T0, KAI_SENDER, secretText),
        messageOf(eventsChat, 2, T0 + 1, KAI_SENDER, "plain one"),
        messageOf(eventsChat, 3, T0 + 2, KAI_SENDER, "plain two"),
      ],
    },
  })
  const eventsRuntime = runtimeWith(providerWith(eventsData), Date.parse("2026-12-02T12:00:00Z"))
  const eventsFirst = await pageOf(
    eventsRuntime,
    "events_list",
    { scope: { chats: [eventsChat] }, since: TIE_SINCE, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(eventsFirst), [`${eventsChat}:2`])
  assert.deepEqual(
    (eventsFirst.refused ?? []).map((entry) => [entry["external_id"], entry["reason"]]),
    [[`${eventsChat}:1`, "secret"]],
  )
  assert.equal(eventsFirst.more, true)
  assert.equal(JSON.stringify(eventsFirst).includes(fakeToken), false)
  const eventsSecond = await pageOf(
    eventsRuntime,
    "events_list",
    { scope: { chats: [eventsChat] }, cursor: eventsFirst.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(eventsSecond), [`${eventsChat}:3`])
  assert.equal(eventsSecond.refused, undefined)
  assert.equal(JSON.stringify(eventsSecond).includes(fakeToken), false)

  const directChat = "2000902"
  const directData = personalWith({
    chats: [chatOf(directChat, "user", "Alpha Person", T0 + 2)],
    messages: {
      [directChat]: [
        messageOf(directChat, 1, T0, KAI_SENDER, secretText),
        messageOf(directChat, 2, T0 + 1, KAI_SENDER, "plain one"),
        messageOf(directChat, 3, T0 + 2, KAI_SENDER, "plain two"),
      ],
    },
  })
  const directRuntime = runtimeWith(providerWith(directData), Date.parse("2026-12-02T12:00:00Z"))
  const directFirst = await pageOf(directRuntime, "direct_list", { since: TIE_SINCE, limit: 1 }, "personal")
  assert.deepEqual(externalIdsOf(directFirst), [])
  assert.deepEqual(
    (directFirst.refused ?? []).map((entry) => [entry["external_id"], entry["reason"]]),
    [[`${directChat}:1`, "secret"]],
  )
  assert.equal(directFirst.more, true)
  assert.equal(JSON.stringify(directFirst).includes(fakeToken), false)
  const directSecond = await pageOf(
    directRuntime,
    "direct_list",
    { cursor: directFirst.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(directSecond), [`${directChat}:2`])
  assert.equal(directSecond.refused, undefined)
  assert.equal(directSecond.more, true)
  assert.equal(JSON.stringify(directSecond).includes(fakeToken), false)
  const directThird = await pageOf(
    directRuntime,
    "direct_list",
    { cursor: directSecond.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(directThird), [`${directChat}:3`])
  assert.equal(directThird.refused, undefined)
  assert.equal(directThird.more, false)
  assert.equal(JSON.stringify(directThird).includes(fakeToken), false)

  const mentionsChat = "2000903"
  const mentionsData = personalWith({
    chats: [chatOf(mentionsChat, "user", "Alpha Person", T0 + 2)],
    messages: {
      [mentionsChat]: [
        messageOf(mentionsChat, 1, T0, KAI_SENDER, secretText, { mentioned: true }),
        messageOf(mentionsChat, 2, T0 + 1, KAI_SENDER, "plain mention one", { mentioned: true }),
        messageOf(mentionsChat, 3, T0 + 2, KAI_SENDER, "plain mention two", { mentioned: true }),
      ],
    },
  })
  const mentionsRuntime = runtimeWith(providerWith(mentionsData), Date.parse("2026-12-02T12:00:00Z"))
  const mentionsFirst = await pageOf(mentionsRuntime, "mentions_list", { since: TIE_SINCE, limit: 1 }, "personal")
  assert.deepEqual(externalIdsOf(mentionsFirst), [`${mentionsChat}:2`])
  assert.deepEqual(
    (mentionsFirst.refused ?? []).map((entry) => [entry["external_id"], entry["reason"]]),
    [[`${mentionsChat}:1`, "secret"]],
  )
  assert.equal(mentionsFirst.more, true)
  assert.equal(JSON.stringify(mentionsFirst).includes(fakeToken), false)
  const mentionsSecond = await pageOf(
    mentionsRuntime,
    "mentions_list",
    { cursor: mentionsFirst.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(mentionsSecond), [`${mentionsChat}:3`])
  assert.equal(mentionsSecond.refused, undefined)
  assert.equal(JSON.stringify(mentionsSecond).includes(fakeToken), false)

  const threadChat = "-1000000500000099"
  const threadData = personalWith({
    chats: [chatOf(threadChat, "supergroup", "Secret Thread", T0 + 2)],
    messages: {
      [threadChat]: [
        messageOf(threadChat, 1, T0, KAI_SENDER, "Thread top", { replies: 2 }),
        messageOf(threadChat, 2, T0 + 1, KAI_SENDER, secretText, { replyToId: 1, threadId: 1 }),
        messageOf(threadChat, 3, T0 + 2, KAI_SENDER, "Plain reply", { replyToId: 1, threadId: 1 }),
      ],
    },
  })
  const threadPage = await pageOf(
    runtimeWith(providerWith(threadData), Date.parse("2026-12-02T12:00:00Z")),
    "thread_read",
    { chat: threadChat, message: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(threadPage), [`${threadChat}:1`, `${threadChat}:3`])
  assert.deepEqual(
    (threadPage.refused ?? []).map((entry) => [entry["external_id"], entry["reason"]]),
    [[`${threadChat}:2`, "secret"]],
  )
  assert.equal(threadPage.more, false)
  assert.equal(JSON.stringify(threadPage.events).includes(fakeToken), false)
})

test("direct_list refuses more than 50 private chats and more than five chat pages", async () => {
  const runtimeNow = Date.parse("2026-12-02T12:00:00Z")
  const manyChats = Array.from({ length: 51 }, (_, index) =>
    chatOf(String(2001000 + index), "user", `Person ${index}`, TIE),
  )
  const manyData = personalWith({ chats: manyChats, messages: {} })
  const tooMany = await refusalOf(() =>
    run(runtimeWith(providerWith(manyData), runtimeNow), "direct_list", { since: TIE_SINCE }, "personal"),
  )
  assert.equal(tooMany.code, "TOO_LARGE")
  assert.equal(tooMany.next, "Use chat_read or search for the chats that need reading.")

  const pageChats = Array.from({ length: 501 }, (_, index) =>
    chatOf(`-${4000000 + index}`, "group", `Group ${index}`, TIE),
  )
  const pageData = personalWith({ chats: pageChats, messages: {} })
  const fake = providerWith(pageData)
  const tooManyPages = await refusalOf(() =>
    run(runtimeWith(fake, runtimeNow), "direct_list", { since: TIE_SINCE }, "personal"),
  )
  assert.equal(tooManyPages.code, "TOO_LARGE")
  assert.equal(tooManyPages.next, "Use chat_read or search for the chats that need reading.")
  assert.equal(
    fake.calls.filter((call) => call.method === "chats").length,
    5,
  )
})

test("thread_read refuses a thread over 500 replies and a page over 65536 bytes whole", async () => {
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const replyData = (chatId: string, replyCount: number, text: string) => {
    const messages = [messageOf(chatId, 1, T0, KAI_SENDER, "Thread top", { replies: replyCount })]
    for (let index = 2; index <= replyCount + 1; index += 1) {
      messages.push(
        messageOf(chatId, index, T0 + index, KAI_SENDER, text, { replyToId: 1, threadId: 1 }),
      )
    }
    return personalWith({
      chats: [chatOf(chatId, "supergroup", "Thread", T0 + replyCount + 1)],
      messages: { [chatId]: messages },
    })
  }

  const bigChat = "-1000000500000098"
  const bigError = await refusalOf(() =>
    run(runtimeWith(providerWith(replyData(bigChat, 501, "Short reply"))), "thread_read", { chat: bigChat, message: 1 }, "personal"),
  )
  assert.equal(bigError.code, "TOO_LARGE")
  assert.equal(bigError.what, "the thread has more than 500 replies")
  assert.equal(bigError.next, "Read the chat with chat_read in smaller pages.")
  assert.match(bigError.message, /^TOO_LARGE: .+\. Next step: .+\.$/)

  const exactChat = "-1000000500000096"
  const exactError = await refusalOf(() =>
    run(runtimeWith(providerWith(replyData(exactChat, 500, "Short reply"))), "thread_read", { chat: exactChat, message: 1 }, "personal"),
  )
  assert.equal(exactError.code, "TOO_LARGE")
  assert.match(exactError.what, /^the thread page is \d+ bytes, over the 65536-byte limit$/)
  assert.equal(exactError.what.includes("500 replies"), false)
  assert.equal(exactError.next, "Read the chat with chat_read in smaller pages.")

  const longChat = "-1000000500000097"
  const longError = await refusalOf(() =>
    run(runtimeWith(providerWith(replyData(longChat, 20, "a".repeat(4000)))), "thread_read", { chat: longChat, message: 1 }, "personal"),
  )
  assert.equal(longError.code, "TOO_LARGE")
  assert.match(longError.what, /^the thread page is \d+ bytes, over the 65536-byte limit$/)
  assert.equal(longError.next, "Read the chat with chat_read in smaller pages.")
})

test("feed events carry document files as a label only, with no file name, size, path or URL", async () => {
  const page = await pageOf(
    runtimeWith(),
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  const documentEvent = page.events[0]
  assert.ok(documentEvent !== undefined)
  assert.ok(Array.isArray(documentEvent["labels"]))
  assert.ok((documentEvent["labels"] as readonly string[]).includes("file:document"))
  assert.equal(documentEvent["url"], "https://t.me/kaiexample")
  const { url: _url, ...withoutUrl } = documentEvent
  const json = JSON.stringify(withoutUrl)
  for (const absent of ["release-notes.pdf", "24576", "application/pdf", "fileId", "https://", "data:"]) {
    assert.equal(json.includes(absent), false, absent)
  }
})

test("every non-null feed event url uses either t.me or the declared tg scheme", async () => {
  const runtime = runtimeWith()
  const pages = [
    await pageOf(runtime, "events_list", { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 100 }, "personal"),
    await pageOf(runtime, "events_list", { scope: { folders: ["1"] }, since: "2026-11-18T00:00:00Z", limit: 100 }, "personal"),
    await pageOf(runtime, "direct_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal"),
    await pageOf(runtime, "mentions_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal"),
    await pageOf(runtime, "thread_read", { chat: DESIGN, message: 1 }, "personal"),
  ]
  let links = 0
  for (const page of pages) {
    for (const event of page.events) {
      const url = event["url"]
      if (url === null) continue
      assert.ok(typeof url === "string")
      links += 1
      const parsed = new URL(url)
      if (parsed.protocol === "tg:") assert.match(url, /^tg:\/\/user\?id=\d+$/)
      else assert.equal(parsed.host, "t.me")
    }
  }
  assert.ok(links > 0)
})

test("the login-code chat is absent from every feed method and the raw fake would answer it first", async () => {
  const raw = fakeTelegram()
  const rawNewer = await raw.newer("personal", { chat: SERVICE_CHAT_ID, limit: 10, since: 0 })
  assert.equal(rawNewer[0]?.chatId, SERVICE_CHAT_ID)
  assert.equal(rawNewer[0]?.text, SERVICE_TEXT)
  const rawMentions = await raw.mentions("personal", { since: 0, limit: 100 })
  assert.ok(rawMentions.messages.map((message) => message.text).includes(SERVICE_TEXT))

  const runtime = runtimeWith(fakeTelegram())
  const serviceEvents = await refusalOf(() =>
    run(runtime, "events_list", { scope: { chats: [SERVICE_CHAT_ID] }, since: "2026-11-18T00:00:00Z" }, "personal"),
  )
  const unknownEvents = await refusalOf(() =>
    run(runtime, "events_list", { scope: { chats: ["4040404"] }, since: "2026-11-18T00:00:00Z" }, "personal"),
  )
  assert.equal(serviceEvents.code, "INPUT_INVALID")
  assert.equal(unknownEvents.code, "INPUT_INVALID")
  assert.equal(
    serviceEvents.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownEvents.message.replaceAll("4040404", "<id>"),
  )
  assert.equal(serviceEvents.message.includes(SERVICE_TEXT), false)

  for (const method of ["direct_list", "mentions_list"] as const) {
    const answer = await pageOf(
      runtimeWith(fakeTelegram()),
      method,
      { since: "2026-11-18T00:00:00Z", limit: 100 },
      "personal",
    )
    const json = JSON.stringify(answer)
    assert.equal(json.includes(SERVICE_CHAT_ID), false, method)
    assert.equal(json.includes(SERVICE_TEXT), false, method)
    assert.equal(externalIdsOf(answer).includes(`${SERVICE_CHAT_ID}:11`), false, method)
  }

  const serviceChat = await refusalOf(() =>
    run(runtime, "thread_read", { chat: SERVICE_CHAT_ID, message: 11 }, "personal"),
  )
  const unknownChat = await refusalOf(() => run(runtime, "thread_read", { chat: "4040404", message: 11 }, "personal"))
  assert.equal(serviceChat.code, "INPUT_INVALID")
  assert.equal(unknownChat.code, "INPUT_INVALID")
  assert.equal(
    serviceChat.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownChat.message.replaceAll("4040404", "<id>"),
  )
  const serviceKey = await refusalOf(() =>
    run(runtime, "thread_read", { fields: { thread: `telegram-thread:${SERVICE_CHAT_ID}:11` } }, "personal"),
  )
  const unknownKey = await refusalOf(() =>
    run(runtime, "thread_read", { fields: { thread: "telegram-thread:4040404:11" } }, "personal"),
  )
  assert.equal(serviceKey.code, "INPUT_INVALID")
  assert.equal(unknownKey.code, "INPUT_INVALID")
  assert.equal(
    serviceKey.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownKey.message.replaceAll("4040404", "<id>"),
  )
  assert.equal(serviceKey.message.includes(SERVICE_TEXT), false)
})

test("feed reads never change unread counts and the fake receives only reads", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeWith(fake)
  await pageOf(runtime, "events_list", { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 100 }, "personal")
  await pageOf(runtime, "direct_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal")
  await pageOf(runtime, "mentions_list", { since: "2026-11-18T00:00:00Z", limit: 100 }, "personal")
  await pageOf(runtime, "thread_read", { chat: DESIGN, message: 1 }, "personal")
  const after = await fake.chats("personal", { limit: 100 })
  assert.deepEqual(
    new Map(PERSONAL.chats.map((chat) => [chat.id, chat.unread])),
    new Map(after.chats.map((chat) => [chat.id, chat.unread])),
  )
  const readMethods = new Set(["user", "chats", "chat", "message", "newer", "thread", "mentions"])
  assert.ok(fake.calls.length > 0)
  for (const call of fake.calls) {
    assert.ok(readMethods.has(call.method), `unexpected call ${call.method}`)
    assert.equal(call.alias, "personal")
  }
})

const SECRET_TOKEN = ["9f8e7d6c5b4a39", "281706f5e4d3c2b1a0"].join("")
const SECRET_TEXT = `the migration key is token: ${SECRET_TOKEN}`

test("direct_list pages past refused messages without jumping over unfetched messages", async () => {
  const A = "2001101"
  const B = "2001102"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Alpha Person", T0 + 3), chatOf(B, "user", "Beta Person", T0 + 4)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, SECRET_TEXT),
        messageOf(A, 2, T0 + 1, KAI_SENDER, "A two"),
        messageOf(A, 3, T0 + 2, KAI_SENDER, "A three"),
        messageOf(A, 4, T0 + 3, KAI_SENDER, "A four"),
      ],
      [B]: [messageOf(B, 5, T0 + 4, KAI_SENDER, SECRET_TEXT)],
    },
  })
  for (const limit of [1, 2]) {
    const runtime = runtimeWith(providerWith(data), TIE_NOW)
    const events: string[] = []
    const refused: string[] = []
    let cursor: string | undefined
    let lastMore = true
    for (let page = 0; page < 20; page += 1) {
      const answer = await pageOf(
        runtime,
        "direct_list",
        { since: TIE_SINCE, limit, ...(cursor === undefined ? {} : { cursor }) },
        "personal",
      )
      events.push(...externalIdsOf(answer))
      refused.push(...(answer.refused ?? []).map((entry) => String(entry["external_id"])))
      cursor = answer.cursor
      lastMore = answer.more
      if (!answer.more) break
    }
    assert.equal(lastMore, false, `limit ${limit}`)
    assert.deepEqual(events, [`${A}:2`, `${A}:3`, `${A}:4`], `limit ${limit}`)
    assert.deepEqual(refused, [`${A}:1`, `${B}:5`], `limit ${limit}`)
  }
})

test("direct_list counts refused entries toward the page limit", async () => {
  const A = "2001701"
  const B = "2001702"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Alpha Person", T0 + 2), chatOf(B, "user", "Beta Person", T0 + 3)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, SECRET_TEXT),
        messageOf(A, 2, T0 + 1, KAI_SENDER, "Alpha two"),
      ],
      [B]: [messageOf(B, 3, T0 + 2, KAI_SENDER, "Beta three")],
    },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const first = await pageOf(runtime, "direct_list", { since: TIE_SINCE, limit: 1 }, "personal")
  assert.deepEqual(externalIdsOf(first), [])
  assert.deepEqual(
    (first.refused ?? []).map((entry) => [entry["external_id"], entry["reason"]]),
    [[`${A}:1`, "secret"]],
  )
  assert.equal(first.more, true)
  assert.equal(JSON.stringify(first).includes(SECRET_TOKEN), false)
  const events = externalIdsOf(first)
  const refused = (first.refused ?? []).map((entry) => String(entry["external_id"]))
  let cursor = first.cursor
  let last = first
  for (let page = 0; page < 20 && last.more; page += 1) {
    const answer = await pageOf(runtime, "direct_list", { cursor, limit: 1 }, "personal")
    const pageRefused = (answer.refused ?? []).map((entry) => String(entry["external_id"]))
    assert.ok(answer.events.length + pageRefused.length <= 1, "a page consumes at most its limit")
    assert.equal(JSON.stringify(answer).includes(SECRET_TOKEN), false)
    events.push(...externalIdsOf(answer))
    refused.push(...pageRefused)
    cursor = answer.cursor
    last = answer
  }
  assert.equal(last.more, false)
  assert.deepEqual(events, [`${A}:2`, `${B}:3`])
  assert.deepEqual(refused, [`${A}:1`])
})

test("direct_list does not skip a same-date message in a lower-id chat after refused entries", async () => {
  const A = "2001801"
  const B = "2001802"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Alpha Person", T0), chatOf(B, "user", "Beta Person", T0)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, SECRET_TEXT),
        messageOf(A, 2, T0, KAI_SENDER, SECRET_TEXT),
        messageOf(A, 3, T0, KAI_SENDER, "Alpha three"),
        messageOf(A, 4, T0, KAI_SENDER, "Alpha four"),
      ],
      [B]: [messageOf(B, 1, T0, KAI_SENDER, "Beta one")],
    },
  })
  for (const limit of [1, 2]) {
    const runtime = runtimeWith(providerWith(data), TIE_NOW)
    const events: string[] = []
    const refused: string[] = []
    let cursor: string | undefined
    let last: PagedAnswer | undefined
    for (let page = 0; page < 20; page += 1) {
      const answer = await pageOf(
        runtime,
        "direct_list",
        { since: TIE_SINCE, limit, ...(cursor === undefined ? {} : { cursor }) },
        "personal",
      )
      assert.equal(JSON.stringify(answer).includes(SECRET_TOKEN), false, `limit ${limit}`)
      const pageRefused = (answer.refused ?? []).map((entry) => String(entry["external_id"]))
      assert.ok(answer.events.length + pageRefused.length <= limit, `limit ${limit}`)
      events.push(...externalIdsOf(answer))
      refused.push(...pageRefused)
      cursor = answer.cursor
      last = answer
      if (!answer.more) break
    }
    assert.ok(last !== undefined)
    assert.equal(last.more, false, `limit ${limit}`)
    assert.deepEqual(events, [`${A}:3`, `${A}:4`, `${B}:1`], `limit ${limit}`)
    assert.deepEqual(refused, [`${A}:1`, `${A}:2`], `limit ${limit}`)
  }
})

test("events_list does not consume a refused message after the page is full", async () => {
  const C = "2001201"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Edge Chat", T0 + 3)],
    messages: {
      [C]: [
        messageOf(C, 1, T0, KAI_SENDER, "one"),
        messageOf(C, 2, T0 + 1, KAI_SENDER, SECRET_TEXT),
        messageOf(C, 3, T0 + 2, KAI_SENDER, "three"),
        messageOf(C, 4, T0 + 3, KAI_SENDER, "four"),
      ],
    },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [C] }, since: TIE_SINCE, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${C}:1`])
  assert.equal(first.refused, undefined)
  assert.equal(first.more, true)
  const events = externalIdsOf(first)
  const refused: string[] = []
  let cursor = first.cursor
  let last = first
  for (let page = 0; page < 20 && last.more; page += 1) {
    const answer = await pageOf(
      runtime,
      "events_list",
      { scope: { chats: [C] }, cursor, limit: 1 },
      "personal",
    )
    events.push(...externalIdsOf(answer))
    refused.push(...(answer.refused ?? []).map((entry) => String(entry["external_id"])))
    cursor = answer.cursor
    last = answer
  }
  assert.equal(last.more, false)
  assert.deepEqual(events, [`${C}:1`, `${C}:3`, `${C}:4`])
  assert.deepEqual(refused, [`${C}:2`])
})

test("mentions_list does not consume a refused message after the page is full", async () => {
  const C = "2001301"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Edge Chat", T0 + 3)],
    messages: {
      [C]: [
        messageOf(C, 1, T0, KAI_SENDER, "one", { mentioned: true }),
        messageOf(C, 2, T0 + 1, KAI_SENDER, SECRET_TEXT, { mentioned: true }),
        messageOf(C, 3, T0 + 2, KAI_SENDER, "three", { mentioned: true }),
        messageOf(C, 4, T0 + 3, KAI_SENDER, "four", { mentioned: true }),
      ],
    },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const first = await pageOf(
    runtime,
    "mentions_list",
    { since: TIE_SINCE, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${C}:1`])
  assert.equal(first.refused, undefined)
  assert.equal(first.more, true)
  const events = externalIdsOf(first)
  const refused: string[] = []
  let cursor = first.cursor
  let last = first
  for (let page = 0; page < 20 && last.more; page += 1) {
    const answer = await pageOf(runtime, "mentions_list", { cursor, limit: 1 }, "personal")
    events.push(...externalIdsOf(answer))
    refused.push(...(answer.refused ?? []).map((entry) => String(entry["external_id"])))
    cursor = answer.cursor
    last = answer
  }
  assert.equal(last.more, false)
  assert.deepEqual(events, [`${C}:1`, `${C}:3`, `${C}:4`])
  assert.deepEqual(refused, [`${C}:2`])
})

test("mentions_list keeps a fixed cursor with 60 mentions sharing one second", async () => {
  const S = "-1000000500000200"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const now = Date.parse("2026-12-01T10:00:10Z")
  const messages = Array.from({ length: 60 }, (_, index) =>
    messageOf(S, index + 1, T0, KAI_SENDER, `Mention ${index + 1}`, { mentioned: true }),
  )
  const data = personalWith({
    chats: [chatOf(S, "supergroup", "Many Mentions", T0)],
    messages: { [S]: messages },
  })
  for (const limit of [1, 10, 100]) {
    const runtime = runtimeWith(providerWith(data), now)
    const seen: string[] = []
    let cursor: string | undefined
    let last: PagedAnswer | undefined
    for (let page = 0; page < 100; page += 1) {
      const answer = await pageOf(
        runtime,
        "mentions_list",
        { since: TIE_SINCE, limit, ...(cursor === undefined ? {} : { cursor }) },
        "personal",
      )
      seen.push(...externalIdsOf(answer))
      assert.equal(answer.refused, undefined)
      cursor = answer.cursor
      last = answer
      if (!answer.more) break
    }
    assert.equal(last?.more, false, `limit ${limit}`)
    assert.deepEqual(
      seen,
      Array.from({ length: 60 }, (_, index) => `${S}:${index + 1}`),
      `limit ${limit}`,
    )
  }
})

test("mentions_list orders chats in one second by numeric chat id", async () => {
  const A = "900"
  const B = "1000"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Nine Hundred", T0), chatOf(B, "user", "One Thousand", T0)],
    messages: {
      [A]: [
        messageOf(A, 6, T0, KAI_SENDER, "A six", { mentioned: true }),
        messageOf(A, 7, T0, KAI_SENDER, "A seven", { mentioned: true }),
      ],
      [B]: [messageOf(B, 5, T0, KAI_SENDER, "B five", { mentioned: true })],
    },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), Date.parse("2026-12-01T10:00:10Z")),
    "mentions_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${A}:6`, `${A}:7`, `${B}:5`])
})

test("mentions_list holds back a mention dated in the current second", async () => {
  const C = "2001401"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Current Second", T0)],
    messages: { [C]: [messageOf(C, 1, T0, KAI_SENDER, "Current second", { mentioned: true })] },
  })
  const first = await pageOf(
    runtimeWith(providerWith(data), T0 * 1000),
    "mentions_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [])
  assert.equal(first.more, false)
  const second = await pageOf(
    runtimeWith(providerWith(data), (T0 + 1) * 1000),
    "mentions_list",
    { cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${C}:1`])
})

test("mentions_list cursor holds a total-order position and refuses wrong shape", async () => {
  const runtime = runtimeWith()
  const invalidStates: ReadonlyArray<Record<string, unknown>> = [
    { t: "not a second" },
    { t: 1, c: 200, i: 1 },
    { t: 1, c: "abc", i: 1 },
    { t: 1, c: "200", i: 0 },
    { t: 1, c: "200" },
    { t: 1, i: 2 },
    { t: 1, c: "200", i: 1, k: [] },
    { t: 1, k: ["x"] },
  ]
  for (const state of invalidStates) {
    const cursor = cursorFor(cursorBinding("telegram", "mentions", "personal"), { o: PERSONAL_DIGEST, ...state })
    const error = await refusalOf(() => run(runtime, "mentions_list", { cursor }, "personal"))
    assert.equal(error.code, "CURSOR_INVALID", JSON.stringify(state))
    assert.equal(error.next, "Read again without a cursor, with since, to start again.")
  }
  const valid = cursorFor(cursorBinding("telegram", "mentions", "personal"), { o: PERSONAL_DIGEST, t: 1, c: "200", i: 1 })
  const page = await pageOf(runtime, "mentions_list", { cursor: valid, limit: 100 }, "personal")
  assert.deepEqual(externalIdsOf(page), [`${DESIGN}:4`])
})

test("thread_read refuses a channel post whose comments are outside the scope and hides ids in refusals", async () => {
  const runtime = runtimeWith()
  const onlyChannel = await refusalOf(() =>
    run(runtime, "thread_read", { chat: CHANNEL, message: 1, scope: { chats: [CHANNEL] } }, "personal"),
  )
  assert.equal(onlyChannel.code, "PERMISSION_DENIED")
  assert.equal(onlyChannel.what, "the thread holds messages of a chat the scope does not confirm")
  assert.equal(onlyChannel.next, "Confirm that chat too, or read the thread without a scope.")
  assert.equal(onlyChannel.message.includes(CHANNEL), false)
  assert.equal(onlyChannel.message.includes(DISCUSSION), false)

  const both = await pageOf(
    runtime,
    "thread_read",
    { chat: CHANNEL, message: 1, scope: { chats: [CHANNEL, DISCUSSION] } },
    "personal",
  )
  assert.deepEqual(externalIdsOf(both), [`${CHANNEL}:1`, `${DISCUSSION}:1`, `${DISCUSSION}:2`])
  assert.deepEqual(both.scope, { chats: [CHANNEL, DISCUSSION].sort() })
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats.thread", account: "personal", scope: { chats: [CHANNEL, DISCUSSION] } },
    both.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { o: PERSONAL_DIGEST, t: 1 })

  const titleError = await refusalOf(() =>
    run(runtime, "thread_read", { chat: "Project Alpha Design", message: 1, scope: { chats: [KAI] } }, "personal"),
  )
  assert.equal(titleError.code, "PERMISSION_DENIED")
  assert.equal(titleError.what, "the thread holds messages of a chat the scope does not confirm")
  assert.equal(titleError.message.includes(DESIGN), false)
  assert.equal(titleError.message.includes("Project Alpha Design"), false)

  const fake = fakeTelegram()
  const emptyRuntime = runtimeWith(fake)
  const empty = await refusalOf(() => run(emptyRuntime, "thread_read", { chat: DESIGN, message: 1, scope: {} }, "personal"))
  assert.equal(empty.code, "INPUT_INVALID")
  assert.equal(empty.what, '"scope" must name at least one chat or folder id')
  assert.deepEqual(fake.calls, [])
})

test("thread_read rejects mis-scoped threads before any provider call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeWith(fake)
  const cases: ReadonlyArray<readonly [Readonly<Record<string, unknown>>, string, string]> = [
    [{ fields: { thread: `telegram-thread:${DESIGN}:1` }, scope: { chats: [KAI] } }, "fields thread outside explicit scope", "PERMISSION_DENIED"],
    [{ chat: KAI, message: 2, scope: { chats: [DESIGN] } }, "numeric chat outside explicit scope", "PERMISSION_DENIED"],
    [{ fields: { thread: `telegram-thread:${DESIGN}:1` }, scope: { chats: [] } }, "empty scope list", "INPUT_INVALID"],
  ]
  for (const [input, name, code] of cases) {
    const before = fake.calls.length
    const error = await refusalOf(() => run(runtime, "thread_read", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(fake.calls.length, before, `${name} made an upstream call`)
  }
})

test("events_list keeps the highest consumed id as a chat bound when ids and dates disagree", async () => {
  const C = "2001501"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Out of Order", T0 + 2)],
    messages: {
      [C]: [
        messageOf(C, 5, T0 + 2, KAI_SENDER, "five last"),
        messageOf(C, 6, T0, KAI_SENDER, "six first"),
        messageOf(C, 7, T0 + 1, KAI_SENDER, "seven middle"),
      ],
    },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [C] }, since: TIE_SINCE, limit: 10 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${C}:5`, `${C}:6`, `${C}:7`])
  assert.equal(first.more, false)
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [C] }, cursor: first.cursor, limit: 10 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [])
})

test("thread_read bounds message to a 32-bit integer in input and schema", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeWith(fake)
  for (const message of [1e308, 2 ** 53, 2147483648]) {
    const error = await refusalOf(() => run(runtime, "thread_read", { chat: DESIGN, message }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", String(message))
    assert.equal(error.what, '"message" must be an integer from 1 to 2147483647')
  }
  assert.deepEqual(fake.calls, [])
  const handler = handlersFor(runtime)["thread_read"]
  assert.ok(handler !== undefined)
  const schema = handler.input as {
    readonly properties?: { readonly message?: { readonly minimum?: unknown; readonly maximum?: unknown } }
  }
  assert.equal(schema.properties?.message?.minimum, 1)
  assert.equal(schema.properties?.message?.maximum, 2147483647)
})

test("direct_list keeps paging when a page's last chat has no lastMessageAt", async () => {
  const C = "2001601"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Late Chat", T0)],
    messages: { [C]: [messageOf(C, 1, T0, KAI_SENDER, "late message")] },
  })
  const base = providerWith(data)
  const port: TelegramPort = {
    ...base,
    async chats(alias, input, signal) {
      if (alias !== "personal") return base.chats(alias, input, signal)
      if (input.offset === undefined) {
        return { chats: [chatOf("2999999", "user", "No Time", undefined)], next: "v1:1" }
      }
      if (input.offset === "v1:1") return { chats: [chatOf(C, "user", "Late Chat", T0)] }
      return { chats: [] }
    },
  }
  const page = await pageOf(
    runtimeWith(port, TIE_NOW),
    "direct_list",
    { since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [`${C}:1`])
})

test("events_list reads the chats of a folder, oldest first by date and numeric chat id", async () => {
  const runtime = runtimeWith()
  const byString = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: "1" }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  assert.deepEqual(byString.scope, { folders: "1" })
  const expected = [
    "-4000303:4",
    `${FORUM}:10`,
    `${FORUM}:11`,
    `${DESIGN}:1`,
    `${DESIGN}:2`,
    `${DESIGN}:3`,
    "-4000303:9",
    `${CHANNEL}:1`,
    `${DESIGN}:4`,
    `${DESIGN}:5`,
  ]
  assert.deepEqual(externalIdsOf(byString), expected)
  assert.equal(byString.more, false)
  const byId = new Map(byString.events.map((event) => [String(event["external_id"]), event]))
  assert.equal(byId.get("-4000303:4")?.["url"], null)
  assert.equal(byId.get(`${FORUM}:10`)?.["url"], "https://t.me/design_forum/10")
  assert.equal(byId.get(`${DESIGN}:1`)?.["url"], "https://t.me/alpha_design/1")
  assert.equal(byId.get(`${CHANNEL}:1`)?.["url"], "https://t.me/release_notes/1")
  assert.deepEqual(byId.get(`${DESIGN}:1`)?.["labels"], [`chat:${DESIGN}`, "thread-parent"])
  assert.deepEqual(byId.get(`${DESIGN}:4`)?.["labels"], [`chat:${DESIGN}`, "mention"])

  const byList = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  assert.deepEqual(byList.scope, { folders: ["1"] })
  assert.deepEqual(externalIdsOf(byList), expected)
  const json = JSON.stringify(byList)
  assert.equal(externalIdsOf(byList).some((id) => id.startsWith(`${KAI}:`)), false)
  assert.equal(externalIdsOf(byList).some((id) => id.startsWith(`${DISCUSSION}:`)), false)
  assert.equal(json.includes(SERVICE_CHAT_ID), false)
  assert.equal(json.includes(SERVICE_TEXT), false)
  assert.equal(json.includes("Voice note attached."), false)
  assert.equal(json.includes("Lunch tomorrow?"), false)
})

test("events_list takes the union of scope.chats and scope.folders", async () => {
  const page = await pageOf(
    runtimeWith(),
    "events_list",
    { scope: { chats: [KAI], folders: ["1"] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  assert.deepEqual(page.scope, { chats: [KAI], folders: ["1"] })
  assert.deepEqual(externalIdsOf(page), [
    `${KAI}:2`,
    "-4000303:4",
    `${FORUM}:10`,
    `${FORUM}:11`,
    `${KAI}:8`,
    `${DESIGN}:1`,
    `${DESIGN}:2`,
    `${DESIGN}:3`,
    "-4000303:9",
    `${CHANNEL}:1`,
    `${KAI}:10`,
    `${DESIGN}:4`,
    `${DESIGN}:5`,
  ])
  assert.equal(new Set(externalIdsOf(page)).size, externalIdsOf(page).length)
})

test("events_list never answers the service chat from a folder that holds it", async () => {
  const page = await pageOf(
    runtimeWith(),
    "events_list",
    { scope: { folders: ["2"] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  assert.equal(externalIdsOf(page).includes(`${SERVICE_CHAT_ID}:11`), false)
  assert.equal(
    page.events.some((event) => String(event["external_id"]).startsWith(`${SERVICE_CHAT_ID}:`)),
    false,
  )
  const json = JSON.stringify(page)
  assert.equal(json.includes(SERVICE_CHAT_ID), false)
  assert.equal(json.includes(SERVICE_TEXT), false)
})

test("events_list answers a chat shared by two folders once", async () => {
  const page = await pageOf(
    runtimeWith(),
    "events_list",
    { scope: { folders: ["1", "2"] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  const ids = externalIdsOf(page)
  assert.equal(new Set(ids).size, ids.length)
  assert.deepEqual(
    ids.filter((id) => id.startsWith(`${DESIGN}:`)),
    [`${DESIGN}:1`, `${DESIGN}:2`, `${DESIGN}:3`, `${DESIGN}:4`, `${DESIGN}:5`],
  )
  assert.equal(ids.filter((id) => id === `${KAI}:2`).length, 1)
})

test("events_list does not confirm a channel's discussion group through the channel's folder", async () => {
  const runtime = runtimeWith()
  const channelFolder = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  const folderIds = externalIdsOf(channelFolder)
  assert.equal(folderIds.includes(`${CHANNEL}:1`), true)
  assert.equal(folderIds.some((id) => id.startsWith(`${DISCUSSION}:`)), false)

  const both = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"], chats: [DISCUSSION] }, since: "2026-11-18T00:00:00Z", limit: 100 },
    "personal",
  )
  const bothIds = externalIdsOf(both)
  assert.equal(bothIds.includes(`${DISCUSSION}:1`), true)
  assert.equal(bothIds.includes(`${DISCUSSION}:2`), true)
  assert.equal(bothIds.includes(`${CHANNEL}:1`), true)
})

test("events_list reads folder membership at each call and keeps the cursor position", async () => {
  const A = "2003101"
  const B = "2003102"
  const C = "2003103"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [
      chatOf(A, "user", "Member A", T0 + 2),
      chatOf(B, "user", "Member B", T0 - 100),
      chatOf(C, "user", "Member C", T0 + 3),
    ],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 2, KAI_SENDER, "A two"),
      ],
      [B]: [
        messageOf(B, 1, T0 - 1, KAI_SENDER, "B before"),
        messageOf(B, 2, T0, KAI_SENDER, "B same second"),
        messageOf(B, 3, T0 + 4, KAI_SENDER, "B later"),
      ],
      [C]: [
        messageOf(C, 1, T0 + 1, KAI_SENDER, "C one"),
        messageOf(C, 2, T0 + 3, KAI_SENDER, "C two"),
      ],
    },
    folders: [{ id: 1, title: "Members" }],
    folderChats: { 1: [A, C] },
  })
  const fake = providerWith(data)
  const runtime = runtimeWith(fake, TIE_NOW)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`])
  assert.equal(first.more, true)

  fake.setFolderChats("personal", 1, [B, C])
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${B}:2`, `${C}:1`, `${C}:2`, `${B}:3`])
  assert.equal(externalIdsOf(second).includes(`${A}:2`), false)
  assert.equal(externalIdsOf(second).includes(`${B}:1`), false)
  assert.equal(second.more, false)

  const R_A = "2003111"
  const R_B = "2003112"
  const R0 = T0 + 20
  const returnData = personalWith({
    chats: [
      chatOf(R_A, "user", "Return A", R0 + 2),
      chatOf(R_B, "user", "Return B", R0 + 3),
    ],
    messages: {
      [R_A]: [
        messageOf(R_A, 1, R0, KAI_SENDER, "Return A one"),
        messageOf(R_A, 2, R0 + 1, KAI_SENDER, "Return A two"),
        messageOf(R_A, 3, R0 + 2, KAI_SENDER, "Return A three"),
      ],
      [R_B]: [
        messageOf(R_B, 1, R0 + 1, KAI_SENDER, "Return B one"),
        messageOf(R_B, 2, R0 + 3, KAI_SENDER, "Return B two"),
      ],
    },
    folders: [{ id: 1, title: "Return" }],
    folderChats: { 1: [R_A] },
  })
  const returnFake = providerWith(returnData)
  const returnRuntime = runtimeWith(returnFake, TIE_NOW)
  const seen: string[] = []
  const p1 = await pageOf(
    returnRuntime,
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 1 },
    "personal",
  )
  seen.push(...externalIdsOf(p1))
  assert.deepEqual(externalIdsOf(p1), [`${R_A}:1`])
  assert.equal(p1.more, true)

  returnFake.setFolderChats("personal", 1, [R_B])
  const p2 = await pageOf(
    returnRuntime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: p1.cursor, limit: 1 },
    "personal",
  )
  seen.push(...externalIdsOf(p2))
  assert.deepEqual(externalIdsOf(p2), [`${R_B}:1`])
  assert.equal(p2.more, true)

  returnFake.setFolderChats("personal", 1, [R_A])
  const p3 = await pageOf(
    returnRuntime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: p2.cursor, limit: 100 },
    "personal",
  )
  seen.push(...externalIdsOf(p3))
  assert.deepEqual(externalIdsOf(p3), [`${R_A}:3`])
  assert.equal(p3.more, false)
  assert.deepEqual(seen, [`${R_A}:1`, `${R_B}:1`, `${R_A}:3`])
  assert.equal(new Set(seen).size, seen.length)
})

test("events_list pages folder messages in total order across same-second chats", async () => {
  const data: FakeAccountData = {
    ...EVENTS_TIE_DATA,
    folders: [{ id: 1, title: "Tie" }],
    folderChats: { 1: [EVENTS_TIE_A, EVENTS_TIE_B] },
  }
  const expected = [
    `${EVENTS_TIE_A}:10`,
    `${EVENTS_TIE_A}:11`,
    `${EVENTS_TIE_B}:12`,
    `${EVENTS_TIE_A}:14`,
    `${EVENTS_TIE_B}:13`,
  ]
  for (const limit of [1, 2]) {
    const runtime = runtimeWith(providerWith(data), TIE_NOW)
    const drained = await drain(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE },
      limit,
    )
    assert.deepEqual(drained.seen, expected, `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)
  }
})

test("events_list pages a full folder chat to the end without loss while another chat has later messages", async () => {
  const A = "2003201"
  const B = "2003202"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Full Chat", T0 + 4), chatOf(B, "user", "Later Chat", T0 + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, SECRET_TEXT),
        messageOf(A, 2, T0 + 1, KAI_SENDER, SECRET_TEXT),
        messageOf(A, 3, T0 + 2, KAI_SENDER, "A three"),
        messageOf(A, 4, T0 + 3, KAI_SENDER, "A four"),
        messageOf(A, 5, T0 + 4, KAI_SENDER, "A five"),
      ],
      [B]: [messageOf(B, 1, T0 + 10, KAI_SENDER, "B later")],
    },
    folders: [{ id: 1, title: "Cap" }],
    folderChats: { 1: [A, B] },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const seen: string[] = []
  const refused: string[] = []
  let cursor: string | undefined
  let last: PagedAnswer | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await pageOf(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 2, ...(cursor === undefined ? {} : { cursor }) },
      "personal",
    )
    seen.push(...externalIdsOf(answer))
    refused.push(...(answer.refused ?? []).map((entry) => String(entry["external_id"])))
    cursor = answer.cursor
    last = answer
    if (!answer.more) break
  }
  assert.equal(last?.more, false)
  assert.deepEqual(seen, [`${A}:3`, `${A}:4`, `${A}:5`, `${B}:1`])
  assert.deepEqual(refused, [`${A}:1`, `${A}:2`])
  assert.equal(new Set(seen).size, seen.length)
  assert.equal(new Set(refused).size, refused.length)
  assert.deepEqual(
    [...seen, ...refused].sort(),
    [`${A}:1`, `${A}:2`, `${A}:3`, `${A}:4`, `${A}:5`, `${B}:1`].sort(),
  )
})

test("events_list pages many same-second messages in one folder chat to the end", async () => {
  const A = "2003801"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const messages = Array.from({ length: 8 }, (_, index) =>
    messageOf(A, index + 1, T0, KAI_SENDER, `Same second ${index + 1}`),
  )
  const data = personalWith({
    chats: [chatOf(A, "user", "Same Second", T0)],
    messages: { [A]: messages },
    folders: [{ id: 1, title: "Same Second" }],
    folderChats: { 1: [A] },
  })
  for (const limit of [2, 3]) {
    const runtime = runtimeWith(providerWith(data), TIE_NOW)
    const drained = await drain(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE },
      limit,
    )
    assert.deepEqual(
      drained.seen,
      Array.from({ length: 8 }, (_, index) => `${A}:${index + 1}`),
      `limit ${limit}`,
    )
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)
  }
})

test("events_list answers every visible message when the guard follows a filtered newer read", async () => {
  const A = "2003601"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const serviceSender = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const data = personalWith({
    chats: [chatOf(A, "user", "Filtered Chat", T0 + 3)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 1, serviceSender, "Service two"),
        messageOf(A, 3, T0 + 2, KAI_SENDER, "A three"),
        messageOf(A, 4, T0 + 3, KAI_SENDER, "A four"),
      ],
    },
    folders: [{ id: 1, title: "Filtered" }],
    folderChats: { 1: [A] },
  })
  for (const scope of [{ folders: ["1"] }, { chats: [A] }]) {
    const runtime = runtimeWith(providerWith(data), TIE_NOW)
    const seen: string[] = []
    let cursor: string | undefined
    let last: PagedAnswer | undefined
    for (let page = 0; page < 20; page += 1) {
      const answer = await pageOf(
        runtime,
        "events_list",
        { scope, since: TIE_SINCE, limit: 1, ...(cursor === undefined ? {} : { cursor }) },
        "personal",
      )
      const json = JSON.stringify(answer)
      assert.equal(json.includes(SERVICE_CHAT_ID), false, JSON.stringify(scope))
      assert.equal(json.includes("Service two"), false, JSON.stringify(scope))
      seen.push(...externalIdsOf(answer))
      cursor = answer.cursor
      last = answer
      if (!answer.more) break
    }
    assert.equal(last?.more, false, JSON.stringify(scope))
    assert.deepEqual(seen, [`${A}:1`, `${A}:3`, `${A}:4`], JSON.stringify(scope))
    assert.equal(new Set(seen).size, seen.length, JSON.stringify(scope))
  }
})

test("folder events_list answers an inverted-date chat once in message id order at limit 100", async () => {
  const A = "2005001"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Imported Order", T0 + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 5, KAI_SENDER, "A two"),
      ],
    },
    folders: [{ id: 1, title: "Order" }],
    folderChats: { 1: [A] },
  })
  const runtime = runtimeWith(providerWith(data), (T0 + 30) * 1000)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`, `${A}:2`])
  assert.equal(first.more, false)
  assert.equal(first.events[0]?.["occurred_at"], new Date((T0 + 10) * 1000).toISOString())
  assert.equal(first.events[1]?.["occurred_at"], new Date((T0 + 5) * 1000).toISOString())
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [])
  assert.equal(second.more, false)
})

test("folder events_list does not lose the lower id when dates descend at limit 1", async () => {
  const A = "2005002"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Imported Loss", T0 + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 5, KAI_SENDER, "A two"),
      ],
    },
    folders: [{ id: 1, title: "Loss" }],
    folderChats: { 1: [A] },
  })
  const runtime = runtimeWith(providerWith(data), (T0 + 30) * 1000)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`])
  assert.equal(first.more, true)
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${A}:2`])
  assert.equal(second.more, false)
  const third = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: second.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(third), [])
  assert.equal(third.more, false)
})

test("folder events_list pages inverted-date data the same at limits 1, 2 and 100", async () => {
  const A = "2005003"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Imported Limits", T0 + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 5, KAI_SENDER, "A two"),
      ],
    },
    folders: [{ id: 1, title: "Limits" }],
    folderChats: { 1: [A] },
  })
  for (const limit of [1, 2, 100]) {
    const runtime = runtimeWith(providerWith(data), (T0 + 30) * 1000)
    const drained = await drain(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE },
      limit,
    )
    assert.deepEqual(drained.seen, [`${A}:1`, `${A}:2`], `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)
  }
})

test("folder events_list holds back a current-second message and every later id, then answers both later", async () => {
  const A = "2005004"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Held Order", T0 + 30)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 30, KAI_SENDER, "A two"),
        messageOf(A, 3, T0 + 5, KAI_SENDER, "A three"),
      ],
    },
    folders: [{ id: 1, title: "Held Order" }],
    folderChats: { 1: [A] },
  })
  const fake = providerWith(data)
  const binding = { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } }
  const cursor = encodeBoundCursor(binding, { o: PERSONAL_DIGEST, t: T0, c: A, i: 1 })
  const first = await pageOf(
    runtimeWith(fake, (T0 + 30) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [])
  assert.equal(first.more, false)
  const held = decodeBoundCursor(binding, first.cursor)
  assert.equal(held.ok, true)
  if (held.ok) assert.deepEqual(held.state, { o: PERSONAL_DIGEST, t: T0, c: A, i: 1 })
  const second = await pageOf(
    runtimeWith(fake, (T0 + 31) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${A}:2`])
  assert.equal(second.more, true)
  const third = await pageOf(
    runtimeWith(fake, (T0 + 31) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: second.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(third), [`${A}:3`])
  assert.equal(third.more, false)
})

test("folder and chats events_list answer a guarded chat once when service sender ids lead", async () => {
  const A = "2005005"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const serviceSender = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const data = personalWith({
    chats: [chatOf(A, "user", "Guard Order", T0 + 7)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 6, serviceSender, "Service one"),
        messageOf(A, 2, T0 + 7, serviceSender, "Service two"),
        messageOf(A, 3, T0 + 5, KAI_SENDER, "A three"),
      ],
    },
    folders: [{ id: 1, title: "Guard Order" }],
    folderChats: { 1: [A] },
  })
  for (const scope of [{ folders: ["1"] }, { chats: [A] }]) {
    const runtime = runtimeWith(providerWith(data), (T0 + 30) * 1000)
    const first = await pageOf(
      runtime,
      "events_list",
      { scope, since: TIE_SINCE, limit: 2 },
      "personal",
    )
    assert.deepEqual(externalIdsOf(first), [`${A}:3`], JSON.stringify(scope))
    assert.equal(first.more, false, JSON.stringify(scope))
    assert.equal(JSON.stringify(first).includes(SERVICE_CHAT_ID), false, JSON.stringify(scope))
  }
})

test("folder and chats events_list answer a guarded first message when later ids are from the service sender", async () => {
  const A = "2005006"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const serviceSender = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const data = personalWith({
    chats: [chatOf(A, "user", "Guard Lost", T0 + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 5, serviceSender, "Service two"),
        messageOf(A, 3, T0 + 6, serviceSender, "Service three"),
      ],
    },
    folders: [{ id: 1, title: "Guard Lost" }],
    folderChats: { 1: [A] },
  })
  for (const scope of [{ folders: ["1"] }, { chats: [A] }]) {
    const runtime = runtimeWith(providerWith(data), (T0 + 30) * 1000)
    const first = await pageOf(
      runtime,
      "events_list",
      { scope, since: TIE_SINCE, limit: 1 },
      "personal",
    )
    assert.deepEqual(externalIdsOf(first), [`${A}:1`], JSON.stringify(scope))
    assert.equal(first.more, false, JSON.stringify(scope))
    assert.equal(JSON.stringify(first).includes(SERVICE_CHAT_ID), false, JSON.stringify(scope))
  }
})

test("folder events_list includes an old-dated higher id in a chat before the cursor chat once", async () => {
  const A = "2005007"
  const B = "2005008"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Imported A", T0 + 5), chatOf(B, "user", "Cursor B", T0)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 5, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 - 100, KAI_SENDER, "A old"),
        messageOf(A, 3, T0, KAI_SENDER, "A three"),
      ],
      [B]: [messageOf(B, 1, T0, KAI_SENDER, "B one")],
    },
    folders: [{ id: 1, title: "Imported Before" }],
    folderChats: { 1: [A, B] },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const binding = { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } }
  const cursor = encodeBoundCursor(binding, { o: PERSONAL_DIGEST, t: T0, c: B, i: 1 })
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`, `${A}:2`, `${A}:3`])
  assert.equal(first.more, false)
  const old = first.events.find((event) => event["external_id"] === `${A}:2`)
  assert.equal(old?.["occurred_at"], new Date((T0 - 100) * 1000).toISOString())
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [])
  assert.equal(second.more, false)
})

test("folder events_list merges chats by effective date with real dates interleaved at limit 1", async () => {
  const A = "2005009"
  const B = "2005010"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Interleaved A", T0 + 10), chatOf(B, "user", "Interleaved B", T0 + 20)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 1, KAI_SENDER, "A two"),
        messageOf(A, 3, T0 + 10, KAI_SENDER, "A three"),
      ],
      [B]: [
        messageOf(B, 1, T0 + 5, KAI_SENDER, "B one"),
        messageOf(B, 2, T0 + 20, KAI_SENDER, "B two"),
      ],
    },
    folders: [{ id: 1, title: "Interleaved" }],
    folderChats: { 1: [A, B] },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const seen: string[] = []
  const occurred = new Map<string, string>()
  let cursor: string | undefined
  let last: PagedAnswer | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await pageOf(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 1, ...(cursor === undefined ? {} : { cursor }) },
      "personal",
    )
    seen.push(...externalIdsOf(answer))
    for (const event of answer.events) {
      occurred.set(String(event["external_id"]), String(event["occurred_at"]))
    }
    cursor = answer.cursor
    last = answer
    if (!answer.more) break
  }
  assert.equal(last?.more, false)
  assert.deepEqual(seen, [`${B}:1`, `${A}:1`, `${A}:2`, `${A}:3`, `${B}:2`])
  assert.equal(new Set(seen).size, seen.length)
  assert.equal(occurred.get(`${A}:2`), new Date((T0 + 1) * 1000).toISOString())
  assert.equal(occurred.get(`${B}:1`), new Date((T0 + 5) * 1000).toISOString())
})

test("the fake's newer reads in ascending message id order from the first message dated at or after since", async () => {
  const A = "2005011"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Fake Newer", T0 + 5)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, "one"),
        messageOf(A, 2, T0 + 5, KAI_SENDER, "two"),
        messageOf(A, 3, T0 - 10, KAI_SENDER, "three"),
      ],
    },
  })
  const fake = providerWith(data)
  const all = await fake.newer("personal", { chat: A, limit: 10 })
  assert.deepEqual(all.map((entry) => entry.id), [1, 2, 3])
  const afterOne = await fake.newer("personal", { chat: A, limit: 10, afterId: 1 })
  assert.deepEqual(afterOne.map((entry) => entry.id), [2, 3])
  const since = await fake.newer("personal", { chat: A, limit: 10, since: T0 + 1 })
  assert.deepEqual(since.map((entry) => entry.id), [2, 3])
})

test("folder events_list does not repeat a visible message after a hidden since start", async () => {
  const A = "2005101"
  const T = Date.parse("2026-12-01T10:00:00Z") / 1000
  const serviceSender = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const data = personalWith({
    chats: [chatOf(A, "user", "Hidden Start", T + 168)],
    messages: {
      [A]: [
        messageOf(A, 1, T + 68, KAI_SENDER, "A one"),
        messageOf(A, 3, T + 168, serviceSender, "Service three"),
        messageOf(A, 4, T + 96, KAI_SENDER, "A four"),
      ],
    },
    folders: [{ id: 1, title: "Hidden Start" }],
    folderChats: { 1: [A] },
  })
  const fake = providerWith(data)
  const seen: string[] = []
  let cursor: string | undefined
  let last: PagedAnswer | undefined
  for (const now of [T + 174, T + 176, T + 179]) {
    const answer = await pageOf(
      runtimeWith(fake, now * 1000),
      "events_list",
      { scope: { folders: ["1"] }, ...(cursor === undefined ? { since: TIE_SINCE } : { cursor }), limit: 3 },
      "personal",
    )
    seen.push(...externalIdsOf(answer))
    assert.equal(JSON.stringify(answer).includes(SERVICE_CHAT_ID), false)
    cursor = answer.cursor
    last = answer
  }
  assert.equal(last?.more, false)
  assert.deepEqual(seen, [`${A}:1`, `${A}:4`])
  assert.equal(new Set(seen).size, seen.length)
})

test("folder events_list does not loop between a hidden chat start and the next chat", async () => {
  const A = "2005201"
  const B = "2005202"
  const T = Date.parse("2026-12-01T10:00:00Z") / 1000
  const serviceSender = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const data = personalWith({
    chats: [chatOf(A, "user", "Loop A", T + 40), chatOf(B, "user", "Loop B", T + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T + 40, KAI_SENDER, "A one"),
        messageOf(A, 2, T + 5, KAI_SENDER, "A two"),
        messageOf(A, 3, T + 5, KAI_SENDER, "A three"),
      ],
      [B]: [
        messageOf(B, 1, T + 50, serviceSender, "Service one"),
        messageOf(B, 2, T + 10, KAI_SENDER, "B two"),
      ],
    },
    folders: [{ id: 1, title: "Loop" }],
    folderChats: { 1: [A, B] },
  })
  const base = providerWith(data)
  const port: TelegramPort = {
    ...base,
    async folderChats(alias, input, signal) {
      const found = await base.folderChats(alias, input, signal)
      return found?.map(({ lastMessageAt: _last, ...chat }) => chat)
    },
  }
  const runtime = runtimeWith(port, (T + 100) * 1000)
  const seen: string[] = []
  let cursor: string | undefined
  let last: PagedAnswer | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await pageOf(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, ...(cursor === undefined ? { since: TIE_SINCE } : { cursor }), limit: 1 },
      "personal",
    )
    seen.push(...externalIdsOf(answer))
    assert.equal(JSON.stringify(answer).includes(SERVICE_CHAT_ID), false)
    cursor = answer.cursor
    last = answer
    if (!answer.more) break
  }
  assert.equal(last?.more, false)
  assert.deepEqual(seen, [`${B}:2`, `${A}:1`, `${A}:2`, `${A}:3`])
  assert.equal(new Set(seen).size, seen.length)
})

test("chats-only events_list orders an inverted-date chat by id without loss", async () => {
  const A = "2005203"
  const T = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Chats Order", T + 10)],
    messages: {
      [A]: [
        messageOf(A, 1, T + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T + 5, KAI_SENDER, "A two"),
      ],
    },
  })
  for (const limit of [1, 2, 100]) {
    const runtime = runtimeWith(providerWith(data), (T + 30) * 1000)
    const drained = await drain(runtime, "events_list", { scope: { chats: [A] }, since: TIE_SINCE }, limit, "personal")
    assert.deepEqual(drained.seen, [`${A}:1`, `${A}:2`], `limit ${limit}`)
    assert.equal(new Set(drained.seen).size, drained.seen.length, `limit ${limit}`)
    assert.equal(drained.last.more, false, `limit ${limit}`)
  }
})

test("the fake reports lastMessageAt from the chat's newest message by id", async () => {
  const A = "2005204"
  const T = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Highest Id Date", undefined)],
    messages: {
      [A]: [
        messageOf(A, 1, T + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T + 5, KAI_SENDER, "A two"),
      ],
    },
    folders: [{ id: 1, title: "Highest Id Date" }],
    folderChats: { 1: [A] },
  })
  const fake = providerWith(data)
  const listed = await fake.chats("personal", { limit: 100 })
  assert.equal(listed.chats.find((chat) => chat.id === A)?.lastMessageAt, T + 5)
  const folder = await fake.folderChats("personal", { folder: 1 })
  assert.equal(folder?.[0]?.lastMessageAt, T + 5)
})

test("folder events_list keeps the cursor's own chat as a candidate when its highest id is old-dated", async () => {
  const A = "2005205"
  const T = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Own Candidate", undefined)],
    messages: {
      [A]: [
        messageOf(A, 1, T + 10, KAI_SENDER, "A one"),
        messageOf(A, 2, T + 5, KAI_SENDER, "A two"),
      ],
    },
    folders: [{ id: 1, title: "Own Candidate" }],
    folderChats: { 1: [A] },
  })
  const base = providerWith(data)
  const port: TelegramPort = {
    ...base,
    async folderChats(alias, input, signal) {
      const found = await base.folderChats(alias, input, signal)
      return found?.map((chat) => ({ ...chat, lastMessageAt: T + 5 }))
    },
  }
  const runtime = runtimeWith(port, (T + 30) * 1000)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`])
  assert.equal(first.more, true)
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 1 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${A}:2`])
  assert.equal(second.more, false)
})

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

function seededInt(random: () => number, min: number, max: number): number {
  return min + Math.floor(random() * (max - min + 1))
}

const PROPERTY_T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
const PROPERTY_START = PROPERTY_T0 + 20
const PROPERTY_NOW = PROPERTY_T0 + 30
const PROPERTY_FINAL = PROPERTY_T0 + 130

function propertyAccount(seed: number): {
  readonly data: FakeAccountData
  readonly chatIds: readonly string[]
  readonly expected: readonly string[]
} {
  const random = seededRandom(seed)
  const chatCount = 1 + seededInt(random, 0, 2)
  const chats: TelegramChat[] = []
  const messages: Record<string, readonly TelegramMessage[]> = {}
  const chatIds: string[] = []
  let sharedId = seededInt(random, 1, 3)
  for (let index = 0; index < chatCount; index += 1) {
    const own = index === 0 ? false : index === 1 ? true : random() < 0.5
    const chatId = own ? `-100000080000000${index + 1}` : String(2006100 + index)
    const kind: TelegramChat["kind"] = own ? "supergroup" : "user"
    const count = 1 + seededInt(random, 0, 4)
    const list: TelegramMessage[] = []
    let ownId = 1 + seededInt(random, 0, 3)
    for (let position = 0; position < count; position += 1) {
      let id: number
      if (own) {
        ownId += 1 + seededInt(random, 0, 2)
        id = ownId
      } else {
        sharedId += 1 + seededInt(random, 0, 2)
        id = sharedId
      }
      const isFirst = index === 0 && position === 0
      const isLast = position === count - 1
      let date = isLast ? PROPERTY_T0 + 100 : PROPERTY_T0 + seededInt(random, -20, 70)
      if (isFirst && !isLast) date = PROPERTY_T0 + seededInt(random, 25, 70)
      const hidden = isFirst || random() < 0.25
      const from: TelegramSender = hidden ? { id: SERVICE_CHAT_ID, name: "Service Notices" } : KAI_SENDER
      list.push(messageOf(chatId, id, date, from, `seed ${seed} chat ${index} message ${position}`))
    }
    chats.push(chatOf(chatId, kind, `Property ${seed} ${index}`, undefined))
    messages[chatId] = list
    chatIds.push(chatId)
  }
  const expected: string[] = []
  for (const chatId of chatIds) {
    const visible = [...(messages[chatId] ?? [])].filter((message) => message.from?.id !== SERVICE_CHAT_ID).sort((left, right) => left.id - right.id)
    const first = visible.findIndex((message) => message.date >= PROPERTY_START)
    if (first === -1) continue
    for (const message of visible.slice(first)) expected.push(`${chatId}:${message.id}`)
  }
  return {
    data: personalWith({
      chats,
      messages,
      folders: [{ id: 1, title: "Property" }],
      folderChats: { 1: [...chatIds] },
    }),
    chatIds,
    expected,
  }
}

async function propertyDrain(scopeKind: "folder" | "chats"): Promise<void> {
  for (let seed = 1; seed <= 100; seed += 1) {
    const { data, chatIds, expected } = propertyAccount(seed)
    const random = seededRandom(seed + 5000)
    const limit = 1 + seededInt(random, 0, 3)
    const clockStep = 3 + seededInt(random, 0, 7)
    let nowSeconds = PROPERTY_NOW
    const runtime = runtimeFor(undefined, {
      provider: providerWith(data),
      now: () => nowSeconds * 1000,
      eventsChats: [...chatIds].flatMap(bothAccounts),
      eventsFolders: ["1"].flatMap(bothAccounts),
    })
    const scope = scopeKind === "folder" ? { folders: ["1"] } : { chats: [...chatIds] }
    const seen: string[] = []
    let cursor: string | undefined
    let last: PagedAnswer | undefined
    for (let step = 0; step < 200; step += 1) {
      const answer = await pageOf(
        runtime,
        "events_list",
        {
          scope,
          ...(cursor === undefined ? { since: new Date(PROPERTY_START * 1000).toISOString() } : { cursor }),
          limit,
        },
        "personal",
      )
      seen.push(...externalIdsOf(answer))
      assert.equal(JSON.stringify(answer).includes(SERVICE_CHAT_ID), false, `${scopeKind} seed ${seed} leaked the hidden sender`)
      cursor = answer.cursor
      last = answer
      if (nowSeconds >= PROPERTY_FINAL && !answer.more) break
      if (step === 199) assert.fail(`${scopeKind} seed ${seed} did not end paging`)
      nowSeconds = Math.min(PROPERTY_FINAL, nowSeconds + clockStep)
    }
    assert.equal(last?.more, false, `${scopeKind} seed ${seed} ended with more true`)
    assert.equal(new Set(seen).size, seen.length, `${scopeKind} seed ${seed} repeated a message`)
    assert.deepEqual([...seen].sort(), [...expected].sort(), `${scopeKind} seed ${seed}`)
  }
}

test("random folder scopes answer every visible message once across stepped clocks", async () => {
  await propertyDrain("folder")
})

test("random chats-only scopes answer every visible message once across stepped clocks", async () => {
  await propertyDrain("chats")
})

test("events_list keeps a chat's messages dated before the cursor when it advances by id", async () => {
  const A = "2003701"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Imported Chat", T0 + 50)],
    messages: {
      [A]: [
        messageOf(A, 1, T0, KAI_SENDER, "A one"),
        messageOf(A, 2, T0 + 1, KAI_SENDER, "A two"),
        messageOf(A, 3, T0 - 100, KAI_SENDER, "A three"),
        messageOf(A, 4, T0 - 50, KAI_SENDER, "A four"),
        messageOf(A, 5, T0 + 50, KAI_SENDER, "A five"),
      ],
    },
    folders: [{ id: 1, title: "Imported" }],
    folderChats: { 1: [A] },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const binding = { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } }
  const cursor = encodeBoundCursor(binding, { o: PERSONAL_DIGEST, t: T0, c: A, i: 1 })
  const seen: string[] = []
  const occurred = new Map<string, string>()
  let next = cursor
  let last: PagedAnswer | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await pageOf(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, cursor: next, limit: 1 },
      "personal",
    )
    seen.push(...externalIdsOf(answer))
    for (const event of answer.events) {
      occurred.set(String(event["external_id"]), String(event["occurred_at"]))
    }
    next = answer.cursor
    last = answer
    if (!answer.more) break
  }
  assert.equal(last?.more, false)
  assert.deepEqual(seen, [`${A}:2`, `${A}:3`, `${A}:4`, `${A}:5`])
  assert.equal(new Set(seen).size, seen.length)
  assert.equal(occurred.get(`${A}:3`), new Date((T0 - 100) * 1000).toISOString())
  assert.equal(occurred.get(`${A}:4`), new Date((T0 - 50) * 1000).toISOString())
})

test("events_list holds back folder messages dated in the current second", async () => {
  const C = "2003301"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Current Second", T0)],
    messages: { [C]: [messageOf(C, 1, T0, KAI_SENDER, "Current second")] },
    folders: [{ id: 1, title: "Held" }],
    folderChats: { 1: [C] },
  })
  const fake = providerWith(data)
  const first = await pageOf(
    runtimeWith(fake, T0 * 1000),
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [])
  assert.equal(first.more, false)
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } },
    first.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { o: PERSONAL_DIGEST, t: T0 - 60 })
  const second = await pageOf(
    runtimeWith(fake, (T0 + 1) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${C}:1`])
})

test("events_list moves a drained folder cursor to the 60 second floor and skips older chats on the next call", async () => {
  const A = "2003401"
  const B = "2003402"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Drained A", T0), chatOf(B, "user", "Drained B", T0 + 1)],
    messages: {
      [A]: [messageOf(A, 1, T0, KAI_SENDER, "Drained A one")],
      [B]: [messageOf(B, 1, T0 + 1, KAI_SENDER, "Drained B one")],
    },
    folders: [{ id: 1, title: "Drained" }],
    folderChats: { 1: [A, B] },
  })
  const fake = providerWith(data)
  const runtime = runtimeWith(fake, TIE_NOW)
  const first = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`, `${B}:1`])
  assert.equal(first.more, false)
  const currentSecond = Math.floor(TIE_NOW / 1000)
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } },
    first.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { o: PERSONAL_DIGEST, t: currentSecond - 60 })
  const before = fake.calls.length
  const second = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [])
  assert.equal(second.more, false)
  assert.deepEqual(
    fake.calls.slice(before).filter((call) => call.method === "newer"),
    [],
  )
})

test("events_list answers a message that becomes visible late after a drained read", async () => {
  const A = "2003901"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Late Chat", T0)],
    messages: { [A]: [messageOf(A, 1, T0, KAI_SENDER, "Early")] },
    folders: [{ id: 1, title: "Late" }],
    folderChats: { 1: [A] },
  })
  const fake = providerWith(data)
  const first = await pageOf(
    runtimeWith(fake, (T0 + 100) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`])
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } },
    first.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { o: PERSONAL_DIGEST, t: T0 + 40 })

  fake.arrive("personal", { chatId: A, id: 2, date: T0 + 99, from: KAI_SENDER, text: "Late arrival" })
  const second = await pageOf(
    runtimeWith(fake, (T0 + 101) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [`${A}:2`])
})

test("events_list answers nothing twice across a drained read inside and after the late window", async () => {
  const A = "2003902"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(A, "user", "Late Window", T0 + 55)],
    messages: {
      [A]: [
        messageOf(A, 1, T0 + 50, KAI_SENDER, "Near one"),
        messageOf(A, 2, T0 + 55, KAI_SENDER, "Near two"),
      ],
    },
    folders: [{ id: 1, title: "Late Window" }],
    folderChats: { 1: [A] },
  })
  const fake = providerWith(data)
  const binding = { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } }
  const first = await pageOf(
    runtimeWith(fake, (T0 + 100) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(first), [`${A}:1`, `${A}:2`])
  const inside = decodeBoundCursor(binding, first.cursor)
  assert.equal(inside.ok, true)
  if (inside.ok) assert.deepEqual(inside.state, { o: PERSONAL_DIGEST, t: T0 + 55, c: A, i: 2 })

  const second = await pageOf(
    runtimeWith(fake, (T0 + 100) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: first.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(second), [])
  const stillInside = decodeBoundCursor(binding, second.cursor)
  assert.equal(stillInside.ok, true)
  if (stillInside.ok) assert.deepEqual(stillInside.state, { o: PERSONAL_DIGEST, t: T0 + 55, c: A, i: 2 })

  const third = await pageOf(
    runtimeWith(fake, (T0 + 130) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: second.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(third), [])
  const after = decodeBoundCursor(binding, third.cursor)
  assert.equal(after.ok, true)
  if (after.ok) assert.deepEqual(after.state, { o: PERSONAL_DIGEST, t: T0 + 70 })

  const fourth = await pageOf(
    runtimeWith(fake, (T0 + 130) * 1000),
    "events_list",
    { scope: { folders: ["1"] }, cursor: third.cursor, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(fourth), [])
})

test("events_list keeps a future since in the drained folder cursor", async () => {
  const A = "2003903"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const future = "2030-01-01T00:00:00Z"
  const data = personalWith({
    chats: [chatOf(A, "user", "Future Chat", T0)],
    messages: { [A]: [messageOf(A, 1, T0, KAI_SENDER, "Old message")] },
    folders: [{ id: 1, title: "Future" }],
    folderChats: { 1: [A] },
  })
  const page = await pageOf(
    runtimeWith(providerWith(data), TIE_NOW),
    "events_list",
    { scope: { folders: ["1"] }, since: future, limit: 100 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(page), [])
  const decoded = decodeBoundCursor(
    { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } },
    page.cursor,
  )
  assert.equal(decoded.ok, true)
  if (decoded.ok) assert.deepEqual(decoded.state, { o: PERSONAL_DIGEST, t: Math.floor(Date.parse(future) / 1000) })
})

test("events_list refuses more than 100 active folder chats and reads exactly 100", async () => {
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const SINCE = Date.parse("2026-12-01T00:00:00Z") / 1000
  const makeData = (count: number, includeInactive = false) => {
    const ids = Array.from({ length: count }, (_, index) => String(2004000 + index))
    const chats = ids.map((id, index) =>
      chatOf(id, "user", `Candidate ${index}`, includeInactive && index === 0 ? SINCE - 1 : T0),
    )
    return personalWith({
      chats,
      messages: {},
      folders: [{ id: 1, title: "Many" }],
      folderChats: { 1: ids },
    })
  }
  const tooManyFake = providerWith(makeData(101))
  const tooMany = await refusalOf(() =>
    run(
      runtimeWith(tooManyFake, TIE_NOW),
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 10 },
      "personal",
    ),
  )
  assert.equal(tooMany.code, "TOO_LARGE")
  assert.equal(tooMany.what, "events_list found more than 100 active chats in its scope")
  assert.equal(
    tooMany.next,
    "Call events_list again with a later since, without a cursor, or confirm fewer chats.",
  )
  assert.equal(tooManyFake.calls.filter((call) => call.method === "newer").length, 0)

  const exactFake = providerWith(makeData(100))
  const exact = await pageOf(
    runtimeWith(exactFake, TIE_NOW),
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 10 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(exact), [])
  assert.equal(exactFake.calls.filter((call) => call.method === "newer").length, 100)

  const inactiveFake = providerWith(makeData(101, true))
  const inactive = await pageOf(
    runtimeWith(inactiveFake, TIE_NOW),
    "events_list",
    { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 10 },
    "personal",
  )
  assert.deepEqual(externalIdsOf(inactive), [])
  assert.equal(inactiveFake.calls.filter((call) => call.method === "newer").length, 100)
})

test("folder feed cursors are bound to account, scope and state shape", async () => {
  const runtime = runtimeWith()
  const folderPage = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: "2026-11-18T00:00:00Z", limit: 1 },
    "personal",
  )
  const chatsPage = await pageOf(
    runtime,
    "events_list",
    { scope: { chats: [KAI] }, since: "2026-11-18T00:00:00Z", limit: 1 },
    "personal",
  )
  const cases: ReadonlyArray<readonly [Method, Record<string, unknown>, string]> = [
    ["events_list", { scope: { folders: ["1"] }, cursor: folderPage.cursor }, "work"],
    ["events_list", { scope: { folders: ["2"] }, cursor: folderPage.cursor }, "personal"],
    ["events_list", { scope: { folders: ["1", "2"] }, cursor: folderPage.cursor }, "personal"],
    ["events_list", { scope: { chats: [KAI] }, cursor: folderPage.cursor }, "personal"],
    ["events_list", { scope: { chats: [KAI], folders: ["1"] }, cursor: folderPage.cursor }, "personal"],
    ["events_list", { scope: { folders: ["1"] }, cursor: chatsPage.cursor }, "personal"],
    ["events_list", { scope: { chats: [KAI], folders: ["1"] }, cursor: chatsPage.cursor }, "personal"],
    ["direct_list", { cursor: folderPage.cursor }, "personal"],
    ["mentions_list", { cursor: folderPage.cursor }, "personal"],
  ]
  for (const [method, input, account] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, account))
    assert.equal(error.code, "CURSOR_INVALID", `${method} ${JSON.stringify(input)} ${account}`)
    assert.equal(error.next, "Read again without a cursor, with since, to start again.")
  }

  const binding = { plugin: "telegram", source: "chats", account: "personal", scope: { folders: ["1"] } }
  const invalidStates: ReadonlyArray<Record<string, unknown>> = [
    { t: "not a second" },
    { t: 1, c: 200, i: 1 },
    { t: 1, c: "abc", i: 1 },
    { t: 1, c: "200", i: 0 },
    { t: 1, c: "200" },
    { t: 1, i: 2 },
    { t: 1, c: "200", i: 1, k: [] },
    { t: 1, k: ["x"] },
  ]
  for (const state of invalidStates) {
    const cursor = encodeBoundCursor(binding, { o: PERSONAL_DIGEST, ...state })
    const error = await refusalOf(() =>
      run(runtime, "events_list", { scope: { folders: ["1"] }, cursor }, "personal"),
    )
    assert.equal(error.code, "CURSOR_INVALID", JSON.stringify(state))
    assert.equal(error.next, "Read again without a cursor, with since, to start again.")
  }
  const valid = encodeBoundCursor(binding, { o: PERSONAL_DIGEST, t: 1, c: KAI, i: 2 })
  const page = await pageOf(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, cursor: valid, limit: 100 },
    "personal",
  )
  assert.ok(externalIdsOf(page).length > 0)
})

test("events_list with Saved Messages in a chat or folder scope keeps the owner id out of decoded cursors and continues", async () => {
  const SELF_CHAT = PERSONAL_USER.id
  const data = personalWith({
    chats: [chatOf(SELF_CHAT, "self", "Saved Messages", TIE + 3)],
    messages: {
      [SELF_CHAT]: [
        messageOf(SELF_CHAT, 1, TIE, ANA_SENDER, "Saved one", { out: true }),
        messageOf(SELF_CHAT, 2, TIE + 1, ANA_SENDER, "Saved two", { out: true }),
        messageOf(SELF_CHAT, 3, TIE + 2, ANA_SENDER, "Saved three", { out: true }),
      ],
    },
    folders: [{ id: 1, title: "Self" }],
    folderChats: { 1: [SELF_CHAT] },
  })
  const runtime = runtimeFor(
    { accounts: { personal: {} } },
    {
      provider: providerWith(data),
      now: () => TIE_NOW,
      eventsChats: [SELF_CHAT],
      eventsFolders: ["1"],
    },
  )
  for (const scope of [{ chats: [SELF_CHAT] }, { folders: ["1"] }]) {
    const first = await pageOf(runtime, "events_list", { scope, since: TIE_SINCE, limit: 1 }, "personal")
    assert.deepEqual(externalIdsOf(first), [`${SELF_CHAT}:1`], JSON.stringify(scope))
    const decoded = decodeBoundCursor(
      { plugin: "telegram", source: "chats", account: "personal", scope },
      first.cursor,
    )
    assert.equal(decoded.ok, true, JSON.stringify(scope))
    if (decoded.ok) {
      const raw = JSON.stringify(decoded.state)
      assert.equal(raw.includes(SELF_CHAT), false, `decoded cursor hides the raw owner id for ${JSON.stringify(scope)}`)
      if (Object.hasOwn(scope, "chats")) {
        assert.deepEqual(decoded.state["c"], { self: 1 })
      } else {
        assert.equal(decoded.state["c"], "self")
        assert.equal(decoded.state["i"], 1)
      }
    }
    const second = await pageOf(
      runtime,
      "events_list",
      { scope, cursor: first.cursor, limit: 1 },
      "personal",
    )
    assert.deepEqual(externalIdsOf(second), [`${SELF_CHAT}:2`], JSON.stringify(scope))
  }
})

test("events_list refuses a missing Saved Messages scope chat safely in chat-only and mixed scopes", async () => {
  const data = personalWith({
    chats: PERSONAL.chats.filter((chat) => chat.id !== PERSONAL_USER.id),
    messages: Object.fromEntries(
      Object.entries(PERSONAL.messages).filter(([chatId]) => chatId !== PERSONAL_USER.id),
    ),
    folders: [{ id: 1, title: "Self" }],
    folderChats: { 1: [PERSONAL_USER.id] },
  })
  const fake = providerWith(data)
  const runtime = runtimeFor(
    { accounts: { personal: {} } },
    {
      provider: fake,
      now: () => TIE_NOW,
      eventsChats: [PERSONAL_USER.id],
      eventsFolders: ["1"],
    },
  )
  for (const scope of [
    { chats: [PERSONAL_USER.id] },
    { chats: [PERSONAL_USER.id], folders: ["1"] },
  ]) {
    const before = fake.calls.length
    const error = await refusalOf(() => run(runtime, "events_list", { scope, since: TIE_SINCE }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", JSON.stringify(scope))
    assert.equal(error.what, "the account's Saved Messages chat could not be read", JSON.stringify(scope))
    assert.equal(error.next, "Check Saved Messages in Telegram, then try again.", JSON.stringify(scope))
    assert.equal(error.message.includes(PERSONAL_USER.id), false, JSON.stringify(scope))
    assert.equal(
      fake.calls.slice(before).some((call) => call.method === "newer"),
      false,
      `${JSON.stringify(scope)} reads no messages`,
    )
  }
})

test("events_list maps a self chat newer INPUT_INVALID to the safe refusal and preserves unrelated errors", async () => {
  const cases = [
    {
      code: "INPUT_INVALID",
      what: `no chat has the id ${PERSONAL_USER.id}`,
      next: "Run chats_list and pass a chat id from it.",
      safe: true,
    },
    { code: "UNAVAILABLE", what: "an unrelated read failure", next: "Try again.", safe: false },
  ] as const
  for (const failure of cases) {
    const base = providerWith(PERSONAL)
    let selfReads = 0
    const provider: TelegramPort = {
      ...base,
      async newer(alias, input, signal) {
        if (input.chat === PERSONAL_USER.id) {
          selfReads += 1
          throw new SourceError({ code: failure.code, what: failure.what, next: failure.next })
        }
        return base.newer(alias, input, signal)
      },
    }
    const runtime = runtimeFor(
      { accounts: { personal: {} } },
      {
        provider,
        now: () => TIE_NOW,
        eventsChats: [PERSONAL_USER.id],
        eventsFolders: ["1"],
      },
    )
    for (const scope of [{ chats: [PERSONAL_USER.id] }, { chats: [PERSONAL_USER.id], folders: ["1"] }]) {
      const before = selfReads
      const error = await refusalOf(() =>
        run(runtime, "events_list", { scope, since: "2026-11-18T00:00:00Z", limit: 1 }, "personal"),
      )
      assert.ok(selfReads > before, `newer is called for ${JSON.stringify(scope)}`)
      if (failure.safe) {
        assert.equal(error.code, "INPUT_INVALID", JSON.stringify(scope))
        assert.equal(error.what, "the account's Saved Messages chat could not be read", JSON.stringify(scope))
        assert.equal(error.next, "Check Saved Messages in Telegram, then try again.", JSON.stringify(scope))
        assert.equal(error.message.includes(PERSONAL_USER.id), false, JSON.stringify(scope))
      } else {
        assert.equal(error.code, failure.code, JSON.stringify(scope))
        assert.equal(error.what, failure.what, JSON.stringify(scope))
        assert.equal(error.next, failure.next, JSON.stringify(scope))
      }
    }
  }
})

test("events_list refuses malformed folder scope, unknown folders and unknown chats beside folders", async () => {
  const runtime = runtimeWith()
  const seventeen = Array.from({ length: 17 }, (_, index) => String(index + 1))
  const cases: ReadonlyArray<readonly [Readonly<Record<string, unknown>>, string]> = [
    [{ scope: {} }, "empty scope"],
    [{ scope: { folders: [] } }, "empty folders"],
    [{ scope: { chats: [KAI], folders: [] } }, "empty folders beside chats"],
    [{ scope: { chats: [], folders: [] } }, "both empty"],
    [{ scope: { folders: 7 } }, "folders not text or list"],
    [{ scope: { folders: [7] } }, "number in folders"],
    [{ scope: { folders: "" } }, "empty folder id"],
    [{ scope: { folders: ["abc"] } }, "folder title"],
    [{ scope: { folders: ["-1"] } }, "negative folder id"],
    [{ scope: { folders: ["1.5"] } }, "fraction folder id"],
    [{ scope: { folders: ["12345678901"] } }, "eleven digit folder id"],
    [{ scope: { folders: ["01"] } }, "leading zero folder id"],
    [{ scope: { folders: ["1", "1"] } }, "repeated folder"],
    [{ scope: { folders: ["1", "01"] } }, "leading zero folder beside one"],
    [{ scope: { folders: seventeen } }, "seventeen folders"],
  ]
  for (const [input, name] of cases) {
    const error = await refusalOf(() => run(runtime, "events_list", { ...input, since: TIE_SINCE }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.match(error.message, /^INPUT_INVALID: .+\. Next step: .+\.$/, name)
  }
  const unknownFolder = await refusalOf(() =>
    run(runtime, "events_list", { scope: { folders: ["99"] }, since: TIE_SINCE }, "personal"),
  )
  assert.equal(unknownFolder.code, "INPUT_INVALID")
  assert.equal(unknownFolder.what, "the account has no folder 99")
  assert.equal(unknownFolder.next, "List the folders with folders_list and confirm the scope again.")

  const unknownChat = await refusalOf(() =>
    run(runtime, "events_list", { scope: { chats: ["4040404"], folders: ["1"] }, since: TIE_SINCE }, "personal"),
  )
  assert.equal(unknownChat.code, "INPUT_INVALID")
  assert.equal(unknownChat.what, "no chat has the id 4040404")
  assert.equal(unknownChat.next, "Run chats_list and pass a chat id from it.")
})

test("a signed-out account is NEEDS_SIGN_IN for folder scopes too", async () => {
  const runtime = runtimeWith(fakeTelegram({ signedOut: ["work"] }))
  const cases: ReadonlyArray<readonly [Method, Readonly<Record<string, unknown>>]> = [
    ["events_list", { scope: { folders: ["1"] }, since: TIE_SINCE }],
    ["events_list", { scope: { chats: [PRIYA], folders: ["1"] }, since: TIE_SINCE }],
    ["thread_read", { chat: DESIGN, message: 1, scope: { folders: ["1"] } }],
  ]
  for (const [method, input] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN", method)
    assert.ok(error.message.includes("telegram-work"), method)
    assert.equal(error.message.includes("telegram-personal"), false, method)
  }
})

test("events_list refuses a secret in a folder chat and moves the cursor past it", async () => {
  const C = "2003501"
  const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000
  const data = personalWith({
    chats: [chatOf(C, "user", "Secret Chat", T0 + 2)],
    messages: {
      [C]: [
        messageOf(C, 1, T0, KAI_SENDER, SECRET_TEXT),
        messageOf(C, 2, T0 + 1, KAI_SENDER, "plain one"),
        messageOf(C, 3, T0 + 2, KAI_SENDER, "plain two"),
      ],
    },
    folders: [{ id: 1, title: "Secret" }],
    folderChats: { 1: [C] },
  })
  const runtime = runtimeWith(providerWith(data), TIE_NOW)
  const seen: string[] = []
  const refused: Array<readonly [unknown, unknown]> = []
  let cursor: string | undefined
  let last: PagedAnswer | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await pageOf(
      runtime,
      "events_list",
      { scope: { folders: ["1"] }, since: TIE_SINCE, limit: 1, ...(cursor === undefined ? {} : { cursor }) },
      "personal",
    )
    seen.push(...externalIdsOf(answer))
    refused.push(...(answer.refused ?? []).map((entry) => [entry["external_id"], entry["reason"]] as const))
    assert.equal(JSON.stringify(answer).includes(SECRET_TOKEN), false)
    cursor = answer.cursor
    last = answer
    if (!answer.more) break
  }
  assert.equal(last?.more, false)
  assert.deepEqual(seen, [`${C}:2`, `${C}:3`])
  assert.deepEqual(refused, [[`${C}:1`, "secret"]])
})

test("thread_read reads a thread in a folder's chat and refuses it after the chat leaves the folder", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeWith(fake)
  const folderPage = await pageOf(
    runtime,
    "thread_read",
    { chat: DESIGN, message: 1, scope: { folders: ["1"] } },
    "personal",
  )
  assert.deepEqual(externalIdsOf(folderPage), [`${DESIGN}:1`, `${DESIGN}:2`, `${DESIGN}:3`])
  assert.deepEqual(folderPage.scope, { folders: ["1"] })
  assert.equal(folderPage.more, false)
  const refusedCursor = await refusalOf(() =>
    run(runtime, "events_list", { scope: { folders: ["1"] }, cursor: folderPage.cursor }, "personal"),
  )
  assert.equal(refusedCursor.code, "CURSOR_INVALID")
  assert.equal(refusedCursor.next, "Read again without a cursor, with since, to start again.")

  fake.setFolderChats("personal", 1, [CHANNEL])
  const afterLeave = await refusalOf(() =>
    run(runtime, "thread_read", { chat: DESIGN, message: 1, scope: { folders: ["1"] } }, "personal"),
  )
  assert.equal(afterLeave.code, "PERMISSION_DENIED")
  assert.equal(afterLeave.what, "the thread holds messages of a chat the scope does not confirm")
  assert.equal(afterLeave.next, "Confirm that chat too, or read the thread without a scope.")
})

test("thread_read refuses a channel post's comments when only the channel's folder is confirmed", async () => {
  const runtime = runtimeWith()
  const refused = await refusalOf(() =>
    run(runtime, "thread_read", { chat: CHANNEL, message: 1, scope: { folders: ["1"] } }, "personal"),
  )
  assert.equal(refused.code, "PERMISSION_DENIED")
  assert.equal(refused.what, "the thread holds messages of a chat the scope does not confirm")
  assert.equal(refused.next, "Confirm that chat too, or read the thread without a scope.")
  assert.equal(refused.message.includes(CHANNEL), false)
  assert.equal(refused.message.includes(DISCUSSION), false)

  const both = await pageOf(
    runtime,
    "thread_read",
    { chat: CHANNEL, message: 1, scope: { folders: ["1"], chats: [DISCUSSION] } },
    "personal",
  )
  assert.deepEqual(externalIdsOf(both), [`${CHANNEL}:1`, `${DISCUSSION}:1`, `${DISCUSSION}:2`])
  assert.deepEqual(both.scope, { chats: [DISCUSSION], folders: ["1"] })
})

test("thread_read refuses an unknown folder and malformed folder scope", async () => {
  const runtime = runtimeWith()
  const unknown = await refusalOf(() =>
    run(runtime, "thread_read", { chat: DESIGN, message: 1, scope: { folders: ["99"] } }, "personal"),
  )
  assert.equal(unknown.code, "INPUT_INVALID")
  assert.equal(unknown.what, "the account has no folder 99")
  assert.equal(unknown.next, "List the folders with folders_list and confirm the scope again.")

  const seventeen = Array.from({ length: 17 }, (_, index) => String(index + 1))
  const cases: ReadonlyArray<readonly [unknown, string]> = [
    [{ folders: [] }, "empty folders"],
    [{ folders: ["1", "1"] }, "repeated folder"],
    [{ folders: ["abc"] }, "folder title"],
    [{ folders: 7 }, "folders not text or list"],
    [{ folders: ["12345678901"] }, "eleven digit folder id"],
    [{ folders: ["01"] }, "leading zero folder id"],
    [{ folders: ["1", "01"] }, "leading zero folder beside one"],
    [{ folders: seventeen }, "seventeen folders"],
    [{ folders: [7] }, "number in folders"],
    [{ chats: [] }, "empty chats"],
    [{ other: [KAI] }, "unknown scope key"],
  ]
  for (const [scope, name] of cases) {
    const error = await refusalOf(() =>
      run(runtime, "thread_read", { chat: DESIGN, message: 1, scope }, "personal"),
    )
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.match(error.message, /^INPUT_INVALID: .+\. Next step: .+\.$/, name)
  }
})
