import assert from "node:assert/strict"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { AGENT_LINE, postedText } from "../../src/handlers/attribution.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { CHATS_LIST_SCHEMA } from "../../src/handlers/chats-list.ts"
import { partyOf } from "../../src/handlers/recipients.ts"
import { PLAN_ANSWER, SEND_INPUT, SEND_OUTPUT } from "../../src/handlers/send.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID, withLoginCodeGuard } from "../../src/provider/guard.ts"
import { mustWait, noChat } from "../../src/provider/telegram.ts"
import { DEFAULT_SENT_DATE, fakeTelegram, PERSONAL, PERSONAL_USER, sends, WORK, WORK_USER, type FakeAccountData } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const PRIYA = "2100101"
const ALPHA_GROUP = "-4000303"
const CHANNEL = "-1000000600000001"
const WORK_GROUP = "-1000000700000001"
const WORK_READ_ONLY_CHANNEL = "-1000000600000002"
const TEXT = "See you at noon."
const POSTED_TEXT = `${TEXT}\n\n${AGENT_LINE}`
const SENT_AT = new Date(DEFAULT_SENT_DATE * 1000).toISOString()
const SHORTFALL = { what: "Telegram: send a message", fix: "sign_in", signIn: { access: "write" } }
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

async function preview(runtime: ReturnType<typeof runtimeFor>, input: Readonly<Record<string, unknown>>, account = "personal"): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_send", input, account))
  validates(PLAN_ANSWER, answer)
  validates(SEND_OUTPUT, answer["output"])
  return answer
}

async function commit(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_send",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { plan, ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(SEND_OUTPUT, answer)
  return answer
}

function withoutSignal(fake: ReturnType<typeof fakeTelegram>) {
  return sends(fake).map((call) => ({ method: call.method, alias: call.alias, input: call.input }))
}

function withoutKey(record: Answer, key: string): Answer {
  const copy: Answer = {}
  for (const [name, value] of Object.entries(record)) if (name !== key) copy[name] = value
  return copy
}

const readOnlyPersonal = (): { readonly id: string; readonly username?: string } => {
  const found = PERSONAL.chats.find((entry) => entry.canSend === false)
  assert.ok(found !== undefined, "the personal fake has no read-only channel")
  return found
}

test("the action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.send")
  assert.ok(action !== undefined, "telegram.send is declared")
  assert.deepEqual(action.input, SEND_INPUT)
  assert.deepEqual(action.output, SEND_OUTPUT)
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_send")
  assert.equal(action.commit, "commit_send")
})

test("plan_send answers the whole preview for a person by id and by @username in any case", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const expected = {
    method: "commit_send",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      `Send to Kai Example (@kaiexample) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
    ],
    cost: "Sending is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await preview(runtime, { to: KAI, text: `  ${TEXT}  ` }), expected)
  assert.deepEqual(await preview(runtime, { to: "  @KaIeXaMpLe  ", text: TEXT }), expected)
  assert.equal(sends(fake).length, 0, "the preview sends nothing")
})

test("plan_send answers the whole preview for a group with its member count and a channel the user may post in", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  assert.deepEqual(await preview(runtime, { to: ALPHA_GROUP, text: TEXT }), {
    method: "commit_send",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" }],
    changes: [
      `Send to Project Alpha (group, 3 members) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
    ],
    cost: "Sending is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await preview(runtime, { to: CHANNEL, text: TEXT }), {
    method: "commit_send",
    output: {
      account: "personal",
      chat_id: CHANNEL,
      chat: "Release Notes",
      text: POSTED_TEXT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${CHANNEL}`, label: "Release Notes (channel, 120 members)" }],
    changes: [
      `Send to Release Notes (channel, 120 members) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
    ],
    cost: "Sending is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal(sends(fake).length, 0)
})

test("a chat title with a line break gives a one-line label and preview chat", async () => {
  const group = { id: "-4000992", kind: "group" as const, title: "Team\nChat", unread: 0, mentions: 0, members: 2 }
  const data: FakeAccountData = { ...WORK, chats: [...WORK.chats, group] }
  const runtime = runtimeFor(undefined, { provider: fakeTelegram({ data: { work: data } }) })
  const planned = await preview(runtime, { to: group.id, text: TEXT }, "work")
  assert.equal((planned["output"] as Answer)["chat"], "Team Chat")
  assert.deepEqual(planned["reaches"], [{ id: `telegram:${group.id}`, label: "Team Chat (group, 2 members)" }])
  assert.equal((planned["changes"] as readonly string[])[0]?.includes("\n"), false)
})

