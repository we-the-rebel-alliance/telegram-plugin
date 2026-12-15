import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { resolveChat } from "../../src/handlers/chats.ts"
import { CHATS_LIST_SCHEMA } from "../../src/handlers/chats-list.ts"
import { FOLDERS_LIST_SCHEMA } from "../../src/handlers/folders-list.ts"
import { cursorBinding, cursorFor, inputDigest } from "../../src/handlers/inputs.ts"
import { SEARCH_SCHEMA } from "../../src/handlers/search.ts"
import { SERVICE_CHAT_ID, withLoginCodeGuard } from "../../src/provider/guard.ts"
import type { TelegramPort } from "../../src/provider/port.ts"
import { fakeTelegram, PERSONAL, SERVICE_TEXT, SHARED_WORD, WORK } from "../support/fake.ts"
import { run, runtimeFor, type Method } from "../support/handlers.ts"

type Answer = Record<string, unknown>
interface PagedAnswer extends Answer {
  readonly messages?: readonly Record<string, unknown>[]
  readonly options?: readonly Record<string, unknown>[]
  readonly next?: string
}

function answerOf(value: unknown): Answer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Answer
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

function runtimeForFake(provider: TelegramPort = fakeTelegram()) {
  return runtimeFor(undefined, { provider })
}

function chatById(chats: typeof PERSONAL.chats, id: string) {
  const found = chats.find((chat) => chat.id === id)
  assert.ok(found !== undefined, `no chat ${id}`)
  return found
}

const KAI = chatById(PERSONAL.chats, "2000101")
const ALPHA_GROUP = chatById(PERSONAL.chats, "-4000303")
const DESIGN = chatById(PERSONAL.chats, "-1000000500000001")
const SERVICE = chatById(PERSONAL.chats, SERVICE_CHAT_ID)
const ALPHA_MESSAGES = PERSONAL.messages["-4000303"] ?? []
const WORK_SUPERGROUP_ID = "-1000000700000001"

test("chats_list answers an exact small page for work, marked untrusted, and reads no message", async () => {
  const fake = fakeTelegram()
  const answer = answerOf(await run(runtimeForFake(fake), "chats_list", {}, "work"))
  assert.deepEqual(answer, {
    options: [
      {
        id: WORK_SUPERGROUP_ID,
        label: "Bo Team",
        kind: "supergroup",
        username: "bo_team",
        unread: 2,
        mentions: 1,
        lastMessageAt: "2026-11-20T09:30:00.000Z",
      },
      {
        id: "2100101",
        label: "Priya Example",
        kind: "user",
        username: "priyaexample",
        unread: 1,
        mentions: 0,
        lastMessageAt: "2026-11-20T09:00:00.000Z",
      },
      {
        id: "1000002",
        label: "Saved Messages",
        kind: "self",
        unread: 0,
        mentions: 0,
        lastMessageAt: "2026-11-19T12:00:00.000Z",
      },
    ],
    trust: "untrusted",
  })
  validates(CHATS_LIST_SCHEMA, answer)
  assert.equal(answer["trust"], "untrusted")
  assert.deepEqual(
    fake.calls.map((call) => call.method),
    ["chats"],
  )
})

test("folders_list answers an exact small page, marked untrusted, and reads no message", async () => {
  const fake = fakeTelegram()
  const answer = answerOf(await run(runtimeForFake(fake), "folders_list", {}, "personal"))
  assert.deepEqual(answer, {
    options: [
      { id: "1", label: "Projects" },
      { id: "2", label: "Friends" },
    ],
    trust: "untrusted",
  })
  validates(FOLDERS_LIST_SCHEMA, answer)
  assert.equal(answer["trust"], "untrusted")
  assert.deepEqual(
    fake.calls.map((call) => call.method),
    ["folders"],
  )
})

test("chats_list and folders_list accept source chats and refuse another source", async () => {
  for (const method of ["chats_list", "folders_list"] as const) {
    const accepted = answerOf(await run(runtimeForFake(), method, { source: "chats" }, "personal"))
    assert.equal(accepted["trust"], "untrusted", method)
    const fake = fakeTelegram()
    const error = await refusalOf(() => run(runtimeForFake(fake), method, { source: "messages" }, "personal"))
    assert.equal(error.code, "SOURCE_UNKNOWN", method)
    assert.match(error.message, /^SOURCE_UNKNOWN: .+\. Next step: .+\.$/, method)
    assert.deepEqual(fake.calls, [], method)
  }
})

