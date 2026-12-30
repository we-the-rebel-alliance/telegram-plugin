import assert from "node:assert/strict"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { AGENT_LINE, editedText } from "../../src/handlers/attribution.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { EDIT_INPUT, EDIT_OUTPUT, EDIT_PLAN_ANSWER } from "../../src/handlers/edit.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramFile, TelegramMessage, TelegramSender } from "../../src/provider/port.ts"
import { cannotChange, mustWait } from "../../src/provider/telegram.ts"
import { DEFAULT_SENT_DATE, edits, fakeTelegram, PERSONAL, PERSONAL_USER, removals, WORK, WORK_USER, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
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
const POSTED_TEXT = `${TEXT}\n\n${AGENT_LINE}`
const EDITED_AT = new Date(DEFAULT_SENT_DATE * 1000).toISOString()
const SEND_SHORTFALL = { what: "Telegram: send a message", fix: "sign_in", signIn: { access: "write" } }
const REPLY_SHORTFALL = { what: "Telegram: reply to a message", fix: "sign_in", signIn: { access: "write" } }
const EDIT_SHORTFALL = { what: "Telegram: edit a message", fix: "sign_in", signIn: { access: "write" } }
const DELETE_SHORTFALL = { what: "Telegram: delete a message", fix: "sign_in", signIn: { access: "write" } }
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

async function previewEdit(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_edit", input, account))
  validates(EDIT_PLAN_ANSWER, answer)
  validates(EDIT_OUTPUT, answer["output"])
  return answer
}

async function commitEdit(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_edit",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(EDIT_OUTPUT, answer)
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

function runtimeWithPersonal(data: FakeAccountData = PERSONAL_OWN, options: { readonly editFailures?: Readonly<Record<string, Error>> } = {}) {
  const fake = fakeTelegram({ data: { personal: data }, ...options })
  return { fake, runtime: runtimeFor(undefined, { provider: fake }) }
}

test("the edit action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.edit")
  assert.ok(action !== undefined, "telegram.edit is declared")
  assert.deepEqual(action.input, EDIT_INPUT)
  assert.deepEqual(action.output, EDIT_OUTPUT)
  assert.equal(action.title, "Edit a message")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_edit")
  assert.equal(action.commit, "commit_edit")
  const input = EDIT_INPUT["properties"] as Record<string, Record<string, unknown>>
  const output = EDIT_OUTPUT["properties"] as Record<string, Record<string, unknown>>
  assert.equal(input["message"]?.["minimum"], 1)
  assert.equal(input["message"]?.["maximum"], 2147483647)
  assert.equal(output["message_id"]?.["minimum"], 1)
  assert.equal(output["message_id"]?.["maximum"], 2147483647)
  assert.equal(output["previous_text"]?.["maxLength"], undefined)
  assert.equal(output["text"]?.["maxLength"], 4096)
})

test("plan_edit answers the whole preview for an own message in a private chat by id and @username, a group and a supergroup", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  const privateExpected = {
    method: "commit_edit",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 20,
      previous_text: "Own private message.",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      `Edit message 20 in Kai Example (@kaiexample) (${POSTED_TEXT.length} chars): Friday works for me. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat sees the new text, marked as edited. The old text is not kept.",
    ],
    cost: "Editing is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewEdit(runtime, { chat: KAI, message: 20, text: `  ${TEXT}  ` }), privateExpected)
  assert.deepEqual(await previewEdit(runtime, { chat: "  @KaIeXaMpLe  ", message: 20, text: TEXT }), privateExpected)
  assert.deepEqual(await previewEdit(runtime, { chat: ALPHA_GROUP, message: 30, text: TEXT }), {
    method: "commit_edit",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      message_id: 30,
      previous_text: "Own group message.",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" }],
    changes: [
      `Edit message 30 in Project Alpha (group, 3 members) (${POSTED_TEXT.length} chars): Friday works for me. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat sees the new text, marked as edited. The old text is not kept.",
    ],
    cost: "Editing is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewEdit(runtime, { chat: DESIGN, message: 3, text: TEXT }), {
    method: "commit_edit",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      message_id: 3,
      previous_text: "Looks good to me.",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${DESIGN}`, label: "Project Alpha Design (group, 12 members)" }],
    changes: [
      `Edit message 3 in Project Alpha Design (group, 12 members) (${POSTED_TEXT.length} chars): Friday works for me. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat sees the new text, marked as edited. The old text is not kept.",
    ],
    cost: "Editing is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal(edits(fake).length, 0, "the preview edits nothing")
})