test("after any number of previews the fake received no send call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  for (let index = 0; index < 4; index += 1) await preview(runtime, { to: KAI, text: `Message ${index + 1}` })
  assert.equal(sends(fake).length, 0)
})

test("a title is refused at plan time, although chat_read matches the same title, and sends nothing", async () => {
  const readRuntime = runtimeFor(undefined, { provider: fakeTelegram() })
  const read = answerOf(await run(readRuntime, "chat_read", { chat: "Kai Example", limit: 1 }, "personal"))
  assert.equal((read["messages"] as readonly unknown[]).length, 1, "chat_read matches the title")

  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_send", { to: "Kai Example", text: TEXT }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, '"Kai Example" is not a chat id or an @username')
  assert.equal(error.next, "A recipient is never a title. Run chats_list and pass the chat's id or @username.")
  assert.equal(fake.calls.some((call) => call.method === "chat" || call.method === "chats"), false, "a title never reads chats")
  assert.equal(sends(fake).length, 0)
})

test("plan_send refuses me, an empty text, unknown recipients, Saved Messages, a read-only channel and several recipients", async () => {
  const readOnly = readOnlyPersonal()
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string]> = [
    ["me", { to: "me", text: TEXT }, "INPUT_INVALID", '"me" is not a chat id or an @username'],
    ["empty text", { to: KAI, text: "   " }, "INPUT_INVALID", "the message's text is empty"],
    ["unknown id", { to: "4040404", text: TEXT }, "INPUT_INVALID", "no chat has the id 4040404"],
    ["unknown username", { to: "@nobodyhere", text: TEXT }, "INPUT_INVALID", "no chat has the username @nobodyhere"],
    ["Saved Messages", { to: PERSONAL_USER.id, text: TEXT }, "INPUT_INVALID", "the recipient is this account's own Saved Messages"],
    ["read-only channel", { to: readOnly.id, text: TEXT }, "PERMISSION_DENIED", `Telegram does not let this account write in the chat ${readOnly.id}`],
    ["a list of recipients", { to: [KAI, "2000102"], text: TEXT }, "INPUT_INVALID", '"to" must be text'],
    ["a comma-joined pair", { to: `${KAI},2000102`, text: TEXT }, "INPUT_INVALID", `"${KAI},2000102" is not a chat id or an @username`],
  ]
  for (const [name, input, code, what] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_send", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.deepEqual(fake.calls.filter((call) => call.method === "send"), [], name)
  }
})

test("plan_send checks required fields, the raw text length and visible text", async () => {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string]> = [
    ["missing to", { text: TEXT }, '"to" is required'],
    ["missing text", { to: KAI }, '"text" is required'],
    ["to too long", { to: "a".repeat(35), text: TEXT }, '"to" must be 1 to 34 characters'],
    ["padded raw text", { to: KAI, text: `${" ".repeat(6000)}hello` }, "the message's text is 6005 characters, and Telegram keeps 4096"],
    ["zero-width space", { to: KAI, text: "\u200B" }, "the message's text is empty"],
    ["invisible joiners", { to: KAI, text: "\u200C\u200D" }, "the message's text is empty"],
    ["word joiner", { to: KAI, text: "\u2060" }, "the message's text is empty"],
    ["byte order mark", { to: KAI, text: "\uFEFF" }, "the message's text is empty"],
    ["invisible with whitespace", { to: KAI, text: "\u200B \n\t" }, "the message's text is empty"],
  ]
  for (const [name, input, what] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_send", input, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.equal(error.what, what, name)
    assert.equal(sends(fake).length, 0, name)
  }
})

