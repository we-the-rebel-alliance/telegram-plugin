import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { DRAFT_INPUT, DRAFT_OUTPUT, DRAFT_PLAN_ANSWER } from "../../src/handlers/draft.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import { draftOf, drafts, fakeTelegram, PERSONAL, PERSONAL_USER, WORK, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const PRIYA = "2100101"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const SAVED = PERSONAL_USER.id
const READ_ONLY_CHANNEL = "-1000000600000002"
const TEXT = "Draft words for later."
const DRAFT_SHORTFALL = { what: "Telegram: save a draft", fix: "sign_in", signIn: { access: "write" } }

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

async function previewDraft(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_draft", input, account))
  validates(DRAFT_PLAN_ANSWER, answer)
  validates(DRAFT_OUTPUT, answer["output"])
  assert.equal("reaches" in answer, false, "a local preview carries no reaches")
  return answer
}

async function commitDraft(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_draft",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(DRAFT_OUTPUT, answer)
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

test("the draft action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.draft")
  assert.ok(action !== undefined, "telegram.draft is declared")
  assert.deepEqual(action.input, DRAFT_INPUT)
  assert.deepEqual(action.output, DRAFT_OUTPUT)
  assert.equal(action.title, "Save a draft")
  assert.deepEqual(action.effects, ["local"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_draft")
  assert.equal(action.commit, "commit_draft")
})

test("plan_draft answers the whole preview for a private chat by id and @username, a group and a supergroup", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const privateExpected = {
    method: "commit_draft",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      text: TEXT,
      trust: "untrusted",
    },
    changes: [
      "Save a draft in Kai Example (@kaiexample), as the account's own Telegram user Ana Example. Nothing is sent.",
      "It replaces any draft already in that chat, and it shows on the person's own devices.",
    ],
    cost: "Saving a draft is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewDraft(runtime, { chat: KAI, text: `  ${TEXT}  ` }), privateExpected)
  assert.deepEqual(await previewDraft(runtime, { chat: "  @KaIeXaMpLe  ", text: TEXT }), privateExpected)
  assert.deepEqual(await previewDraft(runtime, { chat: ALPHA_GROUP, text: TEXT }), {
    method: "commit_draft",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      text: TEXT,
      trust: "untrusted",
    },
    changes: [
      "Save a draft in Project Alpha (group, 3 members), as the account's own Telegram user Ana Example. Nothing is sent.",
      "It replaces any draft already in that chat, and it shows on the person's own devices.",
    ],
    cost: "Saving a draft is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewDraft(runtime, { chat: DESIGN, text: TEXT }), {
    method: "commit_draft",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      text: TEXT,
      trust: "untrusted",
    },
    changes: [
      "Save a draft in Project Alpha Design (group, 12 members), as the account's own Telegram user Ana Example. Nothing is sent.",
      "It replaces any draft already in that chat, and it shows on the person's own devices.",
    ],
    cost: "Saving a draft is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal(drafts(fake).length, 0, "the preview saves nothing")
})

test("after any number of draft previews the fake received no saveDraft call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  for (let index = 0; index < 4; index += 1) await previewDraft(runtime, { chat: KAI, text: `Draft ${index + 1}.` })
  assert.equal(drafts(fake).length, 0)
})

test("commit_draft saves the planned text once, draftOf sees it and a second draft replaces it", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewDraft(runtime, { chat: KAI, text: `  ${TEXT}  ` })
  const receipt = await commitDraft(runtime, planned, "personal")
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    text: TEXT,
    saved: true,
    trust: "untrusted",
  })
  assert.deepEqual(withoutSignal(drafts(fake)), [
    { method: "saveDraft", alias: "personal", input: { chat: KAI, text: TEXT } },
  ])
  assert.equal(draftOf(fake, "personal", KAI), TEXT)

  const replacement = await previewDraft(runtime, { chat: KAI, text: "The replacement draft." })
  await commitDraft(runtime, replacement, "personal")
  assert.equal(draftOf(fake, "personal", KAI), "The replacement draft.")
  assert.deepEqual(withoutSignal(drafts(fake)), [
    { method: "saveDraft", alias: "personal", input: { chat: KAI, text: TEXT } },
    { method: "saveDraft", alias: "personal", input: { chat: KAI, text: "The replacement draft." } },
  ])
})

test("a draft has no agent line whatever the account's attribution is, and 4096 is accepted while 4097 is refused", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fake })
  const personal = await previewDraft(runtime, { chat: KAI, text: TEXT }, "personal")
  assert.equal((personal["output"] as Answer)["text"], TEXT)
  assert.equal(String((personal["output"] as Answer)["text"]).includes(AGENT_LINE), false)
  const work = await previewDraft(runtime, { chat: PRIYA, text: TEXT }, "work")
  assert.equal((work["output"] as Answer)["text"], TEXT)
  assert.equal(String((work["output"] as Answer)["text"]).includes(AGENT_LINE), false)

  const longText = "x".repeat(4096)
  const longPersonal = await previewDraft(runtime, { chat: KAI, text: longText }, "personal")
  assert.equal((longPersonal["output"] as Answer)["text"], longText)
  const longReceipt = await commitDraft(runtime, longPersonal, "personal")
  assert.equal(longReceipt["text"], longText)
  assert.equal(draftOf(fake, "personal", KAI), longText)
  const longWork = await previewDraft(runtime, { chat: PRIYA, text: longText }, "work")
  assert.equal((longWork["output"] as Answer)["text"], longText)

  for (const [alias, chat] of [["personal", KAI], ["work", PRIYA]] as const) {
    const error = await refusalOf(() => run(runtime, "plan_draft", { chat, text: "x".repeat(4097) }, alias))
    assert.equal(error.code, "INPUT_INVALID", alias)
    assert.equal(error.what, "the draft's text is 4097 characters, and Telegram keeps 4096", alias)
    assert.equal(error.next, "Shorten the draft, then plan it again.", alias)
  }
})