test("after any number of edit previews the fake received no edit call", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  for (let index = 0; index < 4; index += 1) {
    await previewEdit(runtime, { chat: KAI, message: 20, text: `Message ${index + 1}.` })
  }
  assert.equal(edits(fake).length, 0)
  assert.equal(removals(fake).length, 0)
})

test("someone else's message is refused at edit plan time in a private chat and a group, and nothing changes", async () => {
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
    const error = await refusalOf(() => run(runtime, "plan_edit", { chat, message, text: TEXT }, "personal"))
    assert.equal(error.code, "PERMISSION_DENIED", name)
    assert.equal(
      error.what,
      `the message ${message} in the chat ${chat} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
      name,
    )
    assert.equal(error.next, "Ask its sender to change it, or let the person do it in Telegram.", name)
    assert.equal(edits(fake).length, 0, name)
    assert.deepEqual(await fake.message("personal", { chat, id: message }), before, name)
  }
})

test("plan_edit refuses a title, me, unknown chats, missing messages, bad ids, service chat and bad keys with nothing edited", async () => {
  const readRuntime = runtimeFor()
  const read = answerOf(await run(readRuntime, "chat_read", { chat: "Kai Example", limit: 1 }, "personal"))
  assert.equal((read["messages"] as readonly unknown[]).length, 1, "chat_read matches the title")

  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { chat: "Kai Example", message: 2, text: TEXT }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["me", { chat: "me", message: 2, text: TEXT }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["unknown chat", { chat: "4040404", message: 1, text: TEXT }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown username", { chat: "@nobodyhere", message: 1, text: TEXT }, "INPUT_INVALID", "no chat has the username @nobodyhere", "Run chats_list and pass a chat id or @username from it."],
    ["missing message", { chat: KAI, message: 999, text: TEXT }, "INPUT_INVALID", `the chat ${KAI} has no message 999`, "Read the chat with chat_read and pass a message id from it."],
    ["missing message key", { chat: KAI, text: TEXT }, "INPUT_INVALID", '"message" is required', "Pass only the input the method's schema describes."],
    ["message zero", { chat: KAI, message: 0, text: TEXT }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message fraction", { chat: KAI, message: 1.5, text: TEXT }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message string", { chat: KAI, message: "10", text: TEXT }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message too large", { chat: KAI, message: 2147483648, text: TEXT }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["missing chat", { message: 2, text: TEXT }, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["missing text", { chat: KAI, message: 2 }, "INPUT_INVALID", '"text" is required', "Pass only the input the method's schema describes."],
    ["chat too long", { chat: "a".repeat(35), message: 2, text: TEXT }, "INPUT_INVALID", '"chat" must be 1 to 34 characters', "Pass only the input the method's schema describes."],
    ["extra key", { chat: KAI, message: 2, text: TEXT, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_edit', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_edit", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(edits(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor()
  const serviceId = await refusalOf(() => run(runtime, "plan_edit", { chat: SERVICE_CHAT_ID, message: 1, text: TEXT }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_edit", { chat: "4040404", message: 1, text: TEXT }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_edit", { chat: `@${service.username}`, message: 1, text: TEXT }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_edit", { chat: "@nobodyhere", message: 1, text: TEXT }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )
})

test("an own message in Saved Messages can be planned and committed for edit, and its changed goes to telegram.chats only", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewEdit(runtime, { chat: SAVED, message: 1, text: TEXT })
  assert.deepEqual(planned, {
    method: "commit_edit",
    output: {
      account: "personal",
      chat_id: SAVED,
      chat: "Saved Messages",
      message_id: 1,
      previous_text: "Remember the release code checklist.",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${SAVED}`, label: "Saved Messages" }],
    changes: [
      `Edit message 1 in Saved Messages (${POSTED_TEXT.length} chars): Friday works for me. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat sees the new text, marked as edited. The old text is not kept.",
    ],
    cost: "Editing is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  const { bus, emitted } = recordingBus()
  const receipt = await commitEdit(runtime, planned, "personal", bus)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: SAVED,
    chat: "Saved Messages",
    message_id: 1,
    previous_text: "Remember the release code checklist.",
    text: POSTED_TEXT,
    edited_at: EDITED_AT,
    trust: "untrusted",
  })
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "edit" } },
  ])
  assert.deepEqual(withoutSignal(edits(fake)), [
    { method: "edit", alias: "personal", input: { chat: SAVED, id: 1, text: POSTED_TEXT } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: SAVED, limit: 1 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const newest = (read["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.equal(newest?.["text"], POSTED_TEXT)
  assert.equal("editedAt" in (newest ?? {}), false)
})

test("commit_edit calls the port once with the planned chat, message and text, then chat_read shows the new text", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: `  ${TEXT}  ` })
  const receipt = await commitEdit(runtime, planned, "personal")
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    message_id: 20,
    previous_text: "Own private message.",
    text: POSTED_TEXT,
    edited_at: EDITED_AT,
    trust: "untrusted",
  })
  assert.deepEqual(withoutSignal(edits(fake)), [
    { method: "edit", alias: "personal", input: { chat: KAI, id: 20, text: POSTED_TEXT } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 100 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const messages = read["messages"] as ReadonlyArray<Record<string, unknown>>
  const edited = messages.find((entry) => entry["id"] === 20)
  assert.ok(edited !== undefined)
  assert.equal(edited["text"], POSTED_TEXT)
  assert.equal(edited["out"], true)
})

test("commit_edit reads the message again and refuses one removed, changed, no longer own or carrying a file", async () => {
  {
    const { fake, runtime } = runtimeWithPersonal()
    const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
    await fake.remove("personal", { chat: KAI, id: 20 })
    const error = await refusalOf(() => commitEdit(runtime, planned))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the chat ${KAI} has no message 20`)
    assert.equal(error.next, "Read the chat with chat_read and pass a message id from it.")
    assert.equal(edits(fake).length, 0)
    assert.equal(removals(fake).length, 1, "only the direct removal reached the port")
  }
  {
    const { fake, runtime } = runtimeWithPersonal()
    const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
    await fake.edit("personal", { chat: KAI, id: 20, text: "Changed directly." })
    const error = await refusalOf(() => commitEdit(runtime, planned))
    assert.equal(error.code, "PLAN_INVALID")
    assert.equal(error.what, "the message 20 changed after the edit was planned")
    assert.equal(error.next, "Plan the edit again, then commit the new planId.")
    assert.deepEqual(withoutSignal(edits(fake)), [
      { method: "edit", alias: "personal", input: { chat: KAI, id: 20, text: "Changed directly." } },
    ])
  }
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
    const changedData = replacingMessage(
      PERSONAL_OWN,
      KAI,
      madeMessage(KAI, 20, 1795170000, "Own private message.", { out: true, from: KAI_SENDER }),
    )
    const { fake, runtime: changedRuntime } = runtimeWithPersonal(changedData)
    const error = await refusalOf(() => commitEdit(changedRuntime, planned))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(
      error.what,
      `the message 20 in the chat ${KAI} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
    )
    assert.equal(error.next, "Ask its sender to change it, or let the person do it in Telegram.")
    assert.equal(edits(fake).length, 0)
  }
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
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
    const error = await refusalOf(() => commitEdit(changedRuntime, planned))
    assert.equal(error.code, "PLAN_INVALID")
    assert.equal(error.what, "the message 20 changed after the edit was planned")
    assert.equal(error.next, "Plan the edit again, then commit the new planId.")
    assert.equal(edits(fake).length, 0)
  }
})

test("changed is emitted with reason edit for telegram.chats on a group and both capabilities on a private chat", async () => {
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewEdit(runtime, { chat: ALPHA_GROUP, message: 30, text: TEXT })
    const { bus, emitted } = recordingBus()
    await commitEdit(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "edit" } },
    ])
  }
  {
    const { runtime } = runtimeWithPersonal()
    const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
    const { bus, emitted } = recordingBus()
    await commitEdit(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "edit" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "edit" } },
    ])
  }
})

test("commit_edit refuses a plan that is not a plan_edit answer, including a plan_send or plan_delete answer", async () => {
  const { runtime: baseRuntime } = runtimeWithPersonal()
  const planned = await previewEdit(baseRuntime, { chat: KAI, message: 20, text: TEXT })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: TEXT }, "personal"))
  const deletePreview = answerOf(await run(baseRuntime, "plan_delete", { chat: KAI, message: 20 }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["a plan_send answer", sendPreview],
    ["a plan_delete answer", deletePreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a title as chat_id", { ...planned, output: { ...output, chat_id: "Kai Example" } }],
    ["a chat_id with a leading zero", { ...planned, output: { ...output, chat_id: "02000101" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(201) } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
    ["an empty text", { ...planned, output: { ...output, text: "" } }],
    ["a blank text", { ...planned, output: { ...output, text: "   " } }],
    ["a too long text", { ...planned, output: { ...output, text: "x".repeat(4097) } }],
    ["a previous_text over the sanity bound", { ...planned, output: { ...output, previous_text: "x".repeat(32769) } }],
    ["a missing previous_text", { ...planned, output: withoutKey(output, "previous_text") }],
    ["message_id zero", { ...planned, output: { ...output, message_id: 0 } }],
    ["message_id fraction", { ...planned, output: { ...output, message_id: 1.5 } }],
    ["message_id too large", { ...planned, output: { ...output, message_id: 2147483648 } }],
    ["message_id string", { ...planned, output: { ...output, message_id: "20" } }],
    ["a wrong trust", { ...planned, trust: "trusted" }],
    ["a wrong output trust", { ...planned, output: { ...output, trust: "trusted" } }],
    ["a bad user", { ...planned, user: "nobody" }],
  ]
  for (const [name, value] of cases) {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_edit",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_edit answered", name)
    assert.equal(error.next, "Plan the edit again, then commit the new planId.", name)
    assert.equal(edits(fake).length, 0, name)
  }
})

test("a signed-in user that changed between edit plan and commit is ACCOUNT_MISMATCH and nothing is edited", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewEdit(plannedRuntime, { chat: WORK_SAVED, message: 1, text: TEXT }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_edit", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the edit was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan the edit again from the account that sent the message.")
  assert.equal(edits(changedFake).length, 0)
})

test("a Read-only account refuses edit plan and commit with SCOPE_MISSING, while the other alias still edits, and status lists twelve shortfalls", async () => {
  const fake = fakeTelegram({ data: { personal: PERSONAL_OWN } })
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_edit", { chat: WORK_SAVED, message: 1, text: TEXT }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot edit a message')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, EDIT_SHORTFALL)
  assert.equal(edits(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewEdit(writeRuntime, { chat: WORK_SAVED, message: 1, text: TEXT }, "work")
  const commitError = await refusalOf(() =>
    run(readRuntime, "commit_edit", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, EDIT_SHORTFALL)
  assert.equal(edits(fake).length, 0)

  const personal = await previewEdit(readRuntime, { chat: KAI, message: 20, text: TEXT }, "personal")
  const receipt = await commitEdit(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(edits(fake)), [
    { method: "edit", alias: "personal", input: { chat: KAI, id: 20, text: POSTED_TEXT } },
  ])

  const status = answerOf(await run(readRuntime, "status", {}))
  validates(STATUS_SCHEMA, status)
  assert.deepEqual(status["accounts"], [
    {
      alias: "work",
      state: "ready",
      integrationID: "telegram-work",
      owner: { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name },
      shortfalls: [SEND_SHORTFALL, REPLY_SHORTFALL, EDIT_SHORTFALL, DELETE_SHORTFALL, MARK_READ_SHORTFALL, DRAFT_SHORTFALL, NOTE_SHORTFALL, REACT_SHORTFALL, SCHEDULE_SHORTFALL, SCHEDULE_CANCEL_SHORTFALL, POLL_SHORTFALL, INVITE_SHORTFALL, FORWARD_SHORTFALL, PIN_SHORTFALL, UNPIN_SHORTFALL, ARCHIVE_SHORTFALL, POLL_CLOSE_SHORTFALL, FILE_EXPORT_SHORTFALL],
    },
    {
      alias: "personal",
      state: "ready",
      integrationID: "telegram-personal",
      owner: { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name },
    },
  ])
})

test("status lists the twelve write shortfalls in manifest order on the Read-only alias only", async () => {
  const runtime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fakeTelegram() })
  const answer = answerOf(await run(runtime, "status", {}))
  validates(STATUS_SCHEMA, answer)
  const accounts = answer["accounts"] as ReadonlyArray<Record<string, unknown>>
  const work = accounts.find((entry) => entry["alias"] === "work")
  assert.ok(work !== undefined)
  assert.deepEqual(work["shortfalls"], [SEND_SHORTFALL, REPLY_SHORTFALL, EDIT_SHORTFALL, DELETE_SHORTFALL, MARK_READ_SHORTFALL, DRAFT_SHORTFALL, NOTE_SHORTFALL, REACT_SHORTFALL, SCHEDULE_SHORTFALL, SCHEDULE_CANCEL_SHORTFALL, POLL_SHORTFALL, INVITE_SHORTFALL, FORWARD_SHORTFALL, PIN_SHORTFALL, UNPIN_SHORTFALL, ARCHIVE_SHORTFALL, POLL_CLOSE_SHORTFALL, FILE_EXPORT_SHORTFALL])
  const personal = accounts.find((entry) => entry["alias"] === "personal")
  assert.ok(personal !== undefined)
  assert.equal("shortfalls" in personal, false)
})

test("an edit wait from Telegram becomes RATE_LIMITED with its retry time, one edit call and no changed emission", async () => {
  const { fake, runtime } = runtimeWithPersonal(PERSONAL_OWN, { editFailures: { personal: mustWait(30) } })
  const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitEdit(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(edits(fake).length, 1)
  assert.deepEqual(edits(fake)[0]?.input, { chat: KAI, id: 20, text: POSTED_TEXT })
  assert.deepEqual(emitted, [])
})

test("a refusal from Telegram at commit passes through PERMISSION_DENIED with one edit call and no changed emission", async () => {
  const planted = cannotChange(KAI, 20)
  const { fake, runtime } = runtimeWithPersonal(PERSONAL_OWN, { editFailures: { personal: planted } })
  const planned = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitEdit(runtime, planned, "personal", bus))
  assert.equal(error.code, "PERMISSION_DENIED")
  assert.equal(error.what, planted.what)
  assert.equal(error.next, planted.next)
  assert.equal(edits(fake).length, 1)
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at edit plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_edit", { chat: WORK_SAVED, message: 1, text: TEXT }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(edits(fake).length, 0)
})

test("the two accounts edit only their own messages, and a message work sent is refused for personal in a shared chat", async () => {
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
  const refused = await refusalOf(() => run(runtime, "plan_edit", { chat: SHARED_GROUP, message: 1, text: TEXT }, "personal"))
  assert.equal(refused.code, "PERMISSION_DENIED")
  assert.equal(
    refused.what,
    `the message 1 in the chat ${SHARED_GROUP} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
  )
  assert.equal(edits(fake).length, 0)
  const planned = await previewEdit(runtime, { chat: SHARED_GROUP, message: 1, text: TEXT }, "work")
  assert.equal((planned["output"] as Answer)["previous_text"], "Sent from work.")
  await commitEdit(runtime, planned, "work")
  assert.deepEqual(withoutSignal(edits(fake)), [
    { method: "edit", alias: "work", input: { chat: SHARED_GROUP, id: 1, text: POSTED_TEXT } },
  ])
})

