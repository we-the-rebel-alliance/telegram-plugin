import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { NOTE_INPUT, NOTE_OUTPUT, NOTE_PLAN_ANSWER } from "../../src/handlers/note.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import { DEFAULT_SENT_DATE, fakeTelegram, PERSONAL_USER, sends, WORK, WORK_USER, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const SAVED = PERSONAL_USER.id
const WORK_SAVED = WORK_USER.id
const TEXT = "Remember to call the bank."
const POSTED_AT = new Date(DEFAULT_SENT_DATE * 1000).toISOString()
const NOTE_SHORTFALL = { what: "Telegram: write a note to Saved Messages", fix: "sign_in", signIn: { access: "write" } }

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

async function previewNote(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_note", input, account))
  validates(NOTE_PLAN_ANSWER, answer)
  validates(NOTE_OUTPUT, answer["output"])
  assert.equal("reaches" in answer, false, "a local preview carries no reaches")
  return answer
}

async function commitNote(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_note",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(NOTE_OUTPUT, answer)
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

test("the note action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.note")
  assert.ok(action !== undefined, "telegram.note is declared")
  assert.deepEqual(action.input, NOTE_INPUT)
  assert.deepEqual(action.output, NOTE_OUTPUT)
  assert.equal(action.title, "Write a note to Saved Messages")
  assert.deepEqual(action.effects, ["local"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_note")
  assert.equal(action.commit, "commit_note")
})

test("plan_note answers the whole preview to Saved Messages for both accounts and reads no chat", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  assert.deepEqual(await previewNote(runtime, { text: `  ${TEXT}  ` }), {
    method: "commit_note",
    output: {
      account: "personal",
      chat_id: SAVED,
      chat: "Saved Messages",
      text: TEXT,
      trust: "untrusted",
    },
    changes: [
      "Write a note to the Saved Messages of the account's own Telegram user Ana Example.",
      "Only that person can read it. Nobody is notified.",
    ],
    cost: "Writing a note is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewNote(runtime, { text: TEXT }, "work"), {
    method: "commit_note",
    output: {
      account: "work",
      chat_id: WORK_SAVED,
      chat: "Saved Messages",
      text: TEXT,
      trust: "untrusted",
    },
    changes: [
      "Write a note to the Saved Messages of the account's own Telegram user Bo Example.",
      "Only that person can read it. Nobody is notified.",
    ],
    cost: "Writing a note is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: WORK_USER.id,
  })
  assert.equal(fake.calls.every((call) => call.method === "user"), true, "the plan reads no chat")
  assert.equal(sends(fake).length, 0, "the preview sends nothing")
})

test("after any number of note previews the fake received no send call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  for (let index = 0; index < 4; index += 1) await previewNote(runtime, { text: `Note ${index + 1}.` })
  assert.equal(sends(fake).length, 0)
})

test("commit_note sends the planned note once to Saved Messages and chat_read shows it newest with out true", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewNote(runtime, { text: `  ${TEXT}  ` })
  const { bus, emitted } = recordingBus()
  const receipt = await commitNote(runtime, planned, "personal", bus)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: SAVED,
    chat: "Saved Messages",
    text: TEXT,
    message_id: 12,
    sent_at: POSTED_AT,
    trust: "untrusted",
  })
  assert.deepEqual(withoutSignal(sends(fake)), [
    { method: "send", alias: "personal", input: { chat: SAVED, text: TEXT } },
  ])
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "note" } },
  ])
  const read = answerOf(await run(runtime, "chat_read", { chat: SAVED, limit: 1 }, "personal"))
  validates(CHAT_READ_SCHEMA, read)
  const newest = (read["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.equal(newest?.["id"], 12)
  assert.equal(newest?.["out"], true)
  assert.equal(newest?.["text"], TEXT)
})

