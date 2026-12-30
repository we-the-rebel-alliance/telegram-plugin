import assert from "node:assert/strict"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { CHATS_LIST_SCHEMA } from "../../src/handlers/chats-list.ts"
import { MARK_READ_INPUT, MARK_READ_OUTPUT, MARK_READ_PLAN_ANSWER } from "../../src/handlers/mark-read.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramMessage, TelegramSender } from "../../src/provider/port.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import { fakeTelegram, markReads, PERSONAL, PERSONAL_USER, WORK, WORK_USER, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const SAVED = PERSONAL_USER.id
const WORK_SAVED = WORK_USER.id
const WORK_GROUP = "-1000000700000001"
const READ_ONLY_CHANNEL = "-1000000600000002"
const TEXT = "Friday works for me."
const KAI_SENDER: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
const MARK_READ_SHORTFALL = { what: "Telegram: mark a chat read", fix: "sign_in", signIn: { access: "write" } }
const SEND_SHORTFALL = { what: "Telegram: send a message", fix: "sign_in", signIn: { access: "write" } }
const REPLY_SHORTFALL = { what: "Telegram: reply to a message", fix: "sign_in", signIn: { access: "write" } }
const EDIT_SHORTFALL = { what: "Telegram: edit a message", fix: "sign_in", signIn: { access: "write" } }
const DELETE_SHORTFALL = { what: "Telegram: delete a message", fix: "sign_in", signIn: { access: "write" } }
const DRAFT_SHORTFALL = { what: "Telegram: save a draft", fix: "sign_in", signIn: { access: "write" } }
const NOTE_SHORTFALL = { what: "Telegram: write a note to Saved Messages", fix: "sign_in", signIn: { access: "write" } }
const REACT_SHORTFALL = { what: "Telegram: add or remove a reaction", fix: "sign_in", signIn: { access: "write" } }
const SCHEDULE_SHORTFALL = { what: "Telegram: schedule a message", fix: "sign_in", signIn: { access: "write" } }
const SCHEDULE_CANCEL_SHORTFALL = { what: "Telegram: cancel a scheduled message", fix: "sign_in", signIn: { access: "write" } }
const POLL_SHORTFALL = { what: "Telegram: create a poll", fix: "sign_in", signIn: { access: "write" } }
const INVITE_SHORTFALL = { what: "Telegram: invite a person to a group", fix: "sign_in", signIn: { access: "write" } }
const FORWARD_SHORTFALL = { what: "Telegram: forward a message", fix: "sign_in", signIn: { access: "write" } }
const PIN_SHORTFALL = { what: "Telegram: pin a message", fix: "sign_in", signIn: { access: "write" } }
const UNPIN_SHORTFALL = { what: "Telegram: unpin a message", fix: "sign_in", signIn: { access: "write" } }
const ARCHIVE_SHORTFALL = { what: "Telegram: archive or unarchive a chat", fix: "sign_in", signIn: { access: "write" } }
const POLL_CLOSE_SHORTFALL = { what: "Telegram: close a poll", fix: "sign_in", signIn: { access: "write" } }
const FILE_EXPORT_SHORTFALL = { what: "Telegram: export a file attachment", fix: "sign_in", signIn: { access: "write" } }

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

async function previewMarkRead(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_mark_read", input, account))
  validates(MARK_READ_PLAN_ANSWER, answer)
  validates(MARK_READ_OUTPUT, answer["output"])
  assert.equal("reaches" in answer, false, "a local preview carries no reaches")
  return answer
}

async function commitMarkRead(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_mark_read",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(MARK_READ_OUTPUT, answer)
  return answer
}

function withoutSignal(calls: readonly TelegramCall[]) {
  return calls.map((call) => ({ method: call.method, alias: call.alias, input: call.input }))
}

function withoutKey(record: Answer, key: string): Answer {
  const copy: Answer = {}
  for (const [name, value] of Object.entries(record)) if (name !== key) copy[name] = value
  return copy
}

function withMessage(base: FakeAccountData, chatId: string, entry: TelegramMessage): FakeAccountData {
  return { ...base, messages: { ...base.messages, [chatId]: [...(base.messages[chatId] ?? []), entry] } }
}

test("the mark read action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.mark-read")
  assert.ok(action !== undefined, "telegram.mark-read is declared")
  assert.deepEqual(action.input, MARK_READ_INPUT)
  assert.deepEqual(action.output, MARK_READ_OUTPUT)
  assert.equal(action.title, "Mark a chat read")
  assert.deepEqual(action.effects, ["local"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_mark_read")
  assert.equal(action.commit, "commit_mark_read")
})

test("plan_mark_read answers the whole preview for a private chat by id and @username, a group, a supergroup and Saved Messages", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const privateExpected = {
    method: "commit_mark_read",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      up_to: 10,
      unread: 2,
      trust: "untrusted",
    },
    changes: [
      "Mark the chat Kai Example (@kaiexample) read up to its message 10, as the account's own Telegram user Ana Example. It showed 2 unread at the preview.",
      "Messages that arrive after the preview stay unread. The people who sent the messages may see that they were read.",
    ],
    cost: "Marking read is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewMarkRead(runtime, { chat: KAI }), privateExpected)
  assert.deepEqual(await previewMarkRead(runtime, { chat: "  @KaIeXaMpLe  " }), privateExpected)
  assert.deepEqual(await previewMarkRead(runtime, { chat: ALPHA_GROUP }), {
    method: "commit_mark_read",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      up_to: 9,
      unread: 1,
      trust: "untrusted",
    },
    changes: [
      "Mark the chat Project Alpha (group, 3 members) read up to its message 9, as the account's own Telegram user Ana Example. It showed 1 unread at the preview.",
      "Messages that arrive after the preview stay unread. The people who sent the messages may see that they were read.",
    ],
    cost: "Marking read is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewMarkRead(runtime, { chat: DESIGN }), {
    method: "commit_mark_read",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      up_to: 5,
      unread: 1,
      trust: "untrusted",
    },
    changes: [
      "Mark the chat Project Alpha Design (group, 12 members) read up to its message 5, as the account's own Telegram user Ana Example. It showed 1 unread at the preview.",
      "Messages that arrive after the preview stay unread. The people who sent the messages may see that they were read.",
    ],
    cost: "Marking read is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewMarkRead(runtime, { chat: SAVED }), {
    method: "commit_mark_read",
    output: {
      account: "personal",
      chat_id: SAVED,
      chat: "Saved Messages",
      up_to: 1,
      unread: 0,
      trust: "untrusted",
    },
    changes: [
      "Mark the chat Saved Messages read up to its message 1, as the account's own Telegram user Ana Example. It showed 0 unread at the preview.",
      "Messages that arrive after the preview stay unread. The people who sent the messages may see that they were read.",
    ],
    cost: "Marking read is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewMarkRead(runtime, { chat: WORK_SAVED }, "work"), {
    method: "commit_mark_read",
    output: {
      account: "work",
      chat_id: WORK_SAVED,
      chat: "Saved Messages",
      up_to: 1,
      unread: 0,
      trust: "untrusted",
    },
    changes: [
      "Mark the chat Saved Messages read up to its message 1, as the account's own Telegram user Bo Example. It showed 0 unread at the preview.",
      "Messages that arrive after the preview stay unread. The people who sent the messages may see that they were read.",
    ],
    cost: "Marking read is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: WORK_USER.id,
  })
  assert.equal(markReads(fake).length, 0, "the preview marks nothing read")
})