test("edit attribution is appended by default, not doubled, and off for one alias only", async () => {
  const fake = fakeTelegram({ data: { personal: PERSONAL_OWN } })
  const runtime = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fake })
  const personal = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT }, "personal")
  assert.equal((personal["output"] as Answer)["text"], POSTED_TEXT)
  const work = await previewEdit(runtime, { chat: WORK_SAVED, message: 1, text: TEXT }, "work")
  assert.equal((work["output"] as Answer)["text"], TEXT)

  const already = `Updated with the line.\n\n${AGENT_LINE}`
  const notDoubled = await previewEdit(runtime, { chat: KAI, message: 20, text: `  ${already}  ` }, "personal")
  assert.equal((notDoubled["output"] as Answer)["text"], already)
  assert.equal(already.includes(`${AGENT_LINE}\n\n${AGENT_LINE}`), false)

  const accounts = [
    { alias: "work", profile: { attribution: false } },
    { alias: "personal", profile: {} },
    { alias: "quiet" },
  ]
  assert.equal(editedText("Hello", accounts, "personal"), `Hello\n\n${AGENT_LINE}`)
  assert.equal(editedText("Hello", accounts, "quiet"), `Hello\n\n${AGENT_LINE}`)
  assert.equal(editedText("Hello", accounts, "work"), "Hello")
  assert.equal(editedText(already, accounts, "work"), already)
  assert.equal(editedText(already, accounts, "personal"), already)
  assert.equal(editedText(`${already}\u200B`, accounts, "personal"), already)
  assert.equal(editedText(`${already}\u200B \u200C\u200D\u2060\uFEFF`, accounts, "work"), already)
  assert.equal(editedText(`${already} \t\n`, accounts, "personal"), already)

  const trailing = await previewEdit(runtime, { chat: KAI, message: 20, text: `${already}\u200B` }, "personal")
  assert.equal((trailing["output"] as Answer)["text"], already)
})