test("the work account's own read-only channel is refused at plan time", async () => {
  const data: FakeAccountData = {
    ...WORK,
    chats: [
      ...WORK.chats,
      {
        id: WORK_READ_ONLY_CHANNEL,
        kind: "channel",
        title: "Work Announcements",
        username: "work_announcements",
        unread: 0,
        mentions: 0,
        members: 4,
        canSend: false,
      },
    ],
  }
  const fake = fakeTelegram({ data: { work: data } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_send", { to: WORK_READ_ONLY_CHANNEL, text: TEXT }, "work"))
  assert.equal(error.code, "PERMISSION_DENIED")
  assert.equal(error.what, `Telegram does not let this account write in the chat ${WORK_READ_ONLY_CHANNEL}`)
  assert.equal(error.next, "Ask the person where to send it instead.")
  assert.equal(sends(fake).length, 0)
})

test("the service chat is refused at plan time exactly like an unknown chat, by id and by username", async () => {
  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor(undefined, { provider: fakeTelegram() })
  const serviceId = await refusalOf(() => run(runtime, "plan_send", { to: SERVICE_CHAT_ID, text: TEXT }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_send", { to: "4040404", text: TEXT }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_send", { to: `@${service.username}`, text: TEXT }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_send", { to: "@nobodyhere", text: TEXT }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )

  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  const direct = await refusalOf(() => guarded.send("personal", { chat: SERVICE_CHAT_ID, text: TEXT }))
  const expected = noChat(SERVICE_CHAT_ID)
  assert.equal(direct.code, expected.code)
  assert.equal(direct.what, expected.what)
  assert.equal(direct.next, expected.next)
  assert.equal(direct.message, expected.message)
  assert.deepEqual(inner.calls, [], "the guarded send never reaches the inner port")
})

test("the attribution line is the last line by default, and turning it off leaves the other alias alone", async () => {
  assert.equal(AGENT_LINE, "Sent by an agent on my behalf.")
  assert.equal(AGENT_LINE.includes("\n"), false)
  const fake = fakeTelegram()
  const runtime = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fake })
  const personal = await preview(runtime, { to: KAI, text: TEXT }, "personal")
  assert.equal((personal["output"] as Answer)["text"], POSTED_TEXT)
  assert.ok(String((personal["output"] as Answer)["text"]).endsWith(`\n\n${AGENT_LINE}`))
  const work = await preview(runtime, { to: WORK_GROUP, text: TEXT }, "work")
  assert.equal((work["output"] as Answer)["text"], TEXT)
  const receipt = await commit(runtime, work, "work")
  assert.equal(receipt["text"], TEXT)
  assert.deepEqual(withoutSignal(fake), [{ method: "send", alias: "work", input: { chat: WORK_GROUP, text: TEXT } }])
})

test("postedText adds the line after a blank line unless the alias turned it off", () => {
  const accounts = [
    { alias: "work", profile: { attribution: false } },
    { alias: "personal", profile: {} },
    { alias: "quiet" },
  ]
  assert.equal(postedText("Hello", accounts, "personal"), `Hello\n\n${AGENT_LINE}`)
  assert.equal(postedText("Hello", accounts, "quiet"), `Hello\n\n${AGENT_LINE}`)
  assert.equal(postedText("Hello", accounts, "work"), "Hello")
  assert.equal(postedText("Hello", accounts, "absent"), `Hello\n\n${AGENT_LINE}`)
})

test("a text of 4096 characters is refused with the line and accepted without it, and 4097 is refused either way", async () => {
  const longText = "x".repeat(4096)
  const onFake = fakeTelegram()
  const on = runtimeFor(undefined, { provider: onFake })
  const withLine = await refusalOf(() => run(on, "plan_send", { to: KAI, text: longText }, "personal"))
  assert.equal(withLine.code, "INPUT_INVALID")
  assert.match(withLine.what, /characters with the line that says an agent sent it, and Telegram keeps 4096/)
  assert.equal(sends(onFake).length, 0)

  const offFake = fakeTelegram()
  const off = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: offFake })
  const accepted = await preview(off, { to: PRIYA, text: longText }, "work")
  assert.equal((accepted["output"] as Answer)["text"], longText)
  const receipt = await commit(off, accepted, "work")
  assert.equal(receipt["text"], longText)
  const sent = withoutSignal(offFake)[0]
  assert.ok(sent !== undefined)
  assert.equal((sent.input as Answer)["text"], longText)

  for (const [alias, to] of [["personal", KAI], ["work", PRIYA]] as const) {
    const error = await refusalOf(() => run(off, "plan_send", { to, text: "x".repeat(4097) }, alias))
    assert.equal(error.code, "INPUT_INVALID", alias)
  }
  const onError = await refusalOf(() => run(on, "plan_send", { to: KAI, text: "x".repeat(4097) }, "personal"))
  assert.equal(onError.code, "INPUT_INVALID")
})

