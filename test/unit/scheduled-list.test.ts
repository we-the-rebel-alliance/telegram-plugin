import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { SCHEDULED_LIST_SCHEMA } from "../../src/handlers/scheduled-list.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramPort, TelegramScheduled, TelegramSender } from "../../src/provider/port.ts"
import { fakeTelegram, PERSONAL, PERSONAL_USER, type FakeAccountData } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const SAVED = PERSONAL_USER.id
const ANA_SENDER: TelegramSender = {
  id: PERSONAL_USER.id,
  name: PERSONAL_USER.name,
  ...(PERSONAL_USER.username === undefined ? {} : { username: PERSONAL_USER.username }),
}
const KAI_SENDER: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }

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

function entry(
  id: number,
  sendAt: number,
  text: string,
  extra: { readonly out?: boolean; readonly from?: TelegramSender; readonly files?: TelegramScheduled["files"] } = {},
): TelegramScheduled {
  return {
    chatId: KAI,
    id,
    sendAt,
    out: extra.out ?? true,
    ...(extra.from === undefined ? {} : { from: extra.from }),
    text,
    files: extra.files ?? [],
  }
}

function withScheduled(base: FakeAccountData, queues: Readonly<Record<string, readonly TelegramScheduled[]>>): FakeAccountData {
  return { ...base, scheduled: { ...(base.scheduled ?? {}), ...queues } }
}

async function list(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "scheduled_list", input, account))
  validates(SCHEDULED_LIST_SCHEMA, answer)
  return answer
}

const READ_METHODS = new Set(["user", "chats", "chat", "history", "newer", "message", "search", "thread", "mentions", "folders", "folderChats", "scheduled", "watch"])

test("scheduled_list answers an empty queue and marks nothing read", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const before = await fake.chat("personal", { id: KAI })
  const answer = await list(runtime, { chat: KAI })
  assert.deepEqual(answer, {
    chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
    scheduled: [],
    trust: "untrusted",
  })
  const after = await fake.chat("personal", { id: KAI })
  assert.equal(after?.unread, before?.unread)
  assert.equal(after?.mentions, before?.mentions)
  assert.equal(fake.calls.some((call) => call.method === "markRead"), false)
  assert.ok(fake.calls.every((call) => READ_METHODS.has(call.method)), "the list made no write call")
  assert.ok(fake.calls.some((call) => call.method === "scheduled"))
})

test("scheduled_list answers three out of order entries soonest first with its whole answer pinned", async () => {
  const queue = [
    entry(3, 1_800_000_300, "Later message.", { from: ANA_SENDER }),
    entry(1, 1_800_000_200, "Earlier from Kai.", { out: false, from: KAI_SENDER }),
    entry(2, 1_800_000_200, "Earlier mine.", { from: ANA_SENDER }),
  ]
  const port: TelegramPort = {
    ...fakeTelegram(),
    async scheduled() {
      return queue
    },
  }
  const runtime = runtimeFor(undefined, { provider: port })
  assert.deepEqual(await list(runtime, { chat: KAI }), {
    chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
    scheduled: [
      {
        id: 1,
        send_at: new Date(1_800_000_200_000).toISOString(),
        mine: false,
        text: "Earlier from Kai.",
      },
      {
        id: 2,
        send_at: new Date(1_800_000_200_000).toISOString(),
        mine: true,
        text: "Earlier mine.",
      },
      {
        id: 3,
        send_at: new Date(1_800_000_300_000).toISOString(),
        mine: true,
        text: "Later message.",
      },
    ],
    trust: "untrusted",
  })
})

