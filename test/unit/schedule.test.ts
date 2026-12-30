import assert from "node:assert/strict"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { SCHEDULE_INPUT, SCHEDULE_OUTPUT, SCHEDULE_PLAN_ANSWER } from "../../src/handlers/schedule.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID, withLoginCodeGuard } from "../../src/provider/guard.ts"
import type { TelegramPort } from "../../src/provider/port.ts"
import { badScheduleTime, mustWait, noChat, scheduleFull } from "../../src/provider/telegram.ts"
import { fakeTelegram, PERSONAL, PERSONAL_USER, queueOf, schedules, sends, WORK, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const PRIYA = "2100101"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const WORK_GROUP = "-1000000700000001"
const NOW = Date.parse("2026-12-01T12:00:00Z")
const AT = "2027-01-05T09:00:00Z"
const SEND_AT_MS = Date.parse(AT)
const SEND_AT = new Date(SEND_AT_MS).toISOString()
const SEND_AT_SECONDS = SEND_AT_MS / 1000
const TEXT = "See you at noon."
const POSTED_TEXT = `${TEXT}\n\n${AGENT_LINE}`
const ANA_SENDER = {
  id: PERSONAL_USER.id,
  name: PERSONAL_USER.name,
  ...(PERSONAL_USER.username === undefined ? {} : { username: PERSONAL_USER.username }),
}
const SCHEDULE_SHORTFALL = { what: "Telegram: schedule a message", fix: "sign_in", signIn: { access: "write" } }
const POLL_SHORTFALL = { what: "Telegram: create a poll", fix: "sign_in", signIn: { access: "write" } }
const INVITE_SHORTFALL = { what: "Telegram: invite a person to a group", fix: "sign_in", signIn: { access: "write" } }
const FORWARD_SHORTFALL = { what: "Telegram: forward a message", fix: "sign_in", signIn: { access: "write" } }
const PIN_SHORTFALL = { what: "Telegram: pin a message", fix: "sign_in", signIn: { access: "write" } }
const UNPIN_SHORTFALL = { what: "Telegram: unpin a message", fix: "sign_in", signIn: { access: "write" } }
const ARCHIVE_SHORTFALL = { what: "Telegram: archive or unarchive a chat", fix: "sign_in", signIn: { access: "write" } }
const POLL_CLOSE_SHORTFALL = { what: "Telegram: close a poll", fix: "sign_in", signIn: { access: "write" } }
const FILE_EXPORT_SHORTFALL = { what: "Telegram: export a file attachment", fix: "sign_in", signIn: { access: "write" } }
const SEND_SHORTFALL = { what: "Telegram: send a message", fix: "sign_in", signIn: { access: "write" } }
const REPLY_SHORTFALL = { what: "Telegram: reply to a message", fix: "sign_in", signIn: { access: "write" } }
const EDIT_SHORTFALL = { what: "Telegram: edit a message", fix: "sign_in", signIn: { access: "write" } }
const DELETE_SHORTFALL = { what: "Telegram: delete a message", fix: "sign_in", signIn: { access: "write" } }
const MARK_READ_SHORTFALL = { what: "Telegram: mark a chat read", fix: "sign_in", signIn: { access: "write" } }
const DRAFT_SHORTFALL = { what: "Telegram: save a draft", fix: "sign_in", signIn: { access: "write" } }
const NOTE_SHORTFALL = { what: "Telegram: write a note to Saved Messages", fix: "sign_in", signIn: { access: "write" } }
const REACT_SHORTFALL = { what: "Telegram: add or remove a reaction", fix: "sign_in", signIn: { access: "write" } }
const SCHEDULE_CANCEL_SHORTFALL = { what: "Telegram: cancel a scheduled message", fix: "sign_in", signIn: { access: "write" } }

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

function fixedRuntime(fake = fakeTelegram(), now = NOW) {
  return runtimeFor(undefined, { provider: fake, now: () => now })
}

async function previewSchedule(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_schedule", input, account))
  validates(SCHEDULE_PLAN_ANSWER, answer)
  validates(SCHEDULE_OUTPUT, answer["output"])
  return answer
}

async function commitSchedule(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_schedule",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(SCHEDULE_OUTPUT, answer)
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

const readOnlyPersonal = (): { readonly id: string } => {
  const found = PERSONAL.chats.find((entry) => entry.canSend === false)
  assert.ok(found !== undefined, "the personal fake has no read-only channel")
  return found
}

test("the schedule action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.schedule")
  assert.ok(action !== undefined, "telegram.schedule is declared")
  assert.deepEqual(action.input, SCHEDULE_INPUT)
  assert.deepEqual(action.output, SCHEDULE_OUTPUT)
  assert.equal(action.title, "Schedule a message")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.reversible, true)
  assert.equal(action.preview, "plan_schedule")
  assert.equal(action.commit, "commit_schedule")
})

