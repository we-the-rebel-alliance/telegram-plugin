import assert from "node:assert/strict"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { DELETE_INPUT, DELETE_OUTPUT, DELETE_PLAN_ANSWER } from "../../src/handlers/delete.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramFile, TelegramMessage, TelegramSender } from "../../src/provider/port.ts"
import { cannotChange, mustWait } from "../../src/provider/telegram.ts"
import { edits, fakeTelegram, PERSONAL, PERSONAL_USER, removals, WORK, WORK_USER, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const SAVED = PERSONAL_USER.id
const WORK_SAVED = WORK_USER.id
const READ_ONLY_CHANNEL = "-1000000600000002"
const SHARED_GROUP = "-4000700"
const TEXT = "Friday works for me."
const DELETE_SHORTFALL = { what: "Telegram: delete a message", fix: "sign_in", signIn: { access: "write" } }
const SEND_SHORTFALL = { what: "Telegram: send a message", fix: "sign_in", signIn: { access: "write" } }
const REPLY_SHORTFALL = { what: "Telegram: reply to a message", fix: "sign_in", signIn: { access: "write" } }
const EDIT_SHORTFALL = { what: "Telegram: edit a message", fix: "sign_in", signIn: { access: "write" } }
const MARK_READ_SHORTFALL = { what: "Telegram: mark a chat read", fix: "sign_in", signIn: { access: "write" } }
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
const KAI_SENDER: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
const ANA_SENDER: TelegramSender = {
  id: PERSONAL_USER.id,
  name: PERSONAL_USER.name,
  ...(PERSONAL_USER.username === undefined ? {} : { username: PERSONAL_USER.username }),
}
const BO_SENDER: TelegramSender = {
  id: WORK_USER.id,
  name: WORK_USER.name,
  ...(WORK_USER.username === undefined ? {} : { username: WORK_USER.username }),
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

async function previewDelete(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_delete", input, account))
  validates(DELETE_PLAN_ANSWER, answer)
  validates(DELETE_OUTPUT, answer["output"])
  return answer
}

async function commitDelete(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_delete",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(DELETE_OUTPUT, answer)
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

function madeMessage(
  chatId: string,
  id: number,
  date: number,
  text: string,
  extra: { readonly out?: boolean; readonly from?: TelegramSender; readonly files?: readonly TelegramFile[] } = {},
): TelegramMessage {
  return {
    chatId,
    id,
    date,
    out: extra.out ?? true,
    ...(extra.from === undefined ? {} : { from: extra.from }),
    text,
    mentioned: false,
    files: extra.files ?? [],
  }
}

function ownMessageOf(chatId: string, id: number, date: number, text: string): TelegramMessage {
  return madeMessage(chatId, id, date, text, { out: true, from: ANA_SENDER })
}

function withMessage(base: FakeAccountData, chatId: string, entry: TelegramMessage): FakeAccountData {
  return {
    ...base,
    messages: { ...base.messages, [chatId]: [...(base.messages[chatId] ?? []), entry] },
  }
}

function replacingMessage(base: FakeAccountData, chatId: string, entry: TelegramMessage): FakeAccountData {
  return {
    ...base,
    messages: {
      ...base.messages,
      [chatId]: (base.messages[chatId] ?? []).map((old) => (old.id === entry.id ? entry : old)),
    },
  }
}

const PERSONAL_OWN = withMessage(
  withMessage(PERSONAL, KAI, ownMessageOf(KAI, 20, 1795170000, "Own private message.")),
  ALPHA_GROUP,
  ownMessageOf(ALPHA_GROUP, 30, 1795170001, "Own group message."),
)

function runtimeWithPersonal(data: FakeAccountData = PERSONAL_OWN, options: { readonly removeFailures?: Readonly<Record<string, Error>> } = {}) {
  const fake = fakeTelegram({ data: { personal: data }, ...options })
  return { fake, runtime: runtimeFor(undefined, { provider: fake }) }
}

test("the delete action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.delete")
  assert.ok(action !== undefined, "telegram.delete is declared")
  assert.deepEqual(action.input, DELETE_INPUT)
  assert.deepEqual(action.output, DELETE_OUTPUT)
  assert.equal(action.title, "Delete a message")
  assert.deepEqual(action.effects, ["notify","irreversible"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_delete")
  assert.equal(action.commit, "commit_delete")
  const input = DELETE_INPUT["properties"] as Record<string, Record<string, unknown>>
  const output = DELETE_OUTPUT["properties"] as Record<string, Record<string, unknown>>
  assert.equal(input["message"]?.["minimum"], 1)
  assert.equal(input["message"]?.["maximum"], 2147483647)
  assert.equal(output["files"]?.["minimum"], 0)
  assert.equal(output["message_id"]?.["minimum"], 1)
  assert.equal(output["message_id"]?.["maximum"], 2147483647)
  assert.equal(output["text"]?.["maxLength"], undefined)
})

test("plan_delete answers the whole preview for an own message in a private chat by id and @username, a group and a supergroup", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  const privateExpected = {
    method: "commit_delete",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 20,
      text: "Own private message.",
      files: 0,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      "Delete the account's own message 20 in Kai Example (@kaiexample), as the account's own Telegram user Ana Example.",
      "It is deleted for everyone in the chat and cannot be restored. Anyone who already read it may remember it.",
    ],
    cost: "Deleting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewDelete(runtime, { chat: KAI, message: 20 }), privateExpected)
  assert.deepEqual(await previewDelete(runtime, { chat: "  @KaIeXaMpLe  ", message: 20 }), privateExpected)
  assert.deepEqual(await previewDelete(runtime, { chat: ALPHA_GROUP, message: 30 }), {
    method: "commit_delete",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      message_id: 30,
      text: "Own group message.",
      files: 0,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" }],
    changes: [
      "Delete the account's own message 30 in Project Alpha (group, 3 members), as the account's own Telegram user Ana Example.",
      "It is deleted for everyone in the chat and cannot be restored. Anyone who already read it may remember it.",
    ],
    cost: "Deleting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewDelete(runtime, { chat: DESIGN, message: 3 }), {
    method: "commit_delete",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      message_id: 3,
      text: "Looks good to me.",
      files: 0,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${DESIGN}`, label: "Project Alpha Design (group, 12 members)" }],
    changes: [
      "Delete the account's own message 3 in Project Alpha Design (group, 12 members), as the account's own Telegram user Ana Example.",
      "It is deleted for everyone in the chat and cannot be restored. Anyone who already read it may remember it.",
    ],
    cost: "Deleting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal(removals(fake).length, 0, "the preview deletes nothing")
})

test("after any number of delete previews the fake received no remove call", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  for (let index = 0; index < 4; index += 1) await previewDelete(runtime, { chat: KAI, message: 20 })
  assert.equal(removals(fake).length, 0)
  assert.equal(edits(fake).length, 0)
})

test("someone else's message is refused at delete plan time in a private chat and a group, and nothing changes", async () => {
  const cases: ReadonlyArray<readonly [string, FakeAccountData, string, number]> = [
    ["private", PERSONAL, KAI, 2],
    ["group", PERSONAL, ALPHA_GROUP, 4],
    ["out true from another user", withMessage(PERSONAL, KAI, madeMessage(KAI, 21, 1795170000, "Not mine.", { out: true, from: KAI_SENDER })), KAI, 21],
    ["out true without a sender", withMessage(PERSONAL, KAI, madeMessage(KAI, 22, 1795170000, "No sender.", { out: true })), KAI, 22],
    ["out false from the account user", withMessage(PERSONAL, KAI, madeMessage(KAI, 23, 1795170000, "Mine but incoming.", { out: false, from: ANA_SENDER })), KAI, 23],
  ]
  for (const [name, data, chat, message] of cases) {
    const { fake, runtime } = runtimeWithPersonal(data)
    const before = await fake.message("personal", { chat, id: message })
    const error = await refusalOf(() => run(runtime, "plan_delete", { chat, message }, "personal"))
    assert.equal(error.code, "PERMISSION_DENIED", name)
    assert.equal(
      error.what,
      `the message ${message} in the chat ${chat} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
      name,
    )
    assert.equal(error.next, "Ask its sender to change it, or let the person do it in Telegram.", name)
    assert.equal(removals(fake).length, 0, name)
    assert.deepEqual(await fake.message("personal", { chat, id: message }), before, name)
  }
})

test("plan_delete refuses a title, me, unknown chats, missing messages, bad ids, service chat and bad keys with nothing removed", async () => {
  const readRuntime = runtimeFor()
  const read = answerOf(await run(readRuntime, "chat_read", { chat: "Kai Example", limit: 1 }, "personal"))
  assert.equal((read["messages"] as readonly unknown[]).length, 1, "chat_read matches the title")

  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { chat: "Kai Example", message: 2 }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["me", { chat: "me", message: 2 }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["unknown chat", { chat: "4040404", message: 1 }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown username", { chat: "@nobodyhere", message: 1 }, "INPUT_INVALID", "no chat has the username @nobodyhere", "Run chats_list and pass a chat id or @username from it."],
    ["missing message", { chat: KAI, message: 999 }, "INPUT_INVALID", `the chat ${KAI} has no message 999`, "Read the chat with chat_read and pass a message id from it."],
    ["missing message key", { chat: KAI }, "INPUT_INVALID", '"message" is required', "Pass only the input the method's schema describes."],
    ["message zero", { chat: KAI, message: 0 }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message fraction", { chat: KAI, message: 1.5 }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message string", { chat: KAI, message: "10" }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message too large", { chat: KAI, message: 2147483648 }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["missing chat", { message: 2 }, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["chat too long", { chat: "a".repeat(35), message: 2 }, "INPUT_INVALID", '"chat" must be 1 to 34 characters', "Pass only the input the method's schema describes."],
    ["extra key", { chat: KAI, message: 2, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_delete', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_delete", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(removals(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor()
  const serviceId = await refusalOf(() => run(runtime, "plan_delete", { chat: SERVICE_CHAT_ID, message: 1 }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_delete", { chat: "4040404", message: 1 }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_delete", { chat: `@${service.username}`, message: 1 }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_delete", { chat: "@nobodyhere", message: 1 }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )
})

test("an own message in Saved Messages can be planned and committed for delete, and its changed goes to telegram.chats only", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewDelete(runtime, { chat: SAVED, message: 1 })
  assert.deepEqual(planned, {
    method: "commit_delete",
    output: {
      account: "personal",
      chat_id: SAVED,
      chat: "Saved Messages",
      message_id: 1,
      text: "Remember the release code checklist.",
      files: 0,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${SAVED}`, label: "Saved Messages" }],
    changes: [
      "Delete the account's own message 1 in Saved Messages, as the account's own Telegram user Ana Example.",
      "It is deleted for everyone in the chat and cannot be restored. Anyone who already read it may remember it.",
    ],
    cost: "Deleting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  const { bus, emitted } = recordingBus()
  const receipt = await commitDelete(runtime, planned, "personal", bus)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: SAVED,
    chat: "Saved Messages",
    message_id: 1,
    text: "Remember the release code checklist.",
    files: 0,
    deleted: true,
    trust: "untrusted",
  })
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "delete" } },
  ])
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "personal", input: { chat: SAVED, id: 1 } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: SAVED, limit: 1 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const messages = read["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.equal(messages.some((entry) => entry["id"] === 1), false)
})

test("commit_delete calls the port once with the planned chat and message, then chat_read shows the message gone", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
  const receipt = await commitDelete(runtime, planned, "personal")
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    message_id: 20,
    text: "Own private message.",
    files: 0,
    deleted: true,
    trust: "untrusted",
  })
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "personal", input: { chat: KAI, id: 20 } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 100 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const messages = read["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.equal(messages.some((entry) => entry["id"] === 20), false)
  assert.ok(messages.some((entry) => entry["id"] === 2), "the other messages stay")
})

test("commit_delete reads the message again and refuses one removed, changed, no longer own or with a different file count", async () => {
  {
    const { fake, runtime } = runtimeWithPersonal()
    const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
    await fake.remove("personal", { chat: KAI, id: 20 })
    const error = await refusalOf(() => commitDelete(runtime, planned))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the chat ${KAI} has no message 20`)
    assert.equal(error.next, "Read the chat with chat_read and pass a message id from it.")
    assert.equal(removals(fake).length, 1, "only the direct removal reached the port")
  }
  {
    const { fake, runtime } = runtimeWithPersonal()
    const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
    await fake.edit("personal", { chat: KAI, id: 20, text: "Changed directly." })
    const error = await refusalOf(() => commitDelete(runtime, planned))
    assert.equal(error.code, "PLAN_INVALID")
    assert.equal(error.what, "the message 20 changed after the delete was planned")
    assert.equal(error.next, "Plan the delete again, then commit the new planId.")
    assert.equal(removals(fake).length, 0)
    assert.equal(edits(fake).length, 1, "only the direct edit reached the port")
  }
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
    const changedData = replacingMessage(
      PERSONAL_OWN,
      KAI,
      madeMessage(KAI, 20, 1795170000, "Own private message.", { out: true, from: KAI_SENDER }),
    )
    const { fake, runtime: changedRuntime } = runtimeWithPersonal(changedData)
    const error = await refusalOf(() => commitDelete(changedRuntime, planned))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(
      error.what,
      `the message 20 in the chat ${KAI} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
    )
    assert.equal(error.next, "Ask its sender to change it, or let the person do it in Telegram.")
    assert.equal(removals(fake).length, 0)
  }
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
    const changedData = replacingMessage(
      PERSONAL_OWN,
      KAI,
      madeMessage(KAI, 20, 1795170000, "Own private message.", {
        out: true,
        from: ANA_SENDER,
        files: [{ kind: "photo" }],
      }),
    )
    const { fake, runtime: changedRuntime } = runtimeWithPersonal(changedData)
    const error = await refusalOf(() => commitDelete(changedRuntime, planned))
    assert.equal(error.code, "PLAN_INVALID")
    assert.equal(error.what, "the message 20 changed after the delete was planned")
    assert.equal(error.next, "Plan the delete again, then commit the new planId.")
    assert.equal(removals(fake).length, 0)
  }
})

test("an own message of 6000 units in the chat can be planned and committed for delete with one remove call", async () => {
  const oldText = "o".repeat(6000)
  const data = withMessage(PERSONAL, KAI, ownMessageOf(KAI, 60, 1795170000, oldText))
  const { fake, runtime } = runtimeWithPersonal(data)
  const planned = await previewDelete(runtime, { chat: KAI, message: 60 })
  assert.equal((planned["output"] as Answer)["text"], oldText)
  const receipt = await commitDelete(runtime, planned, "personal")
  assert.equal(receipt["text"], oldText)
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "personal", input: { chat: KAI, id: 60 } },
  ])
})

test("plan_delete refuses an own message whose text is over the sanity bound", async () => {
  const oldText = "o".repeat(32769)
  const data = withMessage(PERSONAL, KAI, ownMessageOf(KAI, 61, 1795170000, oldText))
  const { fake, runtime } = runtimeWithPersonal(data)
  const error = await refusalOf(() => run(runtime, "plan_delete", { chat: KAI, message: 61 }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, "the message 61 has a text of 32769 characters, which is more than this plugin handles")
  assert.equal(error.next, "Ask the person to change it in Telegram.")
  assert.equal(removals(fake).length, 0)
})

test("changed is emitted with reason delete for telegram.chats on a group and both capabilities on a private chat", async () => {
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewDelete(runtime, { chat: ALPHA_GROUP, message: 30 })
    const { bus, emitted } = recordingBus()
    await commitDelete(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "delete" } },
    ])
  }
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
    const { bus, emitted } = recordingBus()
    await commitDelete(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "delete" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "delete" } },
    ])
  }
})

test("commit_delete refuses a plan that is not a plan_delete answer, including a plan_send or plan_edit answer", async () => {
  const { runtime: baseRuntime } = runtimeWithPersonal()
  const planned = await previewDelete(baseRuntime, { chat: KAI, message: 20 })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: TEXT }, "personal"))
  const editPreview = answerOf(await run(baseRuntime, "plan_edit", { chat: KAI, message: 20, text: TEXT }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["a plan_send answer", sendPreview],
    ["a plan_edit answer", editPreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a title as chat_id", { ...planned, output: { ...output, chat_id: "Kai Example" } }],
    ["a chat_id with a leading zero", { ...planned, output: { ...output, chat_id: "02000101" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(201) } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
    ["a missing files", { ...planned, output: withoutKey(output, "files") }],
    ["a text over the sanity bound", { ...planned, output: { ...output, text: "x".repeat(32769) } }],
    ["message_id zero", { ...planned, output: { ...output, message_id: 0 } }],
    ["message_id fraction", { ...planned, output: { ...output, message_id: 1.5 } }],
    ["message_id too large", { ...planned, output: { ...output, message_id: 2147483648 } }],
    ["message_id string", { ...planned, output: { ...output, message_id: "20" } }],
    ["files negative", { ...planned, output: { ...output, files: -1 } }],
    ["files fraction", { ...planned, output: { ...output, files: 1.5 } }],
    ["files string", { ...planned, output: { ...output, files: "0" } }],
    ["a wrong trust", { ...planned, trust: "trusted" }],
    ["a wrong output trust", { ...planned, output: { ...output, trust: "trusted" } }],
    ["a bad user", { ...planned, user: "nobody" }],
  ]
  for (const [name, value] of cases) {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_delete",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_delete answered", name)
    assert.equal(error.next, "Plan the delete again, then commit the new planId.", name)
    assert.equal(removals(fake).length, 0, name)
  }
})

test("a signed-in user that changed between delete plan and commit is ACCOUNT_MISMATCH and nothing is deleted", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewDelete(plannedRuntime, { chat: WORK_SAVED, message: 1 }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_delete", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the delete was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan the delete again from the account that sent the message.")
  assert.equal(removals(changedFake).length, 0)
})

test("a Read-only account refuses delete plan and commit with SCOPE_MISSING, while the other alias still deletes", async () => {
  const fake = fakeTelegram({ data: { personal: PERSONAL_OWN } })
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_delete", { chat: WORK_SAVED, message: 1 }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot delete a message')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, DELETE_SHORTFALL)
  assert.equal(removals(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewDelete(writeRuntime, { chat: WORK_SAVED, message: 1 }, "work")
  const commitError = await refusalOf(() =>
    run(readRuntime, "commit_delete", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, DELETE_SHORTFALL)
  assert.equal(removals(fake).length, 0)

  const personal = await previewDelete(readRuntime, { chat: KAI, message: 20 }, "personal")
  const receipt = await commitDelete(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "personal", input: { chat: KAI, id: 20 } },
  ])

  const status = answerOf(await run(readRuntime, "status", {}))
  validates(STATUS_SCHEMA, status)
  const accounts = status["accounts"] as ReadonlyArray<Record<string, unknown>>
  const work = accounts.find((entry) => entry["alias"] === "work")
  assert.ok(work !== undefined)
  assert.deepEqual(work["shortfalls"], [SEND_SHORTFALL, REPLY_SHORTFALL, EDIT_SHORTFALL, DELETE_SHORTFALL, MARK_READ_SHORTFALL, DRAFT_SHORTFALL, NOTE_SHORTFALL, REACT_SHORTFALL, SCHEDULE_SHORTFALL, SCHEDULE_CANCEL_SHORTFALL, POLL_SHORTFALL, INVITE_SHORTFALL, FORWARD_SHORTFALL, PIN_SHORTFALL, UNPIN_SHORTFALL, ARCHIVE_SHORTFALL, POLL_CLOSE_SHORTFALL, FILE_EXPORT_SHORTFALL])
})

test("a delete wait from Telegram becomes RATE_LIMITED with its retry time, one removal call and no changed emission", async () => {
  const { fake, runtime } = runtimeWithPersonal(PERSONAL_OWN, { removeFailures: { personal: mustWait(30) } })
  const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitDelete(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(removals(fake).length, 1)
  assert.deepEqual(removals(fake)[0]?.input, { chat: KAI, id: 20 })
  assert.deepEqual(emitted, [])
})

test("a refusal from Telegram at delete commit passes through PERMISSION_DENIED with one removal call and no changed emission", async () => {
  const planted = cannotChange(KAI, 20)
  const { fake, runtime } = runtimeWithPersonal(PERSONAL_OWN, { removeFailures: { personal: planted } })
  const planned = await previewDelete(runtime, { chat: KAI, message: 20 })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitDelete(runtime, planned, "personal", bus))
  assert.equal(error.code, "PERMISSION_DENIED")
  assert.equal(error.what, planted.what)
  assert.equal(error.next, planted.next)
  assert.equal(removals(fake).length, 1)
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at delete plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_delete", { chat: WORK_SAVED, message: 1 }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(removals(fake).length, 0)
})

test("the two accounts delete only their own messages, and a message work sent is refused for personal in a shared chat", async () => {
  const sharedChat = {
    id: SHARED_GROUP,
    kind: "group" as const,
    title: "Shared Team",
    unread: 0,
    mentions: 0,
    members: 2,
  }
  const sharedMessage = madeMessage(SHARED_GROUP, 1, 1795170000, "Sent from work.", { out: true, from: BO_SENDER })
  const personalData: FakeAccountData = {
    ...PERSONAL,
    chats: [...PERSONAL.chats, sharedChat],
    messages: { ...PERSONAL.messages, [SHARED_GROUP]: [sharedMessage] },
  }
  const workData: FakeAccountData = {
    ...WORK,
    chats: [...WORK.chats, sharedChat],
    messages: { ...WORK.messages, [SHARED_GROUP]: [sharedMessage] },
  }
  const fake = fakeTelegram({ data: { personal: personalData, work: workData } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const refused = await refusalOf(() => run(runtime, "plan_delete", { chat: SHARED_GROUP, message: 1 }, "personal"))
  assert.equal(refused.code, "PERMISSION_DENIED")
  assert.equal(
    refused.what,
    `the message 1 in the chat ${SHARED_GROUP} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
  )
  assert.equal(removals(fake).length, 0)
  const planned = await previewDelete(runtime, { chat: SHARED_GROUP, message: 1 }, "work")
  assert.equal((planned["output"] as Answer)["text"], "Sent from work.")
  await commitDelete(runtime, planned, "work")
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "work", input: { chat: SHARED_GROUP, id: 1 } },
  ])
})

test("an own message in a chat with canSend false can be planned and deleted", async () => {
  const data = withMessage(PERSONAL, READ_ONLY_CHANNEL, ownMessageOf(READ_ONLY_CHANNEL, 1, 1795170000, "Own post."))
  const { fake, runtime } = runtimeWithPersonal(data)
  const planned = await previewDelete(runtime, { chat: READ_ONLY_CHANNEL, message: 1 })
  assert.deepEqual(planned, {
    method: "commit_delete",
    output: {
      account: "personal",
      chat_id: READ_ONLY_CHANNEL,
      chat: "Announcements",
      message_id: 1,
      text: "Own post.",
      files: 0,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${READ_ONLY_CHANNEL}`, label: "Announcements (channel, 50 members)" }],
    changes: [
      `Delete the account's own message 1 in Announcements (channel, 50 members), as the account's own Telegram user Ana Example.`,
      "It is deleted for everyone in the chat and cannot be restored. Anyone who already read it may remember it.",
    ],
    cost: "Deleting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  const receipt = await commitDelete(runtime, planned)
  assert.equal(receipt["deleted"], true)
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "personal", input: { chat: READ_ONLY_CHANNEL, id: 1 } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: READ_ONLY_CHANNEL, limit: 10 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  assert.deepEqual(read["messages"], [])
})

test("an own message that carries a file shows files 1 and can be deleted", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewDelete(runtime, { chat: KAI, message: 8 })
  assert.deepEqual(planned, {
    method: "commit_delete",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 8,
      text: "Thanks. I will check the photo.",
      files: 1,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      "Delete the account's own message 8 in Kai Example (@kaiexample), as the account's own Telegram user Ana Example.",
      "It is deleted for everyone in the chat and cannot be restored. Anyone who already read it may remember it.",
    ],
    cost: "Deleting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  const receipt = await commitDelete(runtime, planned)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    message_id: 8,
    text: "Thanks. I will check the photo.",
    files: 1,
    deleted: true,
    trust: "untrusted",
  })
  assert.deepEqual(withoutSignal(removals(fake)), [
    { method: "remove", alias: "personal", input: { chat: KAI, id: 8 } },
  ])
})