test("scheduled_list sorts by the floored send second then the id", async () => {
  const queue = [
    entry(1, 1_800_000_200.9, "Fraction later."),
    entry(2, 1_800_000_200.1, "Fraction earlier."),
  ]
  const port: TelegramPort = {
    ...fakeTelegram(),
    async scheduled() {
      return queue
    },
  }
  const runtime = runtimeFor(undefined, { provider: port })
  const answer = await list(runtime, { chat: KAI })
  const scheduled = answer["scheduled"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(
    scheduled.map((item) => item["id"]),
    [1, 2],
  )
  assert.equal(scheduled[0]?.["send_at"], new Date(1_800_000_200_000).toISOString())
})

test("scheduled_list floors a fractional port time and refuses a time a date cannot hold", async () => {
  const port: TelegramPort = {
    ...fakeTelegram(),
    async scheduled() {
      return [entry(1, 1_800_000_200.9, "Fraction.")]
    },
  }
  const runtime = runtimeFor(undefined, { provider: port })
  const answer = await list(runtime, { chat: KAI })
  assert.equal(
    (answer["scheduled"] as ReadonlyArray<Record<string, unknown>>)[0]?.["send_at"],
    new Date(1_800_000_200_000).toISOString(),
  )
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -1, 8_640_000_000_001, "1800000200" as unknown as number]) {
    const badPort: TelegramPort = {
      ...fakeTelegram(),
      async scheduled() {
        return [entry(1, bad, "Bad time.")]
      },
    }
    const error = await refusalOf(() => run(runtimeFor(undefined, { provider: badPort }), "scheduled_list", { chat: KAI }, "personal"))
    assert.equal(error.code, "SCHEMA_VIOLATION", String(bad))
    assert.equal(error.what, "Telegram answered a time this plugin cannot read", String(bad))
    assert.equal(error.next, "Try again later, and tell the person if it repeats.", String(bad))
  }
})