test("after any number of mark read previews the fake received no markRead call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  for (let index = 0; index < 4; index += 1) await previewMarkRead(runtime, { chat: KAI })
  assert.equal(markReads(fake).length, 0)
})

test("commit_mark_read marks the pinned message id once, updates chats_list unread and leaves mentions", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewMarkRead(runtime, { chat: KAI })
    const receipt = await commitMarkRead(runtime, planned, "personal")
    assert.deepEqual(receipt, {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      up_to: 10,
      unread: 2,
      marked_read: true,
      trust: "untrusted",
    })
    assert.deepEqual(withoutSignal(markReads(fake)), [
      { method: "markRead", alias: "personal", input: { chat: KAI, maxId: 10 } },
    ])
    const list = answerOf(await run(runtime, "chats_list", { limit: 64 }, "personal"))
    validates(CHATS_LIST_SCHEMA, list)
    const options = list["options"] as ReadonlyArray<Record<string, unknown>>
    assert.equal(options.find((entry) => entry["id"] === KAI)?.["unread"], 0)
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewMarkRead(runtime, { chat: WORK_GROUP }, "work")
    await commitMarkRead(runtime, planned, "work")
    const chat = await fake.chat("work", { id: WORK_GROUP })
    assert.equal(chat?.unread, 0)
    assert.equal(chat?.mentions, 1, "unread mentions stay as they are")
  }
})