test("commit_send sends exactly the planned text to exactly the planned chat once, nudges both capabilities for a private chat and is visible to chat_read", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await preview(runtime, { to: KAI, text: `  ${TEXT}  ` }, "personal")
  const { bus, emitted } = recordingBus()
  const receipt = await commit(runtime, planned, "personal", bus)
  assert.deepEqual(withoutSignal(fake), [{ method: "send", alias: "personal", input: { chat: KAI, text: POSTED_TEXT } }])
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    text: POSTED_TEXT,
    message_id: 12,
    sent_at: SENT_AT,
    trust: "untrusted",
  })
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "send" } },
    { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "send" } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 1 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const newest = (read["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.deepEqual(newest, {
    id: 12,
    chat: KAI,
    at: SENT_AT,
    out: true,
    from: { id: "1000001", name: "Ana Example", username: "anaexample" },
    text: POSTED_TEXT,
  })
})

test("commit_send to a group emits changed for telegram.chats only", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await preview(runtime, { to: ALPHA_GROUP, text: TEXT }, "personal")
  const { bus, emitted } = recordingBus()
  const receipt = await commit(runtime, planned, "personal", bus)
  assert.equal(receipt["message_id"], 12, "a basic group shares the private chat id sequence")
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "send" } },
  ])
  assert.equal(sends(fake).length, 1)
})

test("commit_send refuses a plan that is not a plan_send answer and sends nothing", async () => {
  const baseFake = fakeTelegram()
  const baseRuntime = runtimeFor(undefined, { provider: baseFake })
  const planned = await preview(baseRuntime, { to: KAI, text: TEXT }, "personal")
  const output = planned["output"] as Answer
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "plan_send" }],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a title as chat_id", { ...planned, output: { ...output, chat_id: "Kai Example" } }],
    ["a chat_id with a leading zero", { ...planned, output: { ...output, chat_id: "0777000" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(5001) } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
    ["an empty text", { ...planned, output: { ...output, text: "" } }],
  ]
  for (const [name, value] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_send",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_send answered", name)
    assert.equal(error.next, "Plan the message again, then commit the new planId.", name)
    assert.equal(sends(fake).length, 0, name)
  }
})