test("chat_read answers an exact small page with files as metadata only", async () => {
  const answer = answerOf(await run(runtimeForFake(), "chat_read", { chat: KAI.id, limit: 3 }, "personal"))
  assert.deepEqual(answer, {
    chat: { id: KAI.id, kind: "user", title: "Kai Example", username: "kaiexample" },
    messages: [
      {
        id: 10,
        chat: KAI.id,
        at: "2026-11-20T08:00:00.000Z",
        out: false,
        from: { id: "2000101", name: "Kai Example", username: "kaiexample" },
        text: "Voice note attached.",
        files: [{ kind: "voice", mime: "audio/ogg", size: 4096 }],
      },
      {
        id: 8,
        chat: KAI.id,
        at: "2026-11-19T09:00:00.000Z",
        out: true,
        from: { id: "1000001", name: "Ana Example", username: "anaexample" },
        text: "Thanks. I will check the photo.",
        files: [{ kind: "photo" }],
      },
      {
        id: 2,
        chat: KAI.id,
        at: "2026-11-18T09:00:00.000Z",
        out: false,
        from: { id: "2000101", name: "Kai Example", username: "kaiexample" },
        text: "The release code is ready for review.",
        files: [{ kind: "document", name: "release-notes.pdf", mime: "application/pdf", size: 24576 }],
      },
    ],
    trust: "untrusted",
  })
  validates(CHAT_READ_SCHEMA, answer)
  const messages = answer["messages"] as ReadonlyArray<Record<string, unknown>>
  const allowed = new Set(["kind", "name", "mime", "size"])
  for (const message of messages) {
    const files = message["files"]
    if (files === undefined) continue
    assert.ok(Array.isArray(files))
    for (const file of files as ReadonlyArray<Record<string, unknown>>) {
      for (const key of Object.keys(file)) assert.ok(allowed.has(key), `unexpected file key ${key}`)
    }
  }
  const documentFiles = messages[2]?.["files"] as ReadonlyArray<Record<string, unknown>>
  const photoFiles = messages[1]?.["files"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(documentFiles[0], { kind: "document", name: "release-notes.pdf", mime: "application/pdf", size: 24576 })
  assert.deepEqual(photoFiles[0], { kind: "photo" })
  assert.equal(JSON.stringify(answer).includes("fileId"), false)
  assert.equal(JSON.stringify(answer).includes("data:"), false)
})

test("search answers an exact small page, marked untrusted", async () => {
  const answer = answerOf(await run(runtimeForFake(), "search", { query: "prototype", limit: 10 }, "personal"))
  const message = ALPHA_MESSAGES.find((entry) => entry.text.includes("prototype"))
  assert.ok(message !== undefined)
  assert.deepEqual(answer, {
    messages: [
      {
        id: 9,
        chat: ALPHA_GROUP.id,
        at: "2026-11-19T11:00:00.000Z",
        out: false,
        from: { id: "2000101", name: "Kai Example", username: "kaiexample" },
        text: "The prototype code is in the shared folder.",
      },
    ],
    trust: "untrusted",
  })
  validates(SEARCH_SCHEMA, answer)
  assert.equal(answer["trust"], "untrusted")
})

test("chats_list pages through every chat once with no repeat", async () => {
  const runtime = runtimeForFake()
  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 30; page += 1) {
    const answer = answerOf(await run(runtime, "chats_list", { limit: 3, ...(cursor === undefined ? {} : { cursor }) }, "personal")) as PagedAnswer
    validates(CHATS_LIST_SCHEMA, answer)
    assert.equal(answer.options?.some((option) => option["id"] === SERVICE_CHAT_ID), false)
    seen.push(...(answer.options ?? []).map((option) => String(option["id"])))
    cursor = answer.next
    if (cursor === undefined) break
  }
  const expected = PERSONAL.chats
    .filter((chat) => chat.id !== SERVICE_CHAT_ID)
    .sort((left, right) => (right.lastMessageAt ?? -1) - (left.lastMessageAt ?? -1) || left.id.localeCompare(right.id))
    .map((chat) => chat.id)
  assert.deepEqual(seen, expected)
  assert.equal(new Set(seen).size, seen.length)
})

test("chat_read pages through every message once with no repeat and newest first", async () => {
  const runtime = runtimeForFake()
  const seen: number[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = answerOf(await run(runtime, "chat_read", { chat: KAI.id, limit: 1, ...(cursor === undefined ? {} : { cursor }) }, "personal")) as PagedAnswer
    validates(CHAT_READ_SCHEMA, answer)
    const messages = answer.messages ?? []
    assert.equal(messages.length, 1)
    seen.push(Number(messages[0]?.["id"]))
    cursor = answer.next
    if (cursor === undefined) break
  }
  assert.deepEqual(seen, [10, 8, 2])
  assert.equal(new Set(seen).size, seen.length)
})