test("scheduled_list marks mine only when out is true and the sender is the signed-in user", async () => {
  const queues = {
    [KAI]: [
      entry(4, 1_800_000_100, "Another sender.", { out: true, from: KAI_SENDER }),
      entry(5, 1_800_000_200, "Incoming from me.", { out: false, from: ANA_SENDER }),
      entry(6, 1_800_000_300, "No sender.", { out: true }),
      entry(7, 1_800_000_400, "Mine.", { out: true, from: ANA_SENDER }),
    ],
  }
  const fake = fakeTelegram({ data: { personal: withScheduled(PERSONAL, queues) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const answer = await list(runtime, { chat: KAI })
  const scheduled = answer["scheduled"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(
    scheduled.map((item) => [item["id"], item["mine"]]),
    [
      [4, false],
      [5, false],
      [6, false],
      [7, true],
    ],
  )
})

test("scheduled_list shows files for an entry that carries them, in the same shape messageOf gives files", async () => {
  const queues = {
    [KAI]: [
      entry(8, 1_800_000_500, "With files.", {
        files: [
          { kind: "document", name: " notes.pdf ", mime: " application/pdf ", size: 2048 },
          { kind: "photo" },
        ],
      }),
    ],
  }
  const fake = fakeTelegram({ data: { personal: withScheduled(PERSONAL, queues) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const answer = await list(runtime, { chat: KAI })
  const scheduled = answer["scheduled"] as ReadonlyArray<Record<string, unknown>>
  assert.deepEqual(scheduled[0]?.["files"], [
    { kind: "document", name: "notes.pdf", mime: "application/pdf", size: 2048 },
    { kind: "photo" },
  ])
  assert.equal("files" in (scheduled[0] ?? {}), true)
})

test("scheduled_list resolves a chat by id, @username in any case, title and me", async () => {
  const savedEntry: TelegramScheduled = {
    chatId: SAVED,
    id: 1,
    sendAt: 1_800_000_600,
    out: true,
    from: ANA_SENDER,
    text: "Remember this.",
    files: [],
  }
  const queues = { [KAI]: [entry(1, 1_800_000_200, "Kai queue.")], [SAVED]: [savedEntry] }
  const fake = fakeTelegram({ data: { personal: withScheduled(PERSONAL, queues) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const byId = await list(runtime, { chat: KAI })
  assert.deepEqual(await list(runtime, { chat: "  @KaIeXaMpLe  " }), byId)
  assert.deepEqual(await list(runtime, { chat: "Kai Example" }), byId)
  assert.deepEqual(await list(runtime, { chat: "me" }), {
    chat: { id: SAVED, kind: "self", title: "Saved Messages" },
    scheduled: [
      {
        id: 1,
        send_at: new Date(1_800_000_600_000).toISOString(),
        mine: true,
        text: "Remember this.",
      },
    ],
    trust: "untrusted",
  })
})

test("scheduled_list refuses an unknown chat, and the service chat by id, username and title as an unknown chat, without calling scheduled", async () => {
  const service = PERSONAL.chats.find((chat) => chat.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor(undefined, { provider: fakeTelegram() })
  const unknownId = await refusalOf(() => run(runtime, "scheduled_list", { chat: "4040404" }, "personal"))
  assert.equal(unknownId.code, "INPUT_INVALID")
  assert.equal(unknownId.what, "no chat has the id 4040404")
  assert.equal(unknownId.next, "Run chats_list and pass a chat id from it.")
  const unknownName = await refusalOf(() => run(runtime, "scheduled_list", { chat: "@nobodyhere" }, "personal"))
  assert.equal(unknownName.code, "INPUT_INVALID")
  assert.equal(unknownName.what, "no chat has the username @nobodyhere")
  assert.equal(unknownName.next, "Run chats_list and pass a chat id or @username from it.")

  for (const chat of ["4040404", SERVICE_CHAT_ID]) {
    const fake = fakeTelegram()
    const refusal = await refusalOf(() => run(runtimeFor(undefined, { provider: fake }), "scheduled_list", { chat }, "personal"))
    assert.equal(refusal.code, "INPUT_INVALID", chat)
    assert.equal(fake.calls.some((call) => call.method === "scheduled"), false, chat)
  }
  {
    const fake = fakeTelegram()
    const refusal = await refusalOf(() =>
      run(runtimeFor(undefined, { provider: fake }), "scheduled_list", { chat: `@${service.username}` }, "personal"),
    )
    assert.equal(refusal.code, "INPUT_INVALID")
    assert.equal(
      refusal.message.replaceAll(String(service.username), "<name>"),
      unknownName.message.replaceAll("nobodyhere", "<name>"),
    )
    assert.equal(fake.calls.some((call) => call.method === "scheduled"), false)
  }
  {
    const fake = fakeTelegram()
    const refusal = await refusalOf(() =>
      run(runtimeFor(undefined, { provider: fake }), "scheduled_list", { chat: service.title }, "personal"),
    )
    const unknownTitle = await refusalOf(() =>
      run(runtimeFor(undefined, { provider: fakeTelegram() }), "scheduled_list", { chat: "No Such Title" }, "personal"),
    )
    assert.equal(refusal.code, "INPUT_INVALID")
    assert.equal(
      refusal.what.replaceAll(service.title, "<title>"),
      unknownTitle.what.replaceAll("No Such Title", "<title>"),
    )
    assert.equal(fake.calls.some((call) => call.method === "scheduled"), false)
  }
})

test("a signed-out account is NEEDS_SIGN_IN at scheduled_list", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "scheduled_list", { chat: "-1000000700000001" }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(fake.calls.some((call) => call.method === "scheduled"), false)
})

test("scheduled_list refuses an extra key and works for a Read-only account", async () => {
  const runtime = runtimeFor({ accounts: { personal: { access: "read" } } }, { provider: fakeTelegram() })
  const error = await refusalOf(() => run(runtime, "scheduled_list", { chat: KAI, note: "extra" }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, '"note" is not an input of scheduled_list')
  assert.equal(error.next, "Pass only the input the method's schema describes.")
  const answer = await list(runtime, { chat: KAI }, "personal")
  assert.deepEqual(answer["scheduled"], [])
})