test("a signed-in user that changed between plan and commit is ACCOUNT_MISMATCH and nothing is sent", async () => {
  const plannedRuntime = runtimeFor(undefined, { provider: fakeTelegram() })
  const planned = await preview(plannedRuntime, { to: WORK_GROUP, text: TEXT }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_send", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(error.next, "Plan the message again from the account that should send it.")
  assert.equal(sends(changedFake).length, 0)
})

test("a Read-only account refuses plan_send and commit_send with SCOPE_MISSING and the action's shortfall, while the other alias still sends", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(runtime, "plan_send", { to: WORK_GROUP, text: TEXT }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot send a message')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, SHORTFALL)
  assert.equal(sends(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await preview(writeRuntime, { to: WORK_GROUP, text: TEXT }, "work")
  const commitError = await refusalOf(() =>
    run(runtime, "commit_send", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, SHORTFALL)
  assert.equal(sends(fake).length, 0)

  const personal = await preview(runtime, { to: KAI, text: TEXT }, "personal")
  const receipt = await commit(runtime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(fake), [
    { method: "send", alias: "personal", input: { chat: KAI, text: POSTED_TEXT } },
  ])
})

test("status lists the write shortfalls in manifest order on the Read-only alias only and validates against STATUS_SCHEMA", async () => {
  const runtime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fakeTelegram() })
  const answer = answerOf(await run(runtime, "status", {}))
  validates(STATUS_SCHEMA, answer)
  assert.deepEqual(answer["accounts"], [
    {
      alias: "work",
      state: "ready",
      integrationID: "telegram-work",
      owner: { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name },
      shortfalls: [SHORTFALL, REPLY_SHORTFALL, EDIT_SHORTFALL, DELETE_SHORTFALL, MARK_READ_SHORTFALL, DRAFT_SHORTFALL, NOTE_SHORTFALL, REACT_SHORTFALL, SCHEDULE_SHORTFALL, SCHEDULE_CANCEL_SHORTFALL, POLL_SHORTFALL, INVITE_SHORTFALL, FORWARD_SHORTFALL, PIN_SHORTFALL, UNPIN_SHORTFALL, ARCHIVE_SHORTFALL, POLL_CLOSE_SHORTFALL, FILE_EXPORT_SHORTFALL],
    },
    {
      alias: "personal",
      state: "ready",
      integrationID: "telegram-personal",
      owner: { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name },
    },
  ])
})

test("partyOf uses one member for a count of one and names an empty group or channel as untitled", async () => {
  assert.deepEqual(partyOf({ id: "-4000999", kind: "group", title: "", unread: 0, mentions: 0 }), {
    id: "telegram:-4000999",
    label: "an untitled group",
  })
  assert.deepEqual(partyOf({ id: "-1000000600000099", kind: "channel", title: "", unread: 0, mentions: 0, members: 4 }), {
    id: "telegram:-1000000600000099",
    label: "an untitled channel",
  })
  assert.deepEqual(partyOf({ id: "-4000998", kind: "group", title: "Solo Group", unread: 0, mentions: 0, members: 1 }), {
    id: "telegram:-4000998",
    label: "Solo Group (group, 1 member)",
  })
  assert.deepEqual(partyOf({ id: "-1000000600000098", kind: "channel", title: "Solo Channel", unread: 0, mentions: 0, members: 1 }), {
    id: "telegram:-1000000600000098",
    label: "Solo Channel (channel, 1 member)",
  })
  assert.deepEqual(partyOf({ id: "-1000000700000099", kind: "supergroup", title: "Empty Team", unread: 0, mentions: 0 }), {
    id: "telegram:-1000000700000099",
    label: "Empty Team (group)",
  })

  const untitledGroup = { id: "-4000997", kind: "group" as const, title: "", unread: 0, mentions: 0, members: 5 }
  const untitledChannel = { id: "-1000000600000097", kind: "channel" as const, title: "   ", unread: 0, mentions: 0, members: 2 }
  const soloGroup = { id: "-4000996", kind: "group" as const, title: "Solo Group", unread: 0, mentions: 0, members: 1 }
  const data: FakeAccountData = {
    ...WORK,
    chats: [...WORK.chats, untitledGroup, untitledChannel, soloGroup],
  }
  const fake = fakeTelegram({ data: { work: data } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const group = await preview(runtime, { to: untitledGroup.id, text: TEXT }, "work")
  assert.equal((group["reaches"] as ReadonlyArray<Record<string, unknown>>)[0]?.["label"], "an untitled group")
  assert.equal(
    (group["changes"] as readonly string[])[0],
    `Send to an untitled group (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
  )
  const channel = await preview(runtime, { to: untitledChannel.id, text: TEXT }, "work")
  assert.equal((channel["reaches"] as ReadonlyArray<Record<string, unknown>>)[0]?.["label"], "an untitled channel")
  assert.equal(
    (channel["changes"] as readonly string[])[0],
    `Send to an untitled channel (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
  )
  const solo = await preview(runtime, { to: soloGroup.id, text: TEXT }, "work")
  assert.equal((solo["reaches"] as ReadonlyArray<Record<string, unknown>>)[0]?.["label"], "Solo Group (group, 1 member)")
  assert.equal(
    (solo["changes"] as readonly string[])[0],
    `Send to Solo Group (group, 1 member) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
  )
})

test("an ambiguous send failure answers a redacted uncertain status and never invites a retry", async () => {
  const marker = "private-provider-marker"
  const fake = fakeTelegram({ sendFailures: { work: new Error(`send failed: ${marker}`) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await preview(runtime, { to: WORK_GROUP, text: TEXT }, "work")
  const error = await refusalOf(() =>
    run(runtime, "commit_send", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "UNAVAILABLE")
  assert.equal(error.what, "Telegram did not confirm the change, so its outcome is uncertain")
  assert.equal(
    error.next,
    "Check the chat in Telegram before planning another attempt. The plugin made one attempt and will not retry it.",
  )
  assert.equal(error.message.includes(marker), false)
  assert.equal(/try again/i.test(error.message), false)
  assert.equal(sends(fake).length, 1)
})

test("a Telegram wait becomes RATE_LIMITED with its retry time and the fake sees one send call only", async () => {
  const fake = fakeTelegram({ sendFailures: { work: mustWait(30) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await preview(runtime, { to: WORK_GROUP, text: TEXT }, "work")
  const error = await refusalOf(() =>
    run(runtime, "commit_send", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(sends(fake).length, 1)
  assert.deepEqual(sends(fake)[0]?.input, { chat: WORK_GROUP, text: POSTED_TEXT })
})

test("a signed-out account is NEEDS_SIGN_IN at plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_send", { to: WORK_GROUP, text: TEXT }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(sends(fake).length, 0)
})

test("the two accounts send as themselves only, and a plan cannot reach the other account's chat", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const personal = await preview(runtime, { to: KAI, text: "Personal hello." }, "personal")
  const work = await preview(runtime, { to: PRIYA, text: "Work hello." }, "work")
  await commit(runtime, personal, "personal")
  await commit(runtime, work, "work")
  assert.deepEqual(withoutSignal(fake), [
    { method: "send", alias: "personal", input: { chat: KAI, text: `Personal hello.\n\n${AGENT_LINE}` } },
    { method: "send", alias: "work", input: { chat: PRIYA, text: `Work hello.\n\n${AGENT_LINE}` } },
  ])
  const kaiRead = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 1 }, "personal"))
  const kaiNewest = (kaiRead["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.deepEqual(kaiNewest?.["from"], { id: PERSONAL_USER.id, name: PERSONAL_USER.name, username: PERSONAL_USER.username })
  assert.equal(kaiNewest?.["out"], true)
  const priyaRead = answerOf(await run(runtime, "chat_read", { chat: PRIYA, limit: 1 }, "work"))
  const priyaNewest = (priyaRead["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.deepEqual(priyaNewest?.["from"], { id: WORK_USER.id, name: WORK_USER.name })
  assert.equal(priyaNewest?.["out"], true)

  const crossAccount = await refusalOf(() => run(runtime, "plan_send", { to: PRIYA, text: "Wrong account." }, "personal"))
  assert.equal(crossAccount.code, "INPUT_INVALID")
  assert.equal(sends(fake).length, 2)
})

test("a send moves its chat to the top of chats_list by lastMessageAt", async () => {
  const lee = "2000104"
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const before = answerOf(await run(runtime, "chats_list", { limit: 1 }, "personal"))
  validates(CHATS_LIST_SCHEMA, before)
  assert.notEqual((before["options"] as ReadonlyArray<Record<string, unknown>>)[0]?.["id"], lee)
  const planned = await preview(runtime, { to: lee, text: TEXT }, "personal")
  await commit(runtime, planned, "personal")
  const after = answerOf(await run(runtime, "chats_list", { limit: 1 }, "personal"))
  validates(CHATS_LIST_SCHEMA, after)
  const first = (after["options"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.equal(first?.["id"], lee)
  assert.equal(first?.["lastMessageAt"], SENT_AT)
})

test("the fake keeps sent messages per instance and never mutates the module data", async () => {
  const first = fakeTelegram()
  const before = PERSONAL.messages[KAI]?.length ?? 0
  const sent = await first.send("personal", { chat: KAI, text: "Hello" })
  assert.deepEqual(sent, { id: 12, date: DEFAULT_SENT_DATE })
  const after = await first.history("personal", { chat: KAI, limit: 100 })
  assert.equal(after.length, before + 1)
  assert.equal(after[0]?.id, 12)
  assert.equal(after[0]?.out, true)
  assert.equal(PERSONAL.messages[KAI]?.length, before, "the module data was changed by a send")
  const second = fakeTelegram()
  const fresh = await second.history("personal", { chat: KAI, limit: 100 })
  assert.equal(fresh.length, before)
})