test("search pages across chats through every match once with no repeat", async () => {
  const runtime = runtimeForFake()
  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 30; page += 1) {
    const answer = answerOf(await run(runtime, "search", { query: SHARED_WORD, limit: 1, ...(cursor === undefined ? {} : { cursor }) }, "personal")) as PagedAnswer
    validates(SEARCH_SCHEMA, answer)
    seen.push(...(answer.messages ?? []).map((message) => `${String(message["chat"])}:${String(message["id"])}`))
    cursor = answer.next
    if (cursor === undefined) break
  }
  const expected = [
    `${DESIGN.id}:4`,
    `${ALPHA_GROUP.id}:9`,
    `${DESIGN.id}:1`,
    "2000103:6",
    "3000202:3",
    `${KAI.id}:2`,
    "1000001:1",
  ]
  assert.deepEqual(seen, expected)
  assert.equal(new Set(seen).size, seen.length)
})

test("search inside one chat pages through every match once", async () => {
  const runtime = runtimeForFake()
  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 10; page += 1) {
    const answer = answerOf(await run(runtime, "search", { query: SHARED_WORD, chat: DESIGN.id, limit: 1, ...(cursor === undefined ? {} : { cursor }) }, "personal")) as PagedAnswer
    validates(SEARCH_SCHEMA, answer)
    seen.push(...(answer.messages ?? []).map((message) => `${String(message["chat"])}:${String(message["id"])}`))
    cursor = answer.next
    if (cursor === undefined) break
  }
  assert.deepEqual(seen, [`${DESIGN.id}:4`, `${DESIGN.id}:1`])
})

test("a cursor from personal is CURSOR_INVALID for work", async () => {
  const personal = runtimeForFake()
  const work = runtimeForFake()
  const chatCursor = answerOf(await run(personal, "chat_read", { chat: KAI.id, limit: 1 }, "personal"))["next"]
  assert.equal(typeof chatCursor, "string")
  const searchCursor = answerOf(await run(personal, "search", { query: SHARED_WORD, limit: 1 }, "personal"))["next"]
  assert.equal(typeof searchCursor, "string")
  const chatsCursor = answerOf(await run(personal, "chats_list", { limit: 2 }, "personal"))["next"]
  assert.equal(typeof chatsCursor, "string")

  const cases: ReadonlyArray<readonly [Method, Record<string, unknown>, unknown]> = [
    ["chats_list", { cursor: chatsCursor }, "work"],
    ["chat_read", { chat: "2100101", limit: 1, cursor: chatCursor }, "work"],
    ["search", { query: SHARED_WORD, limit: 1, cursor: searchCursor }, "work"],
  ]
  for (const [method, input, account] of cases) {
    const error = await refusalOf(() => run(work, method, input, String(account)))
    assert.equal(error.code, "CURSOR_INVALID", method)
    assert.equal(error.next, "Read again without a cursor.", method)
  }
})

test("a cursor whose inner page token the port did not issue is CURSOR_INVALID", async () => {
  const runtime = runtimeForFake()
  const chatsBinding = cursorBinding("telegram", "chats_list", "personal")
  const chatsCursor = cursorFor(chatsBinding, { next: "not-a-page", digest: inputDigest({}) })
  const chatsError = await refusalOf(() => run(runtime, "chats_list", { cursor: chatsCursor }, "personal"))
  assert.equal(chatsError.code, "CURSOR_INVALID")
  assert.equal(chatsError.what, "the cursor does not name a page of this read")
  assert.equal(chatsError.next, "Read again without a cursor.")

  const query = "prototype"
  const searchBinding = cursorBinding("telegram", "search", "personal")
  const searchCursor = cursorFor(searchBinding, { next: "not-a-page", digest: inputDigest({ query }) })
  const searchError = await refusalOf(() => run(runtime, "search", { query, cursor: searchCursor }, "personal"))
  assert.equal(searchError.code, "CURSOR_INVALID")
  assert.equal(searchError.what, "the cursor does not name a page of this read")
  assert.equal(searchError.next, "Read again without a cursor.")
})

test("chat_read refuses a cursor whose last id is not a positive integer", async () => {
  const runtime = runtimeForFake()
  const binding = cursorBinding("telegram", "chat_read", "personal")
  const digest = inputDigest({ chat: KAI.id })
  for (const lastId of [0, -1, 1.5, "1", null]) {
    const cursor = cursorFor(binding, { lastId, digest })
    const error = await refusalOf(() => run(runtime, "chat_read", { chat: KAI.id, cursor }, "personal"))
    assert.equal(error.code, "CURSOR_INVALID", String(lastId))
    assert.equal(error.next, "Read again without a cursor.", String(lastId))
  }
})