test("plan_draft refuses a title, me, unknown chats, bad keys, Saved Messages, a read-only channel, blank text and the service chat", async () => {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { chat: "Kai Example", text: TEXT }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A recipient is never a title. Run chats_list and pass the chat's id or @username."],
    ["me", { chat: "me", text: TEXT }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A recipient is never a title. Run chats_list and pass the chat's id or @username."],
    ["unknown chat", { chat: "4040404", text: TEXT }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown username", { chat: "@nobodyhere", text: TEXT }, "INPUT_INVALID", "no chat has the username @nobodyhere", "Run chats_list and pass a chat id or @username from it."],
    ["Saved Messages", { chat: SAVED, text: TEXT }, "INPUT_INVALID", "the recipient is this account's own Saved Messages", "Pass the id or @username of a person, a group or a channel."],
    ["read-only channel", { chat: READ_ONLY_CHANNEL, text: TEXT }, "PERMISSION_DENIED", `Telegram does not let this account write in the chat ${READ_ONLY_CHANNEL}`, "Ask the person where to send it instead."],
    ["blank text", { chat: KAI, text: "   " }, "INPUT_INVALID", "the draft's text is empty", "Pass the draft's text."],
    ["invisible text", { chat: KAI, text: "\u200B" }, "INPUT_INVALID", "the draft's text is empty", "Pass the draft's text."],
    ["missing chat", { text: TEXT }, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["missing text", { chat: KAI }, "INPUT_INVALID", '"text" is required', "Pass only the input the method's schema describes."],
    ["wrong chat type", { chat: 5, text: TEXT }, "INPUT_INVALID", '"chat" must be text', "Pass only the input the method's schema describes."],
    ["wrong text type", { chat: KAI, text: 5 }, "INPUT_INVALID", '"text" must be text', "Pass only the input the method's schema describes."],
    ["chat too long", { chat: "a".repeat(35), text: TEXT }, "INPUT_INVALID", '"chat" must be 1 to 34 characters', "Pass only the input the method's schema describes."],
    ["extra key", { chat: KAI, text: TEXT, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_draft', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_draft", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(drafts(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor()
  const serviceId = await refusalOf(() => run(runtime, "plan_draft", { chat: SERVICE_CHAT_ID, text: TEXT }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_draft", { chat: "4040404", text: TEXT }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_draft", { chat: `@${service.username}`, text: TEXT }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_draft", { chat: "@nobodyhere", text: TEXT }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )
})

test("changed is emitted with reason draft for a group and both capabilities for a private chat", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewDraft(runtime, { chat: ALPHA_GROUP, text: TEXT })
    const { bus, emitted } = recordingBus()
    await commitDraft(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "draft" } },
    ])
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewDraft(runtime, { chat: KAI, text: TEXT })
    const { bus, emitted } = recordingBus()
    await commitDraft(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "draft" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "draft" } },
    ])
  }
})

test("commit_draft refuses a plan that is not a plan_draft answer", async () => {
  const baseRuntime = runtimeFor()
  const planned = await previewDraft(baseRuntime, { chat: KAI, text: TEXT })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: TEXT }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["a plan_send answer", sendPreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["Saved Messages as chat_id", { ...planned, output: { ...output, chat_id: SAVED } }],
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
        "commit_draft",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_draft answered", name)
    assert.equal(error.next, "Plan it again, then commit the new planId.", name)
    assert.equal(drafts(fake).length, 0, name)
  }
})

test("a signed-in user that changed between draft plan and commit is ACCOUNT_MISMATCH", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewDraft(plannedRuntime, { chat: PRIYA, text: TEXT }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_draft", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the draft was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan it again from the account that should do it.")
  assert.equal(drafts(changedFake).length, 0)
})

test("a Read-only account refuses draft plan and commit with SCOPE_MISSING, while the other alias still saves a draft", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_draft", { chat: PRIYA, text: TEXT }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot save a draft')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, DRAFT_SHORTFALL)
  assert.equal(drafts(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewDraft(writeRuntime, { chat: PRIYA, text: TEXT }, "work")
  const commitError = await refusalOf(() =>
    run(readRuntime, "commit_draft", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, DRAFT_SHORTFALL)
  assert.equal(drafts(fake).length, 0)

  const personal = await previewDraft(readRuntime, { chat: KAI, text: TEXT }, "personal")
  const receipt = await commitDraft(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(drafts(fake)), [
    { method: "saveDraft", alias: "personal", input: { chat: KAI, text: TEXT } },
  ])
})

test("a draft wait from Telegram becomes RATE_LIMITED with its retry time, one call and no changed emission", async () => {
  const fake = fakeTelegram({ draftFailures: { personal: mustWait(30) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewDraft(runtime, { chat: KAI, text: TEXT })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitDraft(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(drafts(fake).length, 1)
  assert.deepEqual(drafts(fake)[0]?.input, { chat: KAI, text: TEXT })
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at draft plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_draft", { chat: PRIYA, text: TEXT }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(drafts(fake).length, 0)
})