test("an own message of 6000 units in the chat can be planned and committed for edit with one edit call", async () => {
  const oldText = "o".repeat(6000)
  const data = withMessage(PERSONAL, KAI, ownMessageOf(KAI, 60, 1795170000, oldText))
  const { fake, runtime } = runtimeWithPersonal(data)
  const planned = await previewEdit(runtime, { chat: KAI, message: 60, text: TEXT }, "personal")
  assert.equal((planned["output"] as Answer)["previous_text"], oldText)
  assert.equal((planned["output"] as Answer)["text"], POSTED_TEXT)
  const receipt = await commitEdit(runtime, planned, "personal")
  assert.equal(receipt["previous_text"], oldText)
  assert.equal(receipt["text"], POSTED_TEXT)
  assert.deepEqual(withoutSignal(edits(fake)), [
    { method: "edit", alias: "personal", input: { chat: KAI, id: 60, text: POSTED_TEXT } },
  ])
})

test("plan_edit refuses an own message whose text is over the sanity bound", async () => {
  const oldText = "o".repeat(32769)
  const data = withMessage(PERSONAL, KAI, ownMessageOf(KAI, 61, 1795170000, oldText))
  const { fake, runtime } = runtimeWithPersonal(data)
  const error = await refusalOf(() => run(runtime, "plan_edit", { chat: KAI, message: 61, text: TEXT }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, "the message 61 has a text of 32769 characters, which is more than this plugin handles")
  assert.equal(error.next, "Ask the person to change it in Telegram.")
  assert.equal(edits(fake).length, 0)
})

test("an edit of 4096 characters is refused with the line and accepted without it, and 4097 is refused either way", async () => {
  const longText = "x".repeat(4096)
  const { fake: onFake, runtime: on } = runtimeWithPersonal()
  const withLine = await refusalOf(() => run(on, "plan_edit", { chat: KAI, message: 20, text: longText }, "personal"))
  assert.equal(withLine.code, "INPUT_INVALID")
  assert.match(withLine.what, /characters with the line that says an agent sent it, and Telegram keeps 4096/)
  assert.equal(edits(onFake).length, 0)

  const offFake = fakeTelegram({ data: { personal: PERSONAL_OWN } })
  const off = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: offFake })
  const accepted = await previewEdit(off, { chat: WORK_SAVED, message: 1, text: longText }, "work")
  assert.equal((accepted["output"] as Answer)["text"], longText)
  const receipt = await commitEdit(off, accepted, "work")
  assert.equal(receipt["text"], longText)
  assert.deepEqual(withoutSignal(edits(offFake)), [
    { method: "edit", alias: "work", input: { chat: WORK_SAVED, id: 1, text: longText } },
  ])

  for (const [alias, chat, message] of [["personal", KAI, 20], ["work", WORK_SAVED, 1]] as const) {
    const error = await refusalOf(() => run(off, "plan_edit", { chat, message, text: "x".repeat(4097) }, alias))
    assert.equal(error.code, "INPUT_INVALID", alias)
    assert.equal(error.what, "the message's text is 4097 characters, and Telegram keeps 4096", alias)
  }
  const onError = await refusalOf(() => run(on, "plan_edit", { chat: KAI, message: 20, text: "x".repeat(4097) }, "personal"))
  assert.equal(onError.code, "INPUT_INVALID")
  assert.equal(onError.what, "the message's text is 4097 characters, and Telegram keeps 4096")
})