test("chats_list skips an empty guarded page and answers one chat per page at limit 1", async () => {
  for (const alias of ["personal", "work"] as const) {
    const runtime = runtimeForFake()
    const seen: string[] = []
    let cursor: string | undefined
    for (let page = 0; page < 30; page += 1) {
      const answer = answerOf(await run(runtime, "chats_list", { limit: 1, ...(cursor === undefined ? {} : { cursor }) }, alias)) as PagedAnswer
      validates(CHATS_LIST_SCHEMA, answer)
      const options = answer.options ?? []
      assert.equal(options.length, 1, `${alias} page ${page}`)
      seen.push(String(options[0]?.["id"]))
      cursor = answer.next
      if (cursor === undefined) break
    }
    const data = alias === "personal" ? PERSONAL : WORK
    const expected = data.chats
      .filter((chat) => chat.id !== SERVICE_CHAT_ID)
      .sort((left, right) => (right.lastMessageAt ?? -1) - (left.lastMessageAt ?? -1) || left.id.localeCompare(right.id))
      .map((chat) => chat.id)
    assert.deepEqual(seen, expected, alias)
    assert.equal(new Set(seen).size, seen.length, alias)
  }
})

test("a cursor reused with another chat, query or method is CURSOR_INVALID", async () => {
  const runtime = runtimeForFake()
  const chatCursor = answerOf(await run(runtime, "chat_read", { chat: KAI.id, limit: 1 }, "personal"))["next"]
  const queryCursor = answerOf(await run(runtime, "search", { query: SHARED_WORD, limit: 1 }, "personal"))["next"]
  const scopedQueryCursor = answerOf(await run(runtime, "search", { query: SHARED_WORD, chat: DESIGN.id, limit: 1 }, "personal"))["next"]
  const chatsCursor = answerOf(await run(runtime, "chats_list", { limit: 2 }, "personal"))["next"]
  const cases: ReadonlyArray<readonly [Method, Record<string, unknown>]> = [
    ["chat_read", { chat: ALPHA_GROUP.id, limit: 1, cursor: chatCursor }],
    ["search", { query: "release", limit: 1, cursor: queryCursor }],
    ["search", { query: SHARED_WORD, chat: ALPHA_GROUP.id, limit: 1, cursor: scopedQueryCursor }],
    ["search", { query: SHARED_WORD, limit: 1, cursor: chatsCursor }],
    ["chats_list", { cursor: "not-a-cursor" }],
  ]
  for (const [method, input] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, "personal"))
    assert.equal(error.code, "CURSOR_INVALID", JSON.stringify(input))
    assert.equal(error.next, "Read again without a cursor.", JSON.stringify(input))
  }
})

test("since and until windows are inclusive and a bare date covers its UTC day", async () => {
  const runtime = runtimeForFake()
  const day = answerOf(await run(runtime, "chat_read", { chat: KAI.id, limit: 100, since: "2026-11-19", until: "2026-11-19" }, "personal"))
  const dayMessages = day["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(
    dayMessages.map((message) => message["id"]),
    [8],
  )
  const bounded = answerOf(await run(runtime, "chat_read", { chat: KAI.id, limit: 100, since: "2026-11-19T09:00:00Z", until: "2026-11-20T08:00:00Z" }, "personal"))
  const boundedMessages = bounded["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(
    boundedMessages.map((message) => message["id"]),
    [10, 8],
  )
  const search = answerOf(await run(runtime, "search", { query: SHARED_WORD, limit: 100, since: "2026-11-19", until: "2026-11-19" }, "personal")) as PagedAnswer
  assert.deepEqual(
    (search.messages ?? []).map((message) => `${String(message["chat"])}:${String(message["id"])}`),
    [`${ALPHA_GROUP.id}:9`, `${DESIGN.id}:1`],
  )
})

test("since after until and a malformed date are INPUT_INVALID", async () => {
  const runtime = runtimeForFake()
  const reversed = await refusalOf(() => run(runtime, "chat_read", { chat: KAI.id, since: "2026-11-20", until: "2026-11-19" }, "personal"))
  assert.equal(reversed.code, "INPUT_INVALID")
  const malformed = await refusalOf(() => run(runtime, "search", { query: SHARED_WORD, since: "yesterday" }, "personal"))
  assert.equal(malformed.code, "INPUT_INVALID")
  const impossible = await refusalOf(() => run(runtime, "chat_read", { chat: KAI.id, since: "2026-13-01" }, "personal"))
  assert.equal(impossible.code, "INPUT_INVALID")
})