test("plan_schedule answers the whole preview for a private chat, a group and a supergroup, and an offset answers the same instant", async () => {
  const fake = fakeTelegram()
  const runtime = fixedRuntime(fake)
  const privateExpected = {
    method: "commit_schedule",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      text: POSTED_TEXT,
      send_at: SEND_AT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      `Schedule to Kai Example (@kaiexample) for ${SEND_AT} (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Telegram sends it at that time, even when OpenCode is not running. Everyone in the chat can then read it and is notified. Until then it can be cancelled with plan_schedule_cancel.",
    ],
    cost: "Scheduling is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewSchedule(runtime, { to: KAI, text: `  ${TEXT}  `, at: AT }), privateExpected)
  assert.deepEqual(await previewSchedule(runtime, { to: "  @KaIeXaMpLe  ", text: TEXT, at: AT }), privateExpected)
  assert.deepEqual(await previewSchedule(runtime, { to: KAI, text: TEXT, at: "2027-01-05T10:00:00+01:00" }), privateExpected)
  assert.deepEqual(await previewSchedule(runtime, { to: ALPHA_GROUP, text: TEXT, at: AT }), {
    method: "commit_schedule",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      text: POSTED_TEXT,
      send_at: SEND_AT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" }],
    changes: [
      `Schedule to Project Alpha (group, 3 members) for ${SEND_AT} (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Telegram sends it at that time, even when OpenCode is not running. Everyone in the chat can then read it and is notified. Until then it can be cancelled with plan_schedule_cancel.",
    ],
    cost: "Scheduling is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewSchedule(runtime, { to: DESIGN, text: TEXT, at: AT }), {
    method: "commit_schedule",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      text: POSTED_TEXT,
      send_at: SEND_AT,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${DESIGN}`, label: "Project Alpha Design (group, 12 members)" }],
    changes: [
      `Schedule to Project Alpha Design (group, 12 members) for ${SEND_AT} (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
      "As the account's own Telegram user Ana Example. Telegram sends it at that time, even when OpenCode is not running. Everyone in the chat can then read it and is notified. Until then it can be cancelled with plan_schedule_cancel.",
    ],
    cost: "Scheduling is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal(schedules(fake).length, 0, "the preview schedules nothing")
  assert.equal(sends(fake).length, 0, "the preview sends nothing")
})

test("after any number of schedule previews the fake received no schedule and no send call", async () => {
  const fake = fakeTelegram()
  const runtime = fixedRuntime(fake)
  for (let index = 0; index < 4; index += 1) {
    await previewSchedule(runtime, { to: KAI, text: `Message ${index + 1}`, at: AT })
  }
  assert.equal(schedules(fake).length, 0)
  assert.equal(sends(fake).length, 0)
})

test("plan_schedule refuses a bare date, a time with no zone, words, a number, a missing at and an impossible date", async () => {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>]> = [
    ["bare date", { to: KAI, text: TEXT, at: "2027-01-05" }],
    ["no zone", { to: KAI, text: TEXT, at: "2027-01-05T09:00:00" }],
    ["words", { to: KAI, text: TEXT, at: "tomorrow" }],
    ["number", { to: KAI, text: TEXT, at: 1800000000 }],
    ["missing at", { to: KAI, text: TEXT }],
    ["impossible date", { to: KAI, text: TEXT, at: "2027-02-30T09:00:00Z" }],
  ]
  for (const [name, input] of cases) {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const error = await refusalOf(() => run(runtime, "plan_schedule", input, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.equal(error.what, '"at" is not an ISO date-time with a time zone', name)
    assert.equal(error.next, "Pass a time such as 2027-01-05T09:00:00Z.", name)
    assert.equal(schedules(fake).length, 0, name)
  }
})

test("plan_schedule requires seconds and refuses impossible times, bad offsets, fractions, wrong case, surrounding space and a trailing newline", async () => {
  const input = SCHEDULE_INPUT["properties"] as Record<string, Record<string, unknown>>
  assert.equal(input["at"]?.["minLength"], 20)
  assert.equal(input["at"]?.["maxLength"], 29)
  const bad = [
    "2027-01-05T09:00Z",
    "2027-01-05T09:00+01:00",
    "2027-01-05T24:00:00Z",
    "2027-13-05T09:00:00Z",
    "2027-01-05T09:00:00+99:00",
    "2027-01-05T09:00:60Z",
    "2027-01-05T09:00:00.1234Z",
    "2027-01-05t09:00:00Z",
    "2027-01-05T09:00:00z",
    " 2027-01-05T09:00:00Z",
    "2027-01-05T09:00:00Z\n",
  ]
  for (const at of bad) {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const error = await refusalOf(() => run(runtime, "plan_schedule", { to: KAI, text: TEXT, at }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", JSON.stringify(at))
    assert.equal(error.what, '"at" is not an ISO date-time with a time zone', JSON.stringify(at))
    assert.equal(error.next, "Pass a time such as 2027-01-05T09:00:00Z.", JSON.stringify(at))
    assert.equal(schedules(fake).length, 0, JSON.stringify(at))
  }
  const leapFake = fakeTelegram()
  const leapRuntime = fixedRuntime(leapFake, Date.parse("2028-02-01T12:00:00Z"))
  const accepted = await previewSchedule(leapRuntime, { to: KAI, text: TEXT, at: "2028-02-29T09:00:00Z" }, "personal")
  assert.equal((accepted["output"] as Answer)["send_at"], "2028-02-29T09:00:00.000Z")
  assert.equal(schedules(leapFake).length, 0)
})

test("plan_schedule refuses a time less than one minute away, a past time and a time more than 365 days away, and accepts exactly 60 seconds and 365 days", async () => {
  const cases: ReadonlyArray<readonly [string, number, string, string]> = [
    ["59 seconds", NOW + 59_000, "less than one minute from now", "Pass a later time, or send the message now with plan_send."],
    ["in the past", NOW - 3_600_000, "less than one minute from now", "Pass a later time, or send the message now with plan_send."],
    ["366 days", NOW + 366 * 86_400_000, "more than 365 days from now", "Pass a nearer time."],
  ]
  for (const [name, atMs, message, next] of cases) {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const iso = new Date(atMs).toISOString()
    const error = await refusalOf(() => run(runtime, "plan_schedule", { to: KAI, text: TEXT, at: iso }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.equal(error.what, `the time ${iso} is ${message}`, name)
    assert.equal(error.next, next, name)
    assert.equal(schedules(fake).length, 0, name)
  }

  const fake = fakeTelegram()
  const runtime = fixedRuntime(fake)
  const inOneMinute = new Date(NOW + 60_000).toISOString()
  const accepted = await previewSchedule(runtime, { to: KAI, text: TEXT, at: inOneMinute })
  assert.equal((accepted["output"] as Answer)["send_at"], inOneMinute)
  const inOneMinuteWithFraction = new Date(NOW + 60_500).toISOString()
  const floored = await previewSchedule(runtime, { to: KAI, text: TEXT, at: inOneMinuteWithFraction })
  assert.equal((floored["output"] as Answer)["send_at"], inOneMinute, "the time is floored to whole seconds")
  const inOneYear = new Date(NOW + 365 * 86_400_000).toISOString()
  const far = await previewSchedule(runtime, { to: KAI, text: TEXT, at: inOneYear })
  assert.equal((far["output"] as Answer)["send_at"], inOneYear)
  assert.equal(schedules(fake).length, 0)
})

test("plan_schedule bounds both edges against a clock that is not on a whole second", async () => {
  {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake, NOW + 500)
    const at = new Date(NOW + 60_900).toISOString()
    const floored = new Date(NOW + 60_000).toISOString()
    const error = await refusalOf(() => run(runtime, "plan_schedule", { to: KAI, text: TEXT, at }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the time ${floored} is less than one minute from now`)
    assert.equal(error.next, "Pass a later time, or send the message now with plan_send.")
    const acceptedAt = new Date(NOW + 61_000).toISOString()
    const accepted = await previewSchedule(runtime, { to: KAI, text: TEXT, at: acceptedAt }, "personal")
    assert.equal((accepted["output"] as Answer)["send_at"], acceptedAt)
    assert.equal(schedules(fake).length, 0)
  }
  {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake, NOW + 500)
    const exactly = new Date(NOW + 365 * 86_400_000).toISOString()
    const at = new Date(NOW + 365 * 86_400_000 + 900).toISOString()
    const accepted = await previewSchedule(runtime, { to: KAI, text: TEXT, at }, "personal")
    assert.equal((accepted["output"] as Answer)["send_at"], exactly)
    const over = new Date(NOW + 365 * 86_400_000 + 1000).toISOString()
    const error = await refusalOf(() => run(runtime, "plan_schedule", { to: KAI, text: TEXT, at: over }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the time ${over} is more than 365 days from now`)
    assert.equal(error.next, "Pass a nearer time.")
    assert.equal(schedules(fake).length, 0)
  }
})

test("plan_schedule refuses a title, me, Saved Messages, unknown chats, a read-only channel, blank text, bad keys and the service chat, as plan_send does", async () => {
  const readOnly = readOnlyPersonal()
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { to: "Kai Example", text: TEXT, at: AT }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A recipient is never a title. Run chats_list and pass the chat's id or @username."],
    ["me", { to: "me", text: TEXT, at: AT }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A recipient is never a title. Run chats_list and pass the chat's id or @username."],
    ["Saved Messages", { to: PERSONAL_USER.id, text: TEXT, at: AT }, "INPUT_INVALID", "the recipient is this account's own Saved Messages", "Pass the id or @username of a person, a group or a channel."],
    ["unknown id", { to: "4040404", text: TEXT, at: AT }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown username", { to: "@nobodyhere", text: TEXT, at: AT }, "INPUT_INVALID", "no chat has the username @nobodyhere", "Run chats_list and pass a chat id or @username from it."],
    ["read-only channel", { to: readOnly.id, text: TEXT, at: AT }, "PERMISSION_DENIED", `Telegram does not let this account write in the chat ${readOnly.id}`, "Ask the person where to send it instead."],
    ["empty text", { to: KAI, text: "   ", at: AT }, "INPUT_INVALID", "the message's text is empty", "Pass the words to send as text."],
    ["invisible-only text", { to: KAI, text: "\u200B", at: AT }, "INPUT_INVALID", "the message's text is empty", "Pass the words to send as text."],
    ["an extra key", { to: KAI, text: TEXT, at: AT, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_schedule', "Pass only the input the method's schema describes."],
    ["a missing to key", { text: TEXT, at: AT }, "INPUT_INVALID", '"to" is required', "Pass only the input the method's schema describes."],
    ["a missing text key", { to: KAI, at: AT }, "INPUT_INVALID", '"text" is required', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const error = await refusalOf(() => run(runtime, "plan_schedule", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(schedules(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = fixedRuntime()
  const serviceId = await refusalOf(() => run(runtime, "plan_schedule", { to: SERVICE_CHAT_ID, text: TEXT, at: AT }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_schedule", { to: "4040404", text: TEXT, at: AT }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_schedule", { to: `@${service.username}`, text: TEXT, at: AT }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_schedule", { to: "@nobodyhere", text: TEXT, at: AT }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )

  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  const direct = await refusalOf(() => guarded.schedule("personal", { chat: SERVICE_CHAT_ID, text: TEXT, sendAt: SEND_AT_SECONDS }))
  const expected = noChat(SERVICE_CHAT_ID)
  assert.equal(direct.message, expected.message)
  assert.deepEqual(inner.calls, [], "the guarded schedule never reaches the inner port")
})

test("the attribution line is the last line by default, turning it off leaves the other alias alone, and 4096 is accepted with and without the line", async () => {
  assert.equal(AGENT_LINE, "Sent by an agent on my behalf.")
  const fake = fakeTelegram()
  const runtime = runtimeFor(
    { accounts: { work: { attribution: false }, personal: {} } },
    { provider: fake, now: () => NOW },
  )
  const personal = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT }, "personal")
  assert.equal((personal["output"] as Answer)["text"], POSTED_TEXT)
  assert.ok(String((personal["output"] as Answer)["text"]).endsWith(`\n\n${AGENT_LINE}`))
  const work = await previewSchedule(runtime, { to: PRIYA, text: TEXT, at: AT }, "work")
  assert.equal((work["output"] as Answer)["text"], TEXT)
  const receipt = await commitSchedule(runtime, work, "work")
  assert.equal(receipt["text"], TEXT)
  assert.deepEqual(withoutSignal(schedules(fake)), [
    { method: "schedule", alias: "work", input: { chat: PRIYA, text: TEXT, sendAt: SEND_AT_SECONDS } },
  ])

  const longText = "x".repeat(4096)
  const onFake = fakeTelegram()
  const on = fixedRuntime(onFake)
  const withLine = await refusalOf(() => run(on, "plan_schedule", { to: KAI, text: longText, at: AT }, "personal"))
  assert.equal(withLine.code, "INPUT_INVALID")
  assert.match(withLine.what, /characters with the line that says an agent sent it, and Telegram keeps 4096/)
  assert.equal(schedules(onFake).length, 0)

  const offFake = fakeTelegram()
  const off = runtimeFor(
    { accounts: { work: { attribution: false }, personal: {} } },
    { provider: offFake, now: () => NOW },
  )
  const accepted = await previewSchedule(off, { to: PRIYA, text: longText, at: AT }, "work")
  assert.equal((accepted["output"] as Answer)["text"], longText)
  const longReceipt = await commitSchedule(off, accepted, "work")
  assert.equal(longReceipt["text"], longText)
  const sent = withoutSignal(schedules(offFake))[0]
  assert.ok(sent !== undefined)
  assert.equal((sent.input as Answer)["text"], longText)

  for (const [alias, to] of [["personal", KAI], ["work", PRIYA]] as const) {
    const error = await refusalOf(() => run(off, "plan_schedule", { to, text: "x".repeat(4097), at: AT }, alias))
    assert.equal(error.code, "INPUT_INVALID", alias)
  }
  const onError = await refusalOf(() => run(on, "plan_schedule", { to: KAI, text: "x".repeat(4097), at: AT }, "personal"))
  assert.equal(onError.code, "INPUT_INVALID")
})

test("commit_schedule schedules exactly the planned chat, text and time once, queueOf holds it and chat_read does not show it", async () => {
  const fake = fakeTelegram()
  const runtime = fixedRuntime(fake)
  const planned = await previewSchedule(runtime, { to: KAI, text: `  ${TEXT}  `, at: AT }, "personal")
  const receipt = await commitSchedule(runtime, planned, "personal")
  assert.deepEqual(withoutSignal(schedules(fake)), [
    { method: "schedule", alias: "personal", input: { chat: KAI, text: POSTED_TEXT, sendAt: SEND_AT_SECONDS } },
  ])
  assert.equal(sends(fake).length, 0)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    text: POSTED_TEXT,
    send_at: SEND_AT,
    scheduled_id: 1,
    trust: "untrusted",
  })
  assert.deepEqual(queueOf(fake, "personal", KAI), [
    {
      chatId: KAI,
      id: 1,
      sendAt: SEND_AT_SECONDS,
      out: true,
      from: ANA_SENDER,
      text: POSTED_TEXT,
      files: [],
    },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 100 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const messages = read["messages"] as ReadonlyArray<Record<string, unknown>>
  assert.equal(messages.some((entry) => entry["text"] === POSTED_TEXT), false)
})

test("commit_schedule refuses a planned time that is now less than 30 seconds away and accepts exactly 30 seconds", async () => {
  const fake = fakeTelegram()
  const plannedRuntime = fixedRuntime(fake)
  const at = new Date(NOW + 60_000).toISOString()
  const planned = await previewSchedule(plannedRuntime, { to: KAI, text: TEXT, at }, "personal")

  const tooNear = fixedRuntime(fake, NOW + 31_000)
  const error = await refusalOf(() => commitSchedule(tooNear, planned, "personal"))
  assert.equal(error.code, "PLAN_INVALID")
  assert.equal(
    error.what,
    `the planned time ${at} has passed or is less than 30 seconds away, and Telegram would send the message at once`,
  )
  assert.equal(error.next, "Plan the scheduled message again with a later time.")
  assert.equal(schedules(fake).length, 0)

  const stillOk = fixedRuntime(fake, NOW + 30_000)
  const receipt = await commitSchedule(stillOk, planned, "personal")
  assert.equal(receipt["scheduled_id"], 1)
  assert.equal(receipt["send_at"], at)
  assert.equal(schedules(fake).length, 1)
})

test("commit_schedule checks the 30 second edge against a clock that is not on a whole second", async () => {
  const fake = fakeTelegram()
  const plannedRuntime = fixedRuntime(fake)
  const at = new Date(SEND_AT_MS + 900).toISOString()
  const planned = await previewSchedule(plannedRuntime, { to: KAI, text: TEXT, at }, "personal")
  assert.equal((planned["output"] as Answer)["send_at"], SEND_AT, "the planned time is floored to whole seconds")
  const sendAtSec = SEND_AT_SECONDS
  const tooNear = fixedRuntime(fake, (sendAtSec - 30) * 1000 + 500)
  const error = await refusalOf(() => commitSchedule(tooNear, planned, "personal"))
  assert.equal(error.code, "PLAN_INVALID")
  assert.equal(
    error.what,
    `the planned time ${SEND_AT} has passed or is less than 30 seconds away, and Telegram would send the message at once`,
  )
  assert.equal(schedules(fake).length, 0)
  const stillOk = fixedRuntime(fake, (sendAtSec - 31) * 1000 + 500)
  const receipt = await commitSchedule(stillOk, planned, "personal")
  assert.equal(receipt["scheduled_id"], 1)
  assert.equal(schedules(fake).length, 1)
})

test("commit_schedule answers when the port returns a bad sendAt or id, calls schedule once and still emits changed", async () => {
  const wantEvents = [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule" } },
    { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "schedule" } },
  ]
  for (const sendAt of [Number.NaN, 1e20, "1800000000", -1] as readonly unknown[]) {
    const base = fakeTelegram()
    const port: TelegramPort = {
      ...base,
      async schedule(alias, input, signal) {
        const sent = await base.schedule(alias, input, signal)
        return { id: sent.id, sendAt: sendAt as number }
      },
    }
    const runtime = runtimeFor(undefined, { provider: port, now: () => NOW })
    const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    const receipt = await commitSchedule(runtime, planned, "personal", bus)
    assert.equal(receipt["send_at"], SEND_AT, String(sendAt))
    assert.equal(receipt["scheduled_id"], 1, String(sendAt))
    assert.equal(schedules(base).length, 1, String(sendAt))
    assert.deepEqual(emitted, wantEvents, String(sendAt))
  }
  for (const id of [0, -1, 1.5, 2147483648, "1"] as readonly unknown[]) {
    const base = fakeTelegram()
    const port: TelegramPort = {
      ...base,
      async schedule(alias, input, signal) {
        const sent = await base.schedule(alias, input, signal)
        return { id: id as number, sendAt: sent.sendAt }
      },
    }
    const runtime = runtimeFor(undefined, { provider: port, now: () => NOW })
    const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    const receipt = await commitSchedule(runtime, planned, "personal", bus)
    assert.equal("scheduled_id" in receipt, false, String(id))
    assert.equal(receipt["send_at"], SEND_AT, String(id))
    assert.equal(schedules(base).length, 1, String(id))
    assert.deepEqual(emitted, wantEvents, String(id))
  }
})

test("commit_schedule answers when the port resolves undefined or null after the write", async () => {
  const wantEvents = [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule" } },
    { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "schedule" } },
  ]
  for (const empty of [undefined, null] as readonly unknown[]) {
    const base = fakeTelegram()
    let calls = 0
    const port: TelegramPort = {
      ...base,
      async schedule(alias, input, signal) {
        calls += 1
        await base.schedule(alias, input, signal)
        return empty as { id: number; sendAt: number }
      },
    }
    const runtime = runtimeFor(undefined, { provider: port, now: () => NOW })
    const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    const receipt = await commitSchedule(runtime, planned, "personal", bus)
    assert.equal(calls, 1, String(empty))
    assert.equal(schedules(base).length, 1, String(empty))
    assert.equal("scheduled_id" in receipt, false, String(empty))
    assert.equal(receipt["send_at"], SEND_AT, String(empty))
    assert.deepEqual(emitted, wantEvents, String(empty))
  }
})

test("commit_schedule emits changed with reason schedule for a group and both capabilities for a private chat, and nothing when the write fails", async () => {
  {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const planned = await previewSchedule(runtime, { to: ALPHA_GROUP, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    await commitSchedule(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule" } },
    ])
  }
  {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    await commitSchedule(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "schedule" } },
    ])
  }
  {
    const fake = fakeTelegram({ scheduleFailures: { personal: mustWait(30) } })
    const runtime = fixedRuntime(fake)
    const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    const error = await refusalOf(() => commitSchedule(runtime, planned, "personal", bus))
    assert.equal(error.code, "RATE_LIMITED")
    assert.deepEqual(emitted, [])
  }
})

test("commit_schedule refuses a stored plan that is missing, another action's plan or not a plan_schedule answer", async () => {
  const baseRuntime = fixedRuntime()
  const planned = await previewSchedule(baseRuntime, { to: KAI, text: TEXT, at: AT })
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
    ["a missing send_at", { ...planned, output: withoutKey(output, "send_at") }],
    ["an empty text", { ...planned, output: { ...output, text: "" } }],
    ["a blank text", { ...planned, output: { ...output, text: "   " } }],
    ["a too long text", { ...planned, output: { ...output, text: "x".repeat(4097) } }],
    ["a send_at without milliseconds", { ...planned, output: { ...output, send_at: "2027-01-05T09:00:00Z" } }],
    ["a send_at with milliseconds", { ...planned, output: { ...output, send_at: "2027-01-05T09:00:00.123Z" } }],
    ["a send_at that is not a time", { ...planned, output: { ...output, send_at: "not a time" } }],
    ["a wrong trust", { ...planned, trust: "trusted" }],
    ["a wrong output trust", { ...planned, output: { ...output, trust: "trusted" } }],
    ["a bad user", { ...planned, user: "nobody" }],
  ]
  for (const [name, value] of cases) {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_schedule",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_schedule answered", name)
    assert.equal(error.next, "Plan the scheduled message again, then commit the new planId.", name)
    assert.equal(schedules(fake).length, 0, name)
  }
})

test("commit_schedule refuses a stored plan whose time is more than 365 days away with the stored-plan words", async () => {
  const baseRuntime = fixedRuntime()
  const planned = await previewSchedule(baseRuntime, { to: KAI, text: TEXT, at: AT })
  const output = planned["output"] as Answer
  const twoYears = new Date(NOW + 2 * 365 * 86_400_000).toISOString()
  for (const sendAt of [twoYears, "+275760-09-13T00:00:00.000Z"]) {
    const fake = fakeTelegram()
    const runtime = fixedRuntime(fake)
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_schedule",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        { plan: { ...planned, output: { ...output, send_at: sendAt } } },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", sendAt)
    assert.equal(error.what, "the stored plan is not the preview plan_schedule answered", sendAt)
    assert.equal(error.next, "Plan the scheduled message again, then commit the new planId.", sendAt)
    assert.equal(schedules(fake).length, 0, sendAt)
  }
})

test("a signed-in user that changed between schedule plan and commit is ACCOUNT_MISMATCH and nothing is scheduled", async () => {
  const plannedRuntime = fixedRuntime()
  const planned = await previewSchedule(plannedRuntime, { to: WORK_GROUP, text: TEXT, at: AT }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = fixedRuntime(changedFake)
  const error = await refusalOf(() => commitSchedule(runtime, planned, "work"))
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the scheduled message was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan the scheduled message again from the account that should send it.")
  assert.equal(schedules(changedFake).length, 0)
})

test("a Read-only account refuses schedule plan and commit with SCOPE_MISSING, the other alias still schedules, and status lists twelve shortfalls", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor(
    { accounts: { work: { access: "read" }, personal: {} } },
    { provider: fake, now: () => NOW },
  )
  const planError = await refusalOf(() => run(readRuntime, "plan_schedule", { to: WORK_GROUP, text: TEXT, at: AT }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot schedule a message')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, SCHEDULE_SHORTFALL)
  assert.equal(schedules(fake).length, 0)

  const writeRuntime = fixedRuntime(fake)
  const planned = await previewSchedule(writeRuntime, { to: WORK_GROUP, text: TEXT, at: AT }, "work")
  const commitError = await refusalOf(() => commitSchedule(readRuntime, planned, "work"))
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, SCHEDULE_SHORTFALL)
  assert.equal(schedules(fake).length, 0)

  const personal = await previewSchedule(readRuntime, { to: KAI, text: TEXT, at: AT }, "personal")
  const receipt = await commitSchedule(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(schedules(fake)), [
    { method: "schedule", alias: "personal", input: { chat: KAI, text: POSTED_TEXT, sendAt: SEND_AT_SECONDS } },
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
  const personalAccount = accounts.find((entry) => entry["alias"] === "personal")
  assert.ok(personalAccount !== undefined)
  assert.equal("shortfalls" in personalAccount, false)
})

test("a schedule wait becomes RATE_LIMITED with its retry time, one schedule call and no changed emission", async () => {
  const fake = fakeTelegram({ scheduleFailures: { personal: mustWait(30) } })
  const runtime = fixedRuntime(fake)
  const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitSchedule(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(schedules(fake).length, 1)
  assert.deepEqual(schedules(fake)[0]?.input, { chat: KAI, text: POSTED_TEXT, sendAt: SEND_AT_SECONDS })
  assert.deepEqual(emitted, [])
})

test("planted badScheduleTime and scheduleFull refusals pass through at commit with one call and no changed emission", async () => {
  const badTime = badScheduleTime(KAI)
  assert.equal(badTime.code, "INPUT_INVALID")
  assert.equal(badTime.what, `Telegram does not accept that time for a scheduled message in the chat ${KAI}`)
  assert.equal(badTime.next, "Pass a nearer time, then plan it again.")
  const full = scheduleFull(KAI)
  assert.equal(full.code, "INPUT_INVALID")
  assert.equal(full.what, `the chat ${KAI} already holds as many scheduled messages as Telegram allows`)
  assert.equal(full.next, "Cancel a scheduled message there, or ask the person.")
  for (const planted of [badTime, full]) {
    const fake = fakeTelegram({ scheduleFailures: { personal: planted } })
    const runtime = fixedRuntime(fake)
    const planned = await previewSchedule(runtime, { to: KAI, text: TEXT, at: AT })
    const { bus, emitted } = recordingBus()
    const error = await refusalOf(() => commitSchedule(runtime, planned, "personal", bus))
    assert.equal(error.code, planted.code)
    assert.equal(error.what, planted.what)
    assert.equal(error.next, planted.next)
    assert.equal(schedules(fake).length, 1)
    assert.deepEqual(emitted, [])
  }
})

test("a signed-out account is NEEDS_SIGN_IN at schedule plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = fixedRuntime(fake)
  const error = await refusalOf(() => run(runtime, "plan_schedule", { to: WORK_GROUP, text: TEXT, at: AT }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(schedules(fake).length, 0)
})

test("a signed-out account is NEEDS_SIGN_IN at schedule commit time and nothing is scheduled", async () => {
  const plannedRuntime = fixedRuntime()
  const planned = await previewSchedule(plannedRuntime, { to: WORK_GROUP, text: TEXT, at: AT }, "work")
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = fixedRuntime(fake)
  const error = await refusalOf(() => commitSchedule(runtime, planned, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(schedules(fake).length, 0)
})
