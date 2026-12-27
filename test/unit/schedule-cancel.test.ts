import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { SCHEDULE_CANCEL_INPUT, SCHEDULE_CANCEL_OUTPUT, SCHEDULE_CANCEL_PLAN_ANSWER } from "../../src/handlers/schedule-cancel.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramScheduled, TelegramSender } from "../../src/provider/port.ts"
import { cannotCancel, mustWait } from "../../src/provider/telegram.ts"
import { cancels, fakeTelegram, PERSONAL, PERSONAL_USER, queueOf, WORK, WORK_USER, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const WORK_GROUP = "-1000000700000001"
const ALPHA_GROUP = "-4000303"
const SAVED = PERSONAL_USER.id
const READ_ONLY_CHANNEL = "-1000000600000002"
const SHARED_GROUP = "-4000700"
const T1 = 1_800_000_200
const T2 = 1_800_000_400
const SEND_AT_1 = new Date(T1 * 1000).toISOString()
const SEND_AT_2 = new Date(T2 * 1000).toISOString()
const TEXT = "Friday works for me."
const AT = "2027-01-05T09:00:00Z"
const NOW = Date.parse("2026-12-01T12:00:00Z")
const SCHEDULE_CANCEL_SHORTFALL = { what: "Telegram: cancel a scheduled message", fix: "sign_in", signIn: { access: "write" } }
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

function scheduledEntry(
  chatId: string,
  id: number,
  sendAt: number,
  text: string,
  extra: { readonly out?: boolean; readonly from?: TelegramSender; readonly files?: TelegramScheduled["files"] } = {},
): TelegramScheduled {
  return {
    chatId,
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

function replacingScheduled(base: FakeAccountData, chatId: string, entry: TelegramScheduled): FakeAccountData {
  const queue = base.scheduled?.[chatId] ?? []
  return withScheduled(base, { [chatId]: queue.map((old) => (old.id === entry.id ? entry : old)) })
}

const KAI_ENTRY = scheduledEntry(KAI, 1, T1, "Later message.", { out: true, from: ANA_SENDER })
const GROUP_ENTRY = scheduledEntry(ALPHA_GROUP, 2, T2, "Group later message.", {
  out: true,
  from: ANA_SENDER,
  files: [{ kind: "photo" }],
})
const SAVED_ENTRY = scheduledEntry(SAVED, 1, T1, "Saved later.", { out: true, from: ANA_SENDER })
const PERSONAL_CANCEL = withScheduled(PERSONAL, {
  [KAI]: [KAI_ENTRY],
  [ALPHA_GROUP]: [GROUP_ENTRY],
  [SAVED]: [SAVED_ENTRY],
})
const WORK_ENTRY = scheduledEntry(WORK_GROUP, 1, T1, "Work later message.", { out: true, from: BO_SENDER })
const WORK_CANCEL = withScheduled(WORK, { [WORK_GROUP]: [WORK_ENTRY] })

function runtimeWithPersonal(data: FakeAccountData = PERSONAL_CANCEL, options: { readonly cancelFailures?: Readonly<Record<string, Error>> } = {}) {
  const fake = fakeTelegram({ data: { personal: data }, ...options })
  return { fake, runtime: runtimeFor(undefined, { provider: fake }) }
}

function runtimeWithWork(data: FakeAccountData = WORK_CANCEL, options: { readonly cancelFailures?: Readonly<Record<string, Error>> } = {}) {
  const fake = fakeTelegram({ data: { work: data }, ...options })
  return { fake, runtime: runtimeFor(undefined, { provider: fake }) }
}

async function previewCancel(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_schedule_cancel", input, account))
  validates(SCHEDULE_CANCEL_PLAN_ANSWER, answer)
  validates(SCHEDULE_CANCEL_OUTPUT, answer["output"])
  assert.equal("reaches" in answer, false, "a local preview carries no reaches")
  return answer
}

async function commitCancel(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_schedule_cancel",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(SCHEDULE_CANCEL_OUTPUT, answer)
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

test("the schedule cancel action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.schedule-cancel")
  assert.ok(action !== undefined, "telegram.schedule-cancel is declared")
  assert.deepEqual(action.input, SCHEDULE_CANCEL_INPUT)
  assert.deepEqual(action.output, SCHEDULE_CANCEL_OUTPUT)
  assert.equal(action.title, "Cancel a scheduled message")
  assert.deepEqual(action.effects, ["local"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_schedule_cancel")
  assert.equal(action.commit, "commit_schedule_cancel")
  const input = SCHEDULE_CANCEL_INPUT["properties"] as Record<string, Record<string, unknown>>
  const output = SCHEDULE_CANCEL_OUTPUT["properties"] as Record<string, Record<string, unknown>>
  assert.equal(input["scheduled"]?.["minimum"], 1)
  assert.equal(input["scheduled"]?.["maximum"], 2147483647)
  assert.equal(output["files"]?.["minimum"], 0)
})

test("plan_schedule_cancel answers the whole preview for an own entry in a private chat and a group, by id and by @username, and previews cancel nothing", async () => {
  const { fake, runtime } = runtimeWithPersonal()
  const privateExpected = {
    method: "commit_schedule_cancel",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      scheduled_id: 1,
      text: "Later message.",
      files: 0,
      send_at: SEND_AT_1,
      trust: "untrusted",
    },
    changes: [
      `Cancel the account's own scheduled message 1 in Kai Example (@kaiexample), which Telegram would send at ${SEND_AT_1}, as the account's own Telegram user Ana Example.`,
      "It is taken out of the schedule queue and is never sent. Nobody else is told.",
    ],
    cost: "Cancelling is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewCancel(runtime, { chat: KAI, scheduled: 1 }), privateExpected)
  assert.deepEqual(await previewCancel(runtime, { chat: "  @KaIeXaMpLe  ", scheduled: 1 }), privateExpected)
  assert.deepEqual(await previewCancel(runtime, { chat: ALPHA_GROUP, scheduled: 2 }), {
    method: "commit_schedule_cancel",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      scheduled_id: 2,
      text: "Group later message.",
      files: 1,
      send_at: SEND_AT_2,
      trust: "untrusted",
    },
    changes: [
      `Cancel the account's own scheduled message 2 in Project Alpha (group, 3 members), which Telegram would send at ${SEND_AT_2}, as the account's own Telegram user Ana Example.`,
      "It is taken out of the schedule queue and is never sent. Nobody else is told.",
    ],
    cost: "Cancelling is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal(cancels(fake).length, 0, "the preview cancels nothing")

  for (let index = 0; index < 4; index += 1) await previewCancel(runtime, { chat: KAI, scheduled: 1 })
  assert.equal(cancels(fake).length, 0)
})

test("plan_schedule_cancel allows Saved Messages by its id and a chat with canSend false when the queue holds an own entry", async () => {
  const data = withScheduled(PERSONAL_CANCEL, {
    [READ_ONLY_CHANNEL]: [scheduledEntry(READ_ONLY_CHANNEL, 1, T1, "Own post later.", { out: true, from: ANA_SENDER })],
  })
  const { runtime, fake } = runtimeWithPersonal(data)
  assert.deepEqual(await previewCancel(runtime, { chat: SAVED, scheduled: 1 }), {
    method: "commit_schedule_cancel",
    output: {
      account: "personal",
      chat_id: SAVED,
      chat: "Saved Messages",
      scheduled_id: 1,
      text: "Saved later.",
      files: 0,
      send_at: SEND_AT_1,
      trust: "untrusted",
    },
    changes: [
      `Cancel the account's own scheduled message 1 in Saved Messages, which Telegram would send at ${SEND_AT_1}, as the account's own Telegram user Ana Example.`,
      "It is taken out of the schedule queue and is never sent. Nobody else is told.",
    ],
    cost: "Cancelling is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  const channel = await previewCancel(runtime, { chat: READ_ONLY_CHANNEL, scheduled: 1 })
  assert.equal((channel["output"] as Answer)["chat"], "Announcements")
  assert.equal((channel["output"] as Answer)["scheduled_id"], 1)
  assert.equal(cancels(fake).length, 0)
})

test("plan_schedule_cancel refuses an id not in the queue and every entry that is not the account's own", async () => {
  {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat: KAI, scheduled: 999 }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the chat ${KAI} has no scheduled message 999`)
    assert.equal(error.next, "Run scheduled_list for the chat and pass a scheduled id from it.")
    assert.equal(cancels(fake).length, 0)
  }
  const entries: ReadonlyArray<readonly [string, TelegramScheduled]> = [
    ["out false from the account's user", scheduledEntry(KAI, 10, T1, "Not mine.", { out: false, from: ANA_SENDER })],
    ["out true from another user", scheduledEntry(KAI, 11, T1, "Not mine.", { out: true, from: KAI_SENDER })],
    ["out true with no sender", scheduledEntry(KAI, 12, T1, "Not mine.", { out: true })],
    ["out false from another user", scheduledEntry(KAI, 13, T1, "Not mine.", { out: false, from: KAI_SENDER })],
  ]
  for (const [name, wrong] of entries) {
    const { fake, runtime } = runtimeWithPersonal(withScheduled(PERSONAL, { [KAI]: [wrong] }))
    const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat: KAI, scheduled: wrong.id }, "personal"))
    assert.equal(error.code, "PERMISSION_DENIED", name)
    assert.equal(
      error.what,
      `the scheduled message ${wrong.id} in the chat ${KAI} was not scheduled by this account's Telegram user, and this plugin changes only the account's own messages`,
      name,
    )
    assert.equal(error.next, "Ask the person who scheduled it, or let the person do it in Telegram.", name)
    assert.equal(cancels(fake).length, 0, name)
  }
})

test("plan_schedule_cancel floors a fractional port time, commits the floored time and refuses a time a date cannot hold", async () => {
  {
    const data = withScheduled(PERSONAL, {
      [KAI]: [scheduledEntry(KAI, 1, T1 + 0.4, "Later message.", { out: true, from: ANA_SENDER })],
    })
    const { fake, runtime } = runtimeWithPersonal(data)
    const planned = await previewCancel(runtime, { chat: KAI, scheduled: 1 })
    assert.equal((planned["output"] as Answer)["send_at"], SEND_AT_1)
    const receipt = await commitCancel(runtime, planned)
    assert.equal(receipt["send_at"], SEND_AT_1)
    assert.equal(cancels(fake).length, 1)
  }
  for (const bad of [Number.NaN, -1, 8_640_000_000_001, "1800000200" as unknown as number]) {
    const data = withScheduled(PERSONAL, {
      [KAI]: [scheduledEntry(KAI, 1, bad, "Bad time.", { out: true, from: ANA_SENDER })],
    })
    const { fake, runtime } = runtimeWithPersonal(data)
    const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat: KAI, scheduled: 1 }, "personal"))
    assert.equal(error.code, "SCHEMA_VIOLATION", String(bad))
    assert.equal(error.what, "Telegram answered a time this plugin cannot read", String(bad))
    assert.equal(error.next, "Try again later, and tell the person if it repeats.", String(bad))
    assert.equal(cancels(fake).length, 0, String(bad))
  }
})

test("plan_schedule_cancel refuses a title, me, bad scheduled ids, bad keys and the service chat, cancelling nothing", async () => {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { chat: "Kai Example", scheduled: 1 }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["me", { chat: "me", scheduled: 1 }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["scheduled zero", { chat: KAI, scheduled: 0 }, "INPUT_INVALID", '"scheduled" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["scheduled fraction", { chat: KAI, scheduled: 1.5 }, "INPUT_INVALID", '"scheduled" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["scheduled string", { chat: KAI, scheduled: "1" }, "INPUT_INVALID", '"scheduled" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["scheduled too large", { chat: KAI, scheduled: 2147483648 }, "INPUT_INVALID", '"scheduled" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["missing scheduled", { chat: KAI }, "INPUT_INVALID", '"scheduled" is required', "Pass only the input the method's schema describes."],
    ["missing chat", { scheduled: 1 }, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["chat too long", { chat: "a".repeat(35), scheduled: 1 }, "INPUT_INVALID", '"chat" must be 1 to 34 characters', "Pass only the input the method's schema describes."],
    ["extra key", { chat: KAI, scheduled: 1, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_schedule_cancel', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(cancels(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  for (const chat of [SERVICE_CHAT_ID, `@${service.username}`]) {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat, scheduled: 1 }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", chat)
    assert.equal(cancels(fake).length, 0, chat)
  }
  const { fake, runtime } = runtimeWithPersonal()
  const serviceTitle = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat: service.title, scheduled: 1 }, "personal"))
  assert.equal(serviceTitle.code, "INPUT_INVALID")
  assert.equal(cancels(fake).length, 0)
})

test("plan_schedule, commit_schedule, scheduled_list, plan_schedule_cancel and commit_schedule_cancel work end to end on one fake", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake, now: () => NOW })
  const planned = await run(runtime, "plan_schedule", { to: KAI, text: TEXT, at: AT }, "personal")
  const scheduled = answerOf(await run(runtime, "commit_schedule", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }))
  const scheduledId = scheduled["scheduled_id"] as number
  assert.equal(scheduledId, 1)
  const listed = answerOf(await run(runtime, "scheduled_list", { chat: KAI }, "personal"))
  assert.deepEqual(listed["scheduled"], [
    { id: scheduledId, send_at: new Date(Date.parse(AT)).toISOString(), mine: true, text: (planned as Answer)["output"] ? ((planned as Answer)["output"] as Answer)["text"] : "" },
  ])
  const cancelPlan = await previewCancel(runtime, { chat: KAI, scheduled: scheduledId })
  const { bus, emitted } = recordingBus()
  const receipt = await commitCancel(runtime, cancelPlan, "personal", bus)
  assert.equal(receipt["cancelled"], true)
  assert.equal(receipt["scheduled_id"], scheduledId)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule_cancel" } },
    { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "schedule_cancel" } },
  ])
  const emptied = answerOf(await run(runtime, "scheduled_list", { chat: KAI }, "personal"))
  assert.deepEqual(emptied["scheduled"], [])
  assert.deepEqual(withoutSignal(cancels(fake)), [
    { method: "cancelScheduled", alias: "personal", input: { chat: KAI, id: scheduledId } },
  ])
  assert.deepEqual(queueOf(fake, "personal", KAI), [])
})

test("commit_schedule_cancel reads the queue again and refuses an entry that is gone, changed or no longer own", async () => {
  {
    const { runtime: plannedRuntime } = runtimeWithPersonal()
    const planned = await previewCancel(plannedRuntime, { chat: KAI, scheduled: 1 })
    const emptyFake = fakeTelegram({ data: { personal: withScheduled(PERSONAL, { [KAI]: [] }) } })
    const commitRuntime = runtimeFor(undefined, { provider: emptyFake })
    const error = await refusalOf(() => commitCancel(commitRuntime, planned))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `the chat ${KAI} has no scheduled message 1`)
    assert.equal(error.next, "Run scheduled_list for the chat and pass a scheduled id from it.")
    assert.equal(cancels(emptyFake).length, 0)
  }
  const changedCases: ReadonlyArray<readonly [string, TelegramScheduled]> = [
    ["text changed", scheduledEntry(KAI, 1, T1, "Changed text.", { out: true, from: ANA_SENDER })],
    ["time changed", scheduledEntry(KAI, 1, T1 + 60, "Later message.", { out: true, from: ANA_SENDER })],
    ["file count changed", scheduledEntry(KAI, 1, T1, "Later message.", { out: true, from: ANA_SENDER, files: [{ kind: "photo" }] })],
  ]
  for (const [name, changed] of changedCases) {
    const { runtime: plannedRuntime } = runtimeWithPersonal()
    const planned = await previewCancel(plannedRuntime, { chat: KAI, scheduled: 1 })
    const changedData = replacingScheduled(PERSONAL_CANCEL, KAI, changed)
    const { fake, runtime } = runtimeWithPersonal(changedData)
    const error = await refusalOf(() => commitCancel(runtime, planned))
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the scheduled message 1 changed after the cancellation was planned", name)
    assert.equal(error.next, "Plan the cancellation again, then commit the new planId.", name)
    assert.equal(cancels(fake).length, 0, name)
  }
  {
    const { runtime: plannedRuntime } = runtimeWithPersonal()
    const planned = await previewCancel(plannedRuntime, { chat: KAI, scheduled: 1 })
    const changedData = replacingScheduled(
      PERSONAL_CANCEL,
      KAI,
      scheduledEntry(KAI, 1, T1, "Later message.", { out: true, from: KAI_SENDER }),
    )
    const { fake, runtime } = runtimeWithPersonal(changedData)
    const error = await refusalOf(() => commitCancel(runtime, planned))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(
      error.what,
      `the scheduled message 1 in the chat ${KAI} was not scheduled by this account's Telegram user, and this plugin changes only the account's own messages`,
    )
    assert.equal(error.next, "Ask the person who scheduled it, or let the person do it in Telegram.")
    assert.equal(cancels(fake).length, 0)
  }
})

test("commit_schedule_cancel calls cancelScheduled once with the planned chat and id, never resolves the chat again, and emits changed with reason schedule_cancel", async () => {
  {
    const { fake, runtime } = runtimeWithPersonal()
    const planned = await previewCancel(runtime, { chat: KAI, scheduled: 1 })
    const before = fake.calls.length
    const { bus, emitted } = recordingBus()
    const receipt = await commitCancel(runtime, planned, "personal", bus)
    assert.deepEqual(receipt, {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      scheduled_id: 1,
      text: "Later message.",
      files: 0,
      send_at: SEND_AT_1,
      cancelled: true,
      trust: "untrusted",
    })
    const after = fake.calls.slice(before).map((call) => call.method)
    assert.equal(after.includes("chat"), false, "the commit does not resolve the chat again")
    assert.equal(after.includes("chats"), false, "the commit does not resolve the chat again")
    assert.deepEqual(after, ["user", "scheduled", "cancelScheduled"])
    assert.deepEqual(withoutSignal(cancels(fake)), [
      { method: "cancelScheduled", alias: "personal", input: { chat: KAI, id: 1 } },
    ])
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule_cancel" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "schedule_cancel" } },
    ])
  }
  {
    const { fake, runtime } = runtimeWithPersonal()
    const planned = await previewCancel(runtime, { chat: ALPHA_GROUP, scheduled: 2 })
    const { bus, emitted } = recordingBus()
    await commitCancel(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "schedule_cancel" } },
    ])
    assert.equal(cancels(fake).length, 1)
  }
})

test("commit_schedule_cancel refuses a plan that is missing, another action's plan or not a plan_schedule_cancel answer", async () => {
  const { runtime: baseRuntime } = runtimeWithPersonal()
  const planned = await previewCancel(baseRuntime, { chat: KAI, scheduled: 1 })
  const output = planned["output"] as Answer
  const schedulePreview = answerOf(
    await run(
      runtimeFor(undefined, { provider: fakeTelegram(), now: () => NOW }),
      "plan_schedule",
      { to: KAI, text: TEXT, at: AT },
      "personal",
    ),
  )
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_schedule" }],
    ["a plan_schedule answer", schedulePreview],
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
    ["a missing send_at", { ...planned, output: withoutKey(output, "send_at") }],
    ["scheduled_id zero", { ...planned, output: { ...output, scheduled_id: 0 } }],
    ["scheduled_id fraction", { ...planned, output: { ...output, scheduled_id: 1.5 } }],
    ["scheduled_id too large", { ...planned, output: { ...output, scheduled_id: 2147483648 } }],
    ["scheduled_id string", { ...planned, output: { ...output, scheduled_id: "1" } }],
    ["a text over the sanity bound", { ...planned, output: { ...output, text: "x".repeat(32769) } }],
    ["files negative", { ...planned, output: { ...output, files: -1 } }],
    ["files fraction", { ...planned, output: { ...output, files: 1.5 } }],
    ["files string", { ...planned, output: { ...output, files: "0" } }],
    ["a send_at without milliseconds", { ...planned, output: { ...output, send_at: "2027-01-15T08:00:00Z" } }],
    ["a send_at with milliseconds", { ...planned, output: { ...output, send_at: "2027-01-15T08:00:00.123Z" } }],
    ["a send_at that is not a time", { ...planned, output: { ...output, send_at: "not a time" } }],
    ["a wrong trust", { ...planned, trust: "trusted" }],
    ["a wrong output trust", { ...planned, output: { ...output, trust: "trusted" } }],
    ["a bad user", { ...planned, user: "nobody" }],
  ]
  for (const [name, value] of cases) {
    const { fake, runtime } = runtimeWithPersonal()
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_schedule_cancel",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_schedule_cancel answered", name)
    assert.equal(error.next, "Plan the cancellation again, then commit the new planId.", name)
    assert.equal(cancels(fake).length, 0, name)
  }
})

test("a signed-in user that changed between schedule cancel plan and commit is ACCOUNT_MISMATCH and nothing is cancelled", async () => {
  const { runtime: plannedRuntime } = runtimeWithWork()
  const planned = await previewCancel(plannedRuntime, { chat: WORK_GROUP, scheduled: 1 }, "work")
  const changedData: FakeAccountData = { ...WORK_CANCEL, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() => commitCancel(runtime, planned, "work"))
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the cancellation was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan the cancellation again from the account that scheduled the message.")
  assert.equal(cancels(changedFake).length, 0)
})

test("a Read-only account refuses schedule cancel plan and commit with SCOPE_MISSING, while the other alias cancels", async () => {
  const personalData = PERSONAL_CANCEL
  const fake = fakeTelegram({ data: { personal: personalData, work: WORK_CANCEL } })
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() =>
    run(readRuntime, "plan_schedule_cancel", { chat: WORK_GROUP, scheduled: 1 }, "work"),
  )
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot cancel a scheduled message')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, SCHEDULE_CANCEL_SHORTFALL)
  assert.equal(cancels(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewCancel(writeRuntime, { chat: WORK_GROUP, scheduled: 1 }, "work")
  const commitError = await refusalOf(() => commitCancel(readRuntime, planned, "work"))
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, SCHEDULE_CANCEL_SHORTFALL)
  assert.equal(cancels(fake).length, 0)

  const personal = await previewCancel(readRuntime, { chat: KAI, scheduled: 1 }, "personal")
  const receipt = await commitCancel(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(cancels(fake)), [
    { method: "cancelScheduled", alias: "personal", input: { chat: KAI, id: 1 } },
  ])
})

test("a schedule cancel wait becomes RATE_LIMITED with its retry time, one cancel call and no changed emission", async () => {
  const { fake, runtime } = runtimeWithPersonal(PERSONAL_CANCEL, { cancelFailures: { personal: mustWait(30) } })
  const planned = await previewCancel(runtime, { chat: KAI, scheduled: 1 })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitCancel(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(cancels(fake).length, 1)
  assert.deepEqual(cancels(fake)[0]?.input, { chat: KAI, id: 1 })
  assert.deepEqual(emitted, [])
})

test("a planted cannotCancel refusal passes through at commit with one cancel call and no changed emission", async () => {
  const planted = cannotCancel(KAI, 1)
  assert.equal(planted.code, "PERMISSION_DENIED")
  assert.equal(planted.what, `Telegram does not let this account cancel the scheduled message 1 in the chat ${KAI}`)
  assert.equal(planted.next, "Tell the person; they can cancel it in Telegram themselves.")
  const { fake, runtime } = runtimeWithPersonal(PERSONAL_CANCEL, { cancelFailures: { personal: planted } })
  const planned = await previewCancel(runtime, { chat: KAI, scheduled: 1 })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitCancel(runtime, planned, "personal", bus))
  assert.equal(error.code, planted.code)
  assert.equal(error.what, planted.what)
  assert.equal(error.next, planted.next)
  assert.equal(cancels(fake).length, 1)
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at schedule cancel plan time and commit", async () => {
  {
    const fake = fakeTelegram({ signedOut: ["work"], data: { work: WORK_CANCEL } })
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat: WORK_GROUP, scheduled: 1 }, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN")
    assert.ok(error.message.includes("telegram-work"))
    assert.equal(error.message.includes("telegram-personal"), false)
    assert.equal(cancels(fake).length, 0)
  }
  {
    const { runtime: writeRuntime } = runtimeWithWork()
    const planned = await previewCancel(writeRuntime, { chat: WORK_GROUP, scheduled: 1 }, "work")
    const fake = fakeTelegram({ signedOut: ["work"], data: { work: WORK_CANCEL } })
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => commitCancel(runtime, planned, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN")
    assert.equal(cancels(fake).length, 0)
  }
})

test("plan_schedule_cancel refuses an own entry whose text is over the sanity bound as plan_delete does", async () => {
  const oldText = "o".repeat(32769)
  const data = withScheduled(PERSONAL, {
    [KAI]: [scheduledEntry(KAI, 1, T1, oldText, { out: true, from: ANA_SENDER })],
  })
  const { fake, runtime } = runtimeWithPersonal(data)
  const error = await refusalOf(() => run(runtime, "plan_schedule_cancel", { chat: KAI, scheduled: 1 }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, "the message 1 has a text of 32769 characters, which is more than this plugin handles")
  assert.equal(error.next, "Ask the person to change it in Telegram.")
  assert.equal(cancels(fake).length, 0)
})

test("the two accounts cancel only their own scheduled entries in a shared chat", async () => {
  const sharedChat = {
    id: SHARED_GROUP,
    kind: "group" as const,
    title: "Shared Team",
    unread: 0,
    mentions: 0,
    members: 2,
  }
  const sharedEntry = scheduledEntry(SHARED_GROUP, 1, T1, "Sent from work.", { out: true, from: BO_SENDER })
  const personalData = withScheduled(
    { ...PERSONAL, chats: [...PERSONAL.chats, sharedChat] },
    { [SHARED_GROUP]: [sharedEntry] },
  )
  const workData = withScheduled({ ...WORK, chats: [...WORK.chats, sharedChat] }, { [SHARED_GROUP]: [sharedEntry] })
  const fake = fakeTelegram({ data: { personal: personalData, work: workData } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const refused = await refusalOf(() =>
    run(runtime, "plan_schedule_cancel", { chat: SHARED_GROUP, scheduled: 1 }, "personal"),
  )
  assert.equal(refused.code, "PERMISSION_DENIED")
  assert.equal(
    refused.what,
    `the scheduled message 1 in the chat ${SHARED_GROUP} was not scheduled by this account's Telegram user, and this plugin changes only the account's own messages`,
  )
  assert.equal(cancels(fake).length, 0)
  const planned = await previewCancel(runtime, { chat: SHARED_GROUP, scheduled: 1 }, "work")
  assert.equal((planned["output"] as Answer)["text"], "Sent from work.")
  await commitCancel(runtime, planned, "work")
  assert.deepEqual(withoutSignal(cancels(fake)), [
    { method: "cancelScheduled", alias: "work", input: { chat: SHARED_GROUP, id: 1 } },
  ])
})