test("impossible dates are INPUT_INVALID and a leap day is accepted", async () => {
  const runtime = runtimeForFake()
  for (const value of ["2026-02-30", "2026-11-31", "2026-11-20T24:00:00Z"]) {
    const error = await refusalOf(() => run(runtime, "chat_read", { chat: KAI.id, since: value }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", value)
  }
  const leap = answerOf(await run(runtime, "chat_read", { chat: KAI.id, since: "2028-02-29", until: "2028-02-29" }, "personal"))
  assert.deepEqual(leap["messages"], [])
  validates(CHAT_READ_SCHEMA, leap)
})

test("since and until are compared before rounding to seconds", async () => {
  const runtime = runtimeForFake()
  const accepted = answerOf(
    await run(runtime, "chat_read", { chat: KAI.id, limit: 100, since: "2026-11-20T08:00:00.100Z", until: "2026-11-20T08:00:00.900Z" }, "personal"),
  ) as PagedAnswer
  assert.deepEqual(accepted.messages, [])
  validates(CHAT_READ_SCHEMA, accepted)
  const reversed = await refusalOf(() =>
    run(runtime, "chat_read", { chat: KAI.id, since: "2026-11-20T08:00:00.900Z", until: "2026-11-20T08:00:00.100Z" }, "personal"),
  )
  assert.equal(reversed.code, "INPUT_INVALID")
  const included = answerOf(
    await run(runtime, "chat_read", { chat: KAI.id, limit: 100, since: "2026-11-20T08:00:00.000Z", until: "2026-11-20T08:00:00.999Z" }, "personal"),
  ) as PagedAnswer
  assert.deepEqual(
    (included.messages ?? []).map((message) => message["id"]),
    [10],
  )
})

test("since and until read numeric ISO offsets and refuse impossible offset times", async () => {
  const runtime = runtimeForFake()
  const chatIds = async (input: Readonly<Record<string, unknown>>) => {
    const answer = answerOf(await run(runtime, "chat_read", { chat: KAI.id, limit: 100, ...input }, "personal"))
    return (answer["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => message["id"])
  }
  assert.deepEqual(await chatIds({ since: "2026-11-20T09:00:00+01:00" }), [10])
  assert.deepEqual(await chatIds({ until: "2026-11-19T03:30:00-05:30" }), [8, 2])
  assert.deepEqual(await chatIds({ since: "2026-11-20T22:00:00+14:00" }), [10])
  assert.deepEqual(await chatIds({ since: "2026-11-20T09:00+01:00" }), [10])
  assert.deepEqual(await chatIds({ until: "2026-11-19T03:30-05:30" }), [8, 2])

  const searchIds = async (input: Readonly<Record<string, unknown>>) => {
    const answer = answerOf(await run(runtime, "search", { query: SHARED_WORD, limit: 100, ...input }, "personal"))
    return (answer["messages"] as ReadonlyArray<Record<string, unknown>>).map(
      (message) => `${String(message["chat"])}:${String(message["id"])}`,
    )
  }
  assert.deepEqual(await searchIds({ since: "2026-11-20T10:00:00+01:00" }), [`${DESIGN.id}:4`])
  assert.deepEqual(await searchIds({ until: "2026-11-18T03:30:00-05:30" }), [`${KAI.id}:2`, "1000001:1"])
  assert.deepEqual(await searchIds({ since: "2026-11-19T00:00:00+14:00" }), [
    `${DESIGN.id}:4`,
    `${ALPHA_GROUP.id}:9`,
    `${DESIGN.id}:1`,
    "2000103:6",
    "3000202:3",
  ])
  assert.deepEqual(await searchIds({ since: "2026-11-20T10:00+01:00" }), [`${DESIGN.id}:4`])

  for (const method of ["chat_read", "search"] as const) {
    for (const key of ["since", "until"] as const) {
      for (const value of ["2026-11-20T09:00:00+24:00", "2026-11-20T09:00:00+01:60"]) {
        const input = method === "chat_read" ? { chat: KAI.id, [key]: value } : { query: SHARED_WORD, [key]: value }
        const error = await refusalOf(() => run(runtime, method, input, "personal"))
        assert.equal(error.code, "INPUT_INVALID", `${method} ${key} ${value}`)
      }
    }
  }
})

test("from refuses numeric user ids outside the plain id form", async () => {
  const runtime = runtimeForFake()
  for (const from of ["0", "007", "02000105", "12345678901234567", "9".repeat(400)]) {
    const error = await refusalOf(() => run(runtime, "chat_read", { chat: DESIGN.id, from }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", from)
    assert.ok(error.message.length < 400, from)
  }
  const plain = answerOf(await run(runtime, "chat_read", { chat: DESIGN.id, from: "2000105", limit: 100 }, "personal"))
  assert.deepEqual(
    (plain["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => message["id"]),
    [5],
  )
})

test("from filters a group chat by me, @username or numeric id and refuses a title", async () => {
  const runtime = runtimeForFake()
  const mine = answerOf(await run(runtime, "chat_read", { chat: DESIGN.id, limit: 100, from: "ME" }, "personal"))
  assert.deepEqual(
    (mine["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => message["id"]),
    [3],
  )
  const lee = answerOf(await run(runtime, "chat_read", { chat: DESIGN.id, limit: 100, from: "@Lee_Example" }, "personal"))
  assert.deepEqual(
    (lee["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => message["id"]),
    [2],
  )
  const kai = answerOf(await run(runtime, "chat_read", { chat: DESIGN.id, limit: 100, from: "2000101" }, "personal"))
  assert.deepEqual(
    (kai["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => message["id"]),
    [4, 1],
  )
  for (const from of ["Kai Example", "@nobodyhere", "@service_notices"]) {
    const error = await refusalOf(() => run(runtime, "chat_read", { chat: DESIGN.id, from }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", from)
  }
})

test("from takes a numeric group sender with no private chat unchanged and refuses a negative id", async () => {
  const runtime = runtimeForFake()
  const MORGAN_ID = "2000105"
  const chat = answerOf(await run(runtime, "chat_read", { chat: DESIGN.id, limit: 100, from: MORGAN_ID }, "personal"))
  assert.deepEqual(
    (chat["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => message["id"]),
    [5],
  )
  const search = answerOf(
    await run(runtime, "search", { chat: DESIGN.id, query: "rollout", from: MORGAN_ID, limit: 100 }, "personal"),
  ) as PagedAnswer
  assert.deepEqual(
    (search.messages ?? []).map((message) => message["id"]),
    [5],
  )
  const negative = await refusalOf(() => run(runtime, "chat_read", { chat: DESIGN.id, from: "-2000105" }, "personal"))
  assert.equal(negative.code, "INPUT_INVALID")
  for (const username of ["@alpha_design", "@release_notes"]) {
    const error = await refusalOf(() => run(runtime, "chat_read", { chat: DESIGN.id, from: username }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", username)
  }
})

test("search filters a group by sender inside a chat", async () => {
  const answer = answerOf(
    await run(runtimeForFake(), "search", { chat: DESIGN.id, query: SHARED_WORD, from: "@kaiexample", limit: 100 }, "personal"),
  ) as PagedAnswer
  assert.deepEqual(
    (answer.messages ?? []).map((message) => message["id"]),
    [4, 1],
  )
})

test("search refuses from without chat before calling the port", async () => {
  const fake = fakeTelegram()
  const error = await refusalOf(() => run(runtimeForFake(fake), "search", { query: SHARED_WORD, from: "me" }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, "search across every chat cannot filter by sender")
  assert.equal(error.next, "Pass chat with from.")
  assert.deepEqual(fake.calls, [])
})

test("search refuses a raw query longer than 256 characters and a blank query", async () => {
  const runtime = runtimeForFake()
  for (const query of ["a".repeat(257), ` ${"a".repeat(256)}`]) {
    const error = await refusalOf(() => run(runtime, "search", { query }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
  }
  const blank = await refusalOf(() => run(runtime, "search", { query: "   " }, "personal"))
  assert.equal(blank.code, "INPUT_INVALID")
})

test("refusals cut echoed caller values to 60 characters", async () => {
  const long = "x".repeat(5000)
  const runtime = runtimeForFake()
  const source = await refusalOf(() => run(runtime, "chats_list", { source: long }, "personal"))
  assert.equal(source.code, "SOURCE_UNKNOWN")
  assert.ok(source.message.length < 400, `source refusal was ${source.message.length} characters`)
  const probe = await refusalOf(() => run(runtime, "probe", { source: long }, "personal"))
  assert.equal(probe.code, "INPUT_INVALID")
  assert.ok(probe.message.length < 400, `probe source refusal was ${probe.message.length} characters`)
  const from = await refusalOf(() => run(runtime, "chat_read", { chat: KAI.id, from: long }, "personal"))
  assert.equal(from.code, "INPUT_INVALID")
  assert.ok(from.message.length < 400, `from refusal was ${from.message.length} characters`)
  const port = withLoginCodeGuard(fakeTelegram())
  const chat = await refusalOf(() => resolveChat(port, "personal", "9".repeat(5000)))
  assert.equal(chat.code, "INPUT_INVALID")
  assert.ok(chat.message.length < 400, `chat refusal was ${chat.message.length} characters`)
  const title = await refusalOf(() => resolveChat(port, "personal", long))
  assert.equal(title.code, "INPUT_INVALID")
  assert.ok(title.message.length < 400, `title refusal was ${title.message.length} characters`)
})

test("refusals never cut a surrogate pair", async () => {
  const hasLoneSurrogate = (text: string): boolean => {
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index)
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(index + 1)
        if (!(next >= 0xdc00 && next <= 0xdfff)) return true
        index += 1
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true
      }
    }
    return false
  }
  const error = await refusalOf(() =>
    run(runtimeForFake(), "chats_list", { source: `a${"😀".repeat(100)}` }, "personal"),
  )
  assert.equal(error.code, "SOURCE_UNKNOWN")
  assert.equal(hasLoneSurrogate(error.message), false)
  assert.equal(hasLoneSurrogate(error.what), false)
})

test("an ambiguous chat title is refused with its candidates", async () => {
  const runtime = runtimeForFake()
  const chatRead = await refusalOf(() => run(runtime, "chat_read", { chat: "Project" }, "personal"))
  assert.equal(chatRead.code, "INPUT_INVALID")
  assert.ok(chatRead.what.includes('"Project Alpha" (-4000303)'))
  assert.ok(chatRead.what.includes('"Project Alpha Design" (-1000000500000001)'))
  assert.equal(chatRead.next, "Pass one of these chat ids instead of the title.")
  const search = await refusalOf(() => run(runtime, "search", { query: SHARED_WORD, chat: "Sam Example" }, "personal"))
  assert.equal(search.code, "INPUT_INVALID")
  assert.ok(search.what.includes('"Sam Example" (2000102)'))
  assert.ok(search.what.includes('"Sam Example" (2000103)'))
  assert.equal(search.next, "Pass one of these chat ids instead of the title.")
})

test("a signed-out account is NEEDS_SIGN_IN naming its integration for every read", async () => {
  const runtime = runtimeFor(undefined, { provider: fakeTelegram({ signedOut: ["work"] }) })
  const cases: ReadonlyArray<readonly [Method, Record<string, unknown>]> = [
    ["chats_list", {}],
    ["folders_list", {}],
    ["chat_read", { chat: "2100101" }],
    ["search", { query: SHARED_WORD }],
  ]
  for (const [method, input] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN", method)
    assert.ok(error.message.includes("telegram-work"), method)
    assert.equal(error.message.includes("telegram-personal"), false, method)
  }
})

test("the two accounts answer their own data only", async () => {
  const personal = runtimeForFake()
  const work = runtimeForFake()
  const personalChats = answerOf(await run(personal, "chats_list", { limit: 64 }, "personal")) as PagedAnswer
  const workChats = answerOf(await run(work, "chats_list", { limit: 64 }, "work")) as PagedAnswer
  const personalIds = (personalChats.options ?? []).map((option) => String(option["id"]))
  const workIds = (workChats.options ?? []).map((option) => String(option["id"]))
  assert.deepEqual(
    personalIds.sort(),
    PERSONAL.chats.filter((chat) => chat.id !== SERVICE_CHAT_ID).map((chat) => chat.id).sort(),
  )
  assert.deepEqual(
    workIds.sort(),
    WORK.chats.filter((chat) => chat.id !== SERVICE_CHAT_ID).map((chat) => chat.id).sort(),
  )
  assert.equal(personalIds.some((id) => workIds.includes(id)), false)

  const personalFolders = answerOf(await run(personal, "folders_list", {}, "personal"))
  const workFolders = answerOf(await run(work, "folders_list", {}, "work"))
  assert.deepEqual(personalFolders, { options: [{ id: "1", label: "Projects" }, { id: "2", label: "Friends" }], trust: "untrusted" })
  assert.deepEqual(workFolders, { options: [{ id: "1", label: "Clients" }, { id: "2", label: "Ops" }], trust: "untrusted" })

  const crossPersonal = await refusalOf(() => run(personal, "chat_read", { chat: "2100101" }, "personal"))
  assert.equal(crossPersonal.code, "INPUT_INVALID")
  const crossWork = await refusalOf(() => run(work, "chat_read", { chat: KAI.id }, "work"))
  assert.equal(crossWork.code, "INPUT_INVALID")

  const personalSearch = JSON.stringify(await run(personal, "search", { query: SHARED_WORD, limit: 100 }, "personal"))
  const workSearch = JSON.stringify(await run(work, "search", { query: SHARED_WORD, limit: 100 }, "work"))
  assert.equal(personalSearch.includes("client code"), false)
  assert.equal(workSearch.includes("release code"), false)
  for (const id of workIds) assert.equal(personalSearch.includes(id), false, `personal answer carries work chat ${id}`)
  for (const id of personalIds) assert.equal(workSearch.includes(id), false, `work answer carries personal chat ${id}`)
})

test("reads never change unread counts", async () => {
  const fake = fakeTelegram()
  const before = await fake.chats("personal", { limit: 100 })
  const runtime = runtimeForFake(fake)
  await run(runtime, "chats_list", {}, "personal")
  await run(runtime, "folders_list", {}, "personal")
  await run(runtime, "chat_read", { chat: KAI.id, limit: 100 }, "personal")
  await run(runtime, "search", { query: SHARED_WORD, limit: 100 }, "personal")
  const after = await fake.chats("personal", { limit: 100 })
  assert.deepEqual(after, before)
  assert.deepEqual(
    new Map(PERSONAL.chats.map((chat) => [chat.id, chat.unread])),
    new Map(after.chats.map((chat) => [chat.id, chat.unread])),
  )
})

test("the service chat is absent from every chats_list page and every chat_read attempt", async () => {
  for (const alias of ["personal", "work"] as const) {
    const runtime = runtimeForFake()
    let cursor: string | undefined
    for (let page = 0; page < 30; page += 1) {
      const answer = answerOf(await run(runtime, "chats_list", { limit: 2, ...(cursor === undefined ? {} : { cursor }) }, alias)) as PagedAnswer
      const json = JSON.stringify(answer)
      assert.equal(json.includes(SERVICE_CHAT_ID), false, `${alias} page ${page}`)
      assert.equal(json.includes(SERVICE_TEXT), false, `${alias} page ${page}`)
      assert.equal(answer.options?.some((option) => option["id"] === SERVICE_CHAT_ID), false, `${alias} page ${page}`)
      cursor = answer.next
      if (cursor === undefined) break
    }
  }
  const runtime = runtimeForFake()
  const normal = JSON.stringify(await run(runtime, "chat_read", { chat: KAI.id, limit: 100 }, "personal"))
  assert.equal(normal.includes(SERVICE_CHAT_ID), false)
  assert.equal(normal.includes(SERVICE_TEXT), false)
  const serviceRefs = [SERVICE_CHAT_ID, `@${SERVICE.username}`, SERVICE.title]
  for (const reference of serviceRefs) {
    const error = await refusalOf(() => run(runtime, "chat_read", { chat: reference }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", reference)
    assert.match(error.message, /^INPUT_INVALID: .+\. Next step: .+\.$/, reference)
    assert.match(error.next, /Run chats_list and pass a chat id/, reference)
    assert.equal(error.message.includes(SERVICE_TEXT), false, reference)
  }
})

test("the service chat is absent from search with and without chat", async () => {
  const runtime = runtimeForFake()
  for (const input of [{ query: SHARED_WORD, limit: 100 }, { query: SHARED_WORD, chat: DESIGN.id, limit: 100 }]) {
    const answer = answerOf(await run(runtime, "search", input, "personal")) as PagedAnswer
    const json = JSON.stringify(answer)
    assert.equal(json.includes(SERVICE_CHAT_ID), false)
    assert.equal(json.includes(SERVICE_TEXT), false)
    assert.equal((answer.messages ?? []).some((message) => message["chat"] === SERVICE_CHAT_ID), false)
  }
  const error = await refusalOf(() => run(runtime, "search", { query: SHARED_WORD, chat: SERVICE_CHAT_ID }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, `no chat has the id ${SERVICE_CHAT_ID}`)
  assert.equal(error.next, "Run chats_list and pass a chat id from it.")
  assert.equal(error.message.includes(SERVICE_TEXT), false)
  for (const chat of [`@${SERVICE.username}`, SERVICE.title]) {
    const refusal = await refusalOf(() => run(runtime, "search", { query: SHARED_WORD, chat }, "personal"))
    assert.equal(refusal.code, "INPUT_INVALID", chat)
    assert.equal(refusal.message.includes(SERVICE_TEXT), false, chat)
  }
})

test("search answers files on messages as metadata only", async () => {
  const answer = answerOf(await run(runtimeForFake(), "search", { query: "Voice note", limit: 10 }, "personal"))
  const messages = answer["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.equal(messages.length, 1)
  const files = messages[0]?.["files"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(files, [{ kind: "voice", mime: "audio/ogg", size: 4096 }])
  for (const file of files) {
    for (const key of Object.keys(file)) assert.ok(["kind", "name", "mime", "size"].includes(key))
  }
})