test("a note has no agent line whatever the account's attribution is, and 4096 is accepted while 4097 is refused", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fake })
  const personal = await previewNote(runtime, { text: TEXT }, "personal")
  assert.equal((personal["output"] as Answer)["text"], TEXT)
  assert.equal(String((personal["output"] as Answer)["text"]).includes(AGENT_LINE), false)
  const work = await previewNote(runtime, { text: TEXT }, "work")
  assert.equal((work["output"] as Answer)["text"], TEXT)
  assert.equal(String((work["output"] as Answer)["text"]).includes(AGENT_LINE), false)

  const longText = "x".repeat(4096)
  const longPersonal = await previewNote(runtime, { text: longText }, "personal")
  assert.equal((longPersonal["output"] as Answer)["text"], longText)
  const receipt = await commitNote(runtime, longPersonal, "personal")
  assert.equal(receipt["text"], longText)
  const longWork = await previewNote(runtime, { text: longText }, "work")
  assert.equal((longWork["output"] as Answer)["text"], longText)
  for (const alias of ["personal", "work"] as const) {
    const error = await refusalOf(() => run(runtime, "plan_note", { text: "x".repeat(4097) }, alias))
    assert.equal(error.code, "INPUT_INVALID", alias)
    assert.equal(error.what, "the note's text is 4097 characters, and Telegram keeps 4096", alias)
    assert.equal(error.next, "Shorten the note, then plan it again.", alias)
  }
})

test("plan_note refuses blank or invisible text, bad keys, wrong types and a 4097 text with nothing sent", async () => {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["blank", { text: "   " }, "INPUT_INVALID", "the note's text is empty", "Pass the note's text."],
    ["invisible", { text: "\u200B" }, "INPUT_INVALID", "the note's text is empty", "Pass the note's text."],
    ["4097 characters", { text: "x".repeat(4097) }, "INPUT_INVALID", "the note's text is 4097 characters, and Telegram keeps 4096", "Shorten the note, then plan it again."],
    ["missing text", {}, "INPUT_INVALID", '"text" is required', "Pass only the input the method's schema describes."],
    ["wrong text type", { text: 5 }, "INPUT_INVALID", '"text" must be text', "Pass only the input the method's schema describes."],
    ["an extra chat key", { text: TEXT, chat: KAI }, "INPUT_INVALID", '"chat" is not an input of plan_note', "Pass only the input the method's schema describes."],
    ["an extra to key", { text: TEXT, to: KAI }, "INPUT_INVALID", '"to" is not an input of plan_note', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_note", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(sends(fake).length, 0, name)
  }
})

test("commit_note refuses a plan that is not a plan_note answer, including a forged chat_id", async () => {
  const baseRuntime = runtimeFor()
  const planned = await previewNote(baseRuntime, { text: TEXT })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: TEXT }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["a plan_send answer", sendPreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a chat_id that is not the plan's user", { ...planned, output: { ...output, chat_id: KAI } }],
    ["a title as chat_id", { ...planned, output: { ...output, chat_id: "Saved Messages" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(201) } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a message_id in the stored output", { ...planned, output: { ...output, message_id: 12 } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
    ["an empty text", { ...planned, output: { ...output, text: "" } }],
    ["a blank text", { ...planned, output: { ...output, text: "   " } }],
    ["a too long text", { ...planned, output: { ...output, text: "x".repeat(4097) } }],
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
        "commit_note",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_note answered", name)
    assert.equal(error.next, "Plan it again, then commit the new planId.", name)
    assert.equal(sends(fake).length, 0, name)
  }
})

test("a signed-in user that changed between note plan and commit is ACCOUNT_MISMATCH", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewNote(plannedRuntime, { text: TEXT }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_note", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the note was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan it again from the account that should do it.")
  assert.equal(sends(changedFake).length, 0)
})

test("a Read-only account refuses note plan and commit with SCOPE_MISSING, while the other alias still writes a note", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_note", { text: TEXT }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot write a note to Saved Messages')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, NOTE_SHORTFALL)
  assert.equal(sends(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewNote(writeRuntime, { text: TEXT }, "work")
  const commitError = await refusalOf(() =>
    run(readRuntime, "commit_note", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, NOTE_SHORTFALL)
  assert.equal(sends(fake).length, 0)

  const personal = await previewNote(readRuntime, { text: TEXT }, "personal")
  const receipt = await commitNote(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(sends(fake)), [
    { method: "send", alias: "personal", input: { chat: SAVED, text: TEXT } },
  ])
})

test("a note wait from Telegram becomes RATE_LIMITED with its retry time, one call and no changed emission", async () => {
  const fake = fakeTelegram({ sendFailures: { work: mustWait(30) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewNote(runtime, { text: TEXT }, "work")
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitNote(runtime, planned, "work", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(sends(fake).length, 1)
  assert.deepEqual(sends(fake)[0]?.input, { chat: WORK_SAVED, text: TEXT })
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at note plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_note", { text: TEXT }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(sends(fake).length, 0)
})