test("plan_edit refuses an empty or invisible-only text with nothing edited", async () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["spaces", "   "],
    ["zero-width space", "\u200B"],
    ["invisible joiners", "\u200C\u200D"],
    ["word joiner", "\u2060"],
    ["byte order mark", "\uFEFF"],
    ["invisible with whitespace", "\u200B \n\t"],
  ]
  for (const [name, text] of cases) {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() => run(runtime, "plan_edit", { chat: KAI, message: 20, text }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.equal(error.what, "the message's text is empty", name)
    assert.equal(error.next, "Pass the text the message should have.", name)
    assert.equal(edits(fake).length, 0, name)
  }
  const { fake, runtime } = runtimeWithPersonal()
  const padded = await refusalOf(() =>
    run(runtime, "plan_edit", { chat: KAI, message: 20, text: `${" ".repeat(6000)}hello` }, "personal"),
  )
  assert.equal(padded.code, "INPUT_INVALID")
  assert.equal(padded.what, "the message's text is 6005 characters, and Telegram keeps 4096")
  assert.equal(edits(fake).length, 0)
})

test("plan_edit refuses the same text as the message has, a message with a file and a chat that cannot be written in", async () => {
  {
    const data = withMessage(
      PERSONAL,
      KAI,
      ownMessageOf(KAI, 25, 1795170000, `${TEXT}\n\n${AGENT_LINE}`),
    )
    const { fake, runtime } = runtimeWithPersonal(data)
    const error = await refusalOf(() => run(runtime, "plan_edit", { chat: KAI, message: 25, text: TEXT }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, "the new text is the same as the message's text")
    assert.equal(error.next, "Pass the text the message should have.")
    assert.equal(edits(fake).length, 0)
  }
  {
    const { fake, runtime } = runtimeWithPersonal(PERSONAL)
    const error = await refusalOf(() => run(runtime, "plan_edit", { chat: KAI, message: 8, text: TEXT }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, "the message 8 carries a file, and this plugin edits text messages only")
    assert.equal(error.next, "Ask the person to edit the caption in Telegram.")
    assert.equal(edits(fake).length, 0)
  }
  {
    const data = withMessage(PERSONAL, READ_ONLY_CHANNEL, ownMessageOf(READ_ONLY_CHANNEL, 1, 1795170000, "Own post."))
    const { fake, runtime } = runtimeWithPersonal(data)
    const error = await refusalOf(() => run(runtime, "plan_edit", { chat: READ_ONLY_CHANNEL, message: 1, text: TEXT }, "personal"))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(error.what, `Telegram does not let this account write in the chat ${READ_ONLY_CHANNEL}`)
    assert.equal(error.next, "Ask the person where to send it instead.")
    assert.equal(edits(fake).length, 0)
  }
})

test("previous_text in an edit preview is the message's text at plan time", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  const first = await previewEdit(runtime, { chat: KAI, message: 20, text: TEXT })
  assert.equal((first["output"] as Answer)["previous_text"], "Own private message.")
  await fake.edit("personal", { chat: KAI, id: 20, text: "Changed before planning." })
  const second = await previewEdit(runtime, { chat: KAI, message: 20, text: "Another new text." })
  assert.equal((second["output"] as Answer)["previous_text"], "Changed before planning.")
})