test("a message that arrives after the preview stays unread when the commit marks up to the pinned id", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewMarkRead(runtime, { chat: KAI })
  assert.equal((planned["output"] as Answer)["up_to"], 10)
  fake.arrive("personal", { chatId: KAI, from: KAI_SENDER, text: "After the preview." })
  await commitMarkRead(runtime, planned, "personal")
  const list = answerOf(await run(runtime, "chats_list", { limit: 64 }, "personal"))
  validates(CHATS_LIST_SCHEMA, list)
  const options = list["options"] as ReadonlyArray<Record<string, unknown>>
  assert.equal(options.find((entry) => entry["id"] === KAI)?.["unread"], 1)
})

test("plan_mark_read refuses a title, me, unknown chats, bad keys, service chat and a chat with no messages", async () => {
  const readRuntime = runtimeFor()
  const read = answerOf(await run(readRuntime, "chat_read", { chat: "Kai Example", limit: 1 }, "personal"))
  assert.equal((read["messages"] as readonly unknown[]).length, 1, "chat_read matches the title")

  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { chat: "Kai Example" }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["me", { chat: "me" }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["unknown chat", { chat: "4040404" }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown username", { chat: "@nobodyhere" }, "INPUT_INVALID", "no chat has the username @nobodyhere", "Run chats_list and pass a chat id or @username from it."],
    ["missing chat", {}, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["wrong chat type", { chat: 5 }, "INPUT_INVALID", '"chat" must be text', "Pass only the input the method's schema describes."],
    ["chat too long", { chat: "a".repeat(35) }, "INPUT_INVALID", '"chat" must be 1 to 34 characters', "Pass only the input the method's schema describes."],
    ["extra key", { chat: KAI, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_mark_read', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_mark_read", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(markReads(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor()
  const serviceId = await refusalOf(() => run(runtime, "plan_mark_read", { chat: SERVICE_CHAT_ID }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_mark_read", { chat: "4040404" }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_mark_read", { chat: `@${service.username}` }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_mark_read", { chat: "@nobodyhere" }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )

  {
    const fake = fakeTelegram()
    const empty = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(empty, "plan_mark_read", { chat: READ_ONLY_CHANNEL }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the chat ${READ_ONLY_CHANNEL} has no message to mark read`)
    assert.equal(error.next, "Nothing needs doing.")
    assert.equal(markReads(fake).length, 0)
  }
})

test("mark read allows a chat with canSend false, and the commit marks it read", async () => {
  const entry: TelegramMessage = {
    chatId: READ_ONLY_CHANNEL,
    id: 1,
    date: 1795170000,
    out: false,
    from: KAI_SENDER,
    text: "A post in the announcements channel.",
    mentioned: false,
    files: [],
  }
  const data = withMessage(PERSONAL, READ_ONLY_CHANNEL, entry)
  const fake = fakeTelegram({ data: { personal: data } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewMarkRead(runtime, { chat: READ_ONLY_CHANNEL })
  assert.equal((planned["output"] as Answer)["up_to"], 1)
  await commitMarkRead(runtime, planned)
  assert.deepEqual(withoutSignal(markReads(fake)), [
    { method: "markRead", alias: "personal", input: { chat: READ_ONLY_CHANNEL, maxId: 1 } },
  ])
})

test("changed is emitted with reason mark_read for a group, both capabilities for a private chat and chats only for Saved Messages", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewMarkRead(runtime, { chat: ALPHA_GROUP })
    const { bus, emitted } = recordingBus()
    await commitMarkRead(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "mark_read" } },
    ])
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewMarkRead(runtime, { chat: KAI })
    const { bus, emitted } = recordingBus()
    await commitMarkRead(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "mark_read" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "mark_read" } },
    ])
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewMarkRead(runtime, { chat: SAVED })
    const { bus, emitted } = recordingBus()
    await commitMarkRead(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "mark_read" } },
    ])
  }
})

test("commit_mark_read refuses a plan that is not a plan_mark_read answer", async () => {
  const baseRuntime = runtimeFor()
  const planned = await previewMarkRead(baseRuntime, { chat: KAI })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: TEXT }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["a plan_send answer", sendPreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a title as chat_id", { ...planned, output: { ...output, chat_id: "Kai Example" } }],
    ["a chat_id with a leading zero", { ...planned, output: { ...output, chat_id: "02000101" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(201) } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
    ["a missing up_to", { ...planned, output: withoutKey(output, "up_to") }],
    ["up_to zero", { ...planned, output: { ...output, up_to: 0 } }],
    ["up_to fraction", { ...planned, output: { ...output, up_to: 1.5 } }],
    ["up_to too large", { ...planned, output: { ...output, up_to: 2147483648 } }],
    ["up_to string", { ...planned, output: { ...output, up_to: "10" } }],
    ["unread negative", { ...planned, output: { ...output, unread: -1 } }],
    ["unread fraction", { ...planned, output: { ...output, unread: 1.5 } }],
    ["unread string", { ...planned, output: { ...output, unread: "2" } }],
    ["a wrong trust", { ...planned, trust: "trusted" }],
    ["a wrong output trust", { ...planned, output: { ...output, trust: "trusted" } }],
    ["a bad user", { ...planned, user: "nobody" }],
  ]
  for (const [name, value] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_mark_read",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_mark_read answered", name)
    assert.equal(error.next, "Plan it again, then commit the new planId.", name)
    assert.equal(markReads(fake).length, 0, name)
  }
})

test("a signed-in user that changed between mark read plan and commit is ACCOUNT_MISMATCH", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewMarkRead(plannedRuntime, { chat: WORK_GROUP }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_mark_read", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the mark read was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan it again from the account that should do it.")
  assert.equal(markReads(changedFake).length, 0)
})

test("a Read-only account refuses mark read plan and commit with SCOPE_MISSING, while the other alias still marks read, and status lists twelve shortfalls", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_mark_read", { chat: WORK_GROUP }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot mark a chat read')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, MARK_READ_SHORTFALL)
  assert.equal(markReads(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewMarkRead(writeRuntime, { chat: WORK_GROUP }, "work")
  const commitError = await refusalOf(() =>
    run(readRuntime, "commit_mark_read", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, MARK_READ_SHORTFALL)
  assert.equal(markReads(fake).length, 0)

  const personal = await previewMarkRead(readRuntime, { chat: KAI }, "personal")
  const receipt = await commitMarkRead(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(markReads(fake)), [
    { method: "markRead", alias: "personal", input: { chat: KAI, maxId: 10 } },
  ])

  const status = answerOf(await run(readRuntime, "status", {}))
  validates(STATUS_SCHEMA, status)
  const accounts = status["accounts"] as ReadonlyArray<Record<string, unknown>>
  const work = accounts.find((entry) => entry["alias"] === "work")
  assert.ok(work !== undefined)
  assert.deepEqual(work["shortfalls"], [
    SEND_SHORTFALL,
    REPLY_SHORTFALL,
    EDIT_SHORTFALL,
    DELETE_SHORTFALL,
    MARK_READ_SHORTFALL,
    DRAFT_SHORTFALL,
    NOTE_SHORTFALL,
    REACT_SHORTFALL,
    SCHEDULE_SHORTFALL,
    SCHEDULE_CANCEL_SHORTFALL,
    POLL_SHORTFALL,
    INVITE_SHORTFALL,
    FORWARD_SHORTFALL,
    PIN_SHORTFALL,
    UNPIN_SHORTFALL,
    ARCHIVE_SHORTFALL,
    POLL_CLOSE_SHORTFALL,
    FILE_EXPORT_SHORTFALL,
  ])
})

test("a mark read wait from Telegram becomes RATE_LIMITED with its retry time, one call and no changed emission", async () => {
  const fake = fakeTelegram({ markReadFailures: { personal: mustWait(30) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewMarkRead(runtime, { chat: KAI })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitMarkRead(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(markReads(fake).length, 1)
  assert.deepEqual(markReads(fake)[0]?.input, { chat: KAI, maxId: 10 })
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at mark read plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_mark_read", { chat: WORK_GROUP }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(markReads(fake).length, 0)
})
