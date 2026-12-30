import assert from "node:assert/strict"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { POLL_INPUT, POLL_OUTPUT, POLL_PLAN_ANSWER } from "../../src/handlers/poll.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramPort } from "../../src/provider/port.ts"
import { badPoll, cannotPoll, mustWait } from "../../src/provider/telegram.ts"
import { DEFAULT_SENT_DATE, fakeTelegram, PERSONAL, PERSONAL_USER, pollCalls, sends, WORK, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const PRIYA = "2100101"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const SAVED = PERSONAL_USER.id
const WORK_GROUP = "-1000000700000001"
const QUESTION = "Which day works for the release?"
const POSTED_QUESTION = `${QUESTION} ${AGENT_LINE}`
const POLL_CHANGE =
  "Everyone in the chat can vote and is notified. The question ends with the line that says an agent sent it, unless the account turned that line off. The poll cannot be changed from here. This plugin never votes."
const OPTIONS = ["Tuesday", "Thursday"]
const SENT_AT = new Date(DEFAULT_SENT_DATE * 1000).toISOString()
const POLL_SHORTFALL = { what: "Telegram: create a poll", fix: "sign_in", signIn: { access: "write" } }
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

async function previewPoll(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_poll", input, account))
  validates(POLL_PLAN_ANSWER, answer)
  validates(POLL_OUTPUT, answer["output"])
  return answer
}

async function commitPoll(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_poll",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(POLL_OUTPUT, answer)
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

test("the poll action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.poll")
  assert.ok(action !== undefined, "telegram.poll is declared")
  assert.deepEqual(action.input, POLL_INPUT)
  assert.deepEqual(action.output, POLL_OUTPUT)
  assert.equal(action.title, "Create a poll")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_poll")
  assert.equal(action.commit, "commit_poll")
  const input = POLL_INPUT["properties"] as Record<string, Record<string, unknown>>
  assert.equal(input["multiple"]?.["default"], false)
  assert.equal(input["anonymous"]?.["default"], true)
})

test("plan_poll answers the whole preview for a group, a supergroup by id and @username and a private chat, with defaults and the other choices", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const privateExpected = {
    method: "commit_poll",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      question: POSTED_QUESTION,
      options: OPTIONS,
      multiple: false,
      anonymous: true,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      "Create a poll in Kai Example (@kaiexample), as the account's own Telegram user Ana Example: an anonymous poll with 2 options, one answer each.",
      POLL_CHANGE,
    ],
    cost: "Creating a poll is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewPoll(runtime, { to: KAI, question: `  ${QUESTION}  `, options: [" Tuesday ", "Thursday "] }), privateExpected)
  assert.deepEqual(await previewPoll(runtime, { to: "  @KaIeXaMpLe  ", question: QUESTION, options: OPTIONS }), privateExpected)
  assert.deepEqual(await previewPoll(runtime, { to: ALPHA_GROUP, question: QUESTION, options: OPTIONS }), {
    method: "commit_poll",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      question: POSTED_QUESTION,
      options: OPTIONS,
      multiple: false,
      anonymous: true,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" }],
    changes: [
      "Create a poll in Project Alpha (group, 3 members), as the account's own Telegram user Ana Example: an anonymous poll with 2 options, one answer each.",
      POLL_CHANGE,
    ],
    cost: "Creating a poll is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  const supergroupExpected = {
    method: "commit_poll",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      question: POSTED_QUESTION,
      options: OPTIONS,
      multiple: false,
      anonymous: true,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${DESIGN}`, label: "Project Alpha Design (group, 12 members)" }],
    changes: [
      "Create a poll in Project Alpha Design (group, 12 members), as the account's own Telegram user Ana Example: an anonymous poll with 2 options, one answer each.",
      POLL_CHANGE,
    ],
    cost: "Creating a poll is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewPoll(runtime, { to: DESIGN, question: QUESTION, options: OPTIONS }), supergroupExpected)
  assert.deepEqual(await previewPoll(runtime, { to: "  @AlPhA_DeSiGn  ", question: QUESTION, options: OPTIONS }), supergroupExpected)

  const publicExpected = {
    ...privateExpected,
    output: { ...(privateExpected["output"] as Answer), multiple: true, anonymous: false },
    changes: [
      "Create a poll in Kai Example (@kaiexample), as the account's own Telegram user Ana Example: a public poll with 2 options, several answers allowed.",
      POLL_CHANGE,
    ],
  }
  assert.deepEqual(
    await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS, multiple: true, anonymous: false }),
    publicExpected,
  )
  assert.equal(pollCalls(fake).length, 0, "previews create no poll")
  assert.equal(sends(fake).length, 0, "previews send nothing")
})

test("after any number of poll previews the fake received no createPoll call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  for (let index = 0; index < 4; index += 1) {
    await previewPoll(runtime, { to: KAI, question: `Question ${index + 1}?`, options: OPTIONS })
  }
  assert.equal(pollCalls(fake).length, 0)
})

test("plan_poll refuses bad options, questions, booleans, keys and recipients, creating nothing", async () => {
  const readOnly = readOnlyPersonal()
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["1 option", { to: KAI, question: QUESTION, options: ["Only"] }, "INPUT_INVALID", '"options" must have 2 to 10 items', "Pass only the input the method's schema describes."],
    ["11 options", { to: KAI, question: QUESTION, options: Array.from({ length: 11 }, (_, index) => `Option ${index + 1}`) }, "INPUT_INVALID", '"options" must have 2 to 10 items', "Pass only the input the method's schema describes."],
    ["empty option", { to: KAI, question: QUESTION, options: ["Yes", "   "] }, "INPUT_INVALID", "the poll's option 2 is empty", "Pass 2 to 10 different options."],
    ["invisible option", { to: KAI, question: QUESTION, options: ["\u200B", "No"] }, "INPUT_INVALID", "the poll's option 1 is empty", "Pass 2 to 10 different options."],
    ["option of 101", { to: KAI, question: QUESTION, options: ["Yes", "x".repeat(101)] }, "INPUT_INVALID", "the poll's option 2 is 101 characters, and Telegram keeps 100", "Shorten the option, then plan it again."],
    ["raw option of 101 with leading spaces", { to: KAI, question: QUESTION, options: ["Yes", `  ${"x".repeat(99)}`] }, "INPUT_INVALID", "the poll's option 2 is 101 characters, and Telegram keeps 100", "Shorten the option, then plan it again."],
    ["blank-looking option", { to: KAI, question: QUESTION, options: ["\u3164", "No"] }, "INPUT_INVALID", "the poll's option 1 is empty", "Pass 2 to 10 different options."],
    ["options equal after a variation selector", { to: KAI, question: QUESTION, options: ["Yes", "Yes\uFE0F"] }, "INPUT_INVALID", 'the options "Yes" appears twice', "Pass 2 to 10 different options."],
    ["options equal after a grapheme joiner", { to: KAI, question: QUESTION, options: ["Yes", "Y\u034Fes"] }, "INPUT_INVALID", 'the options "Yes" appears twice', "Pass 2 to 10 different options."],
    ["question of 256", { to: KAI, question: "q".repeat(256), options: OPTIONS }, "INPUT_INVALID", "the poll's question is 256 characters, and this plugin keeps 255", "Shorten the question, then plan it again."],
    ["question of 256 with a leading space", { to: KAI, question: ` ${"q".repeat(255)}`, options: OPTIONS }, "INPUT_INVALID", "the poll's question is 256 characters, and this plugin keeps 255", "Shorten the question, then plan it again."],
    ["empty question", { to: KAI, question: "   ", options: OPTIONS }, "INPUT_INVALID", "the poll's question is empty", "Pass the poll's question."],
    ["invisible question", { to: KAI, question: "\u200B", options: OPTIONS }, "INPUT_INVALID", "the poll's question is empty", "Pass the poll's question."],
    ["two equal options", { to: KAI, question: QUESTION, options: ["Yes", "Yes"] }, "INPUT_INVALID", 'the options "Yes" appears twice', "Pass 2 to 10 different options."],
    ["two options equal after trim", { to: KAI, question: QUESTION, options: ["Yes", "  Yes  "] }, "INPUT_INVALID", 'the options "Yes" appears twice', "Pass 2 to 10 different options."],
    ["two options equal after an invisible character", { to: KAI, question: QUESTION, options: ["Yes", "Yes\u200B"] }, "INPUT_INVALID", 'the options "Yes" appears twice', "Pass 2 to 10 different options."],
    ["two options equal after Unicode normalisation", { to: KAI, question: QUESTION, options: ["caf\u00e9", "cafe\u0301"] }, "INPUT_INVALID", 'the options "caf\u00e9" appears twice', "Pass 2 to 10 different options."],
    ["two options equal after an invisible character before a combining mark", { to: KAI, question: QUESTION, options: ["\u00e9", "e\u200B\u0301"] }, "INPUT_INVALID", 'the options "\u00e9" appears twice', "Pass 2 to 10 different options."],
    ["two options equal after whitespace collapse", { to: KAI, question: QUESTION, options: ["a  b", "a b"] }, "INPUT_INVALID", 'the options "a b" appears twice', "Pass 2 to 10 different options."],
    ["options not an array", { to: KAI, question: QUESTION, options: "Yes, No" }, "INPUT_INVALID", '"options" must be an array', "Pass only the input the method's schema describes."],
    ["number among options", { to: KAI, question: QUESTION, options: ["Yes", 2] }, "INPUT_INVALID", '"options[1]" must be text', "Pass only the input the method's schema describes."],
    ["multiple as a string", { to: KAI, question: QUESTION, options: OPTIONS, multiple: "yes" }, "INPUT_INVALID", '"multiple" must be true or false', "Pass only the input the method's schema describes."],
    ["anonymous as a string", { to: KAI, question: QUESTION, options: OPTIONS, anonymous: "no" }, "INPUT_INVALID", '"anonymous" must be true or false', "Pass only the input the method's schema describes."],
    ["extra key", { to: KAI, question: QUESTION, options: OPTIONS, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_poll', "Pass only the input the method's schema describes."],
    ["missing to", { question: QUESTION, options: OPTIONS }, "INPUT_INVALID", '"to" is required', "Pass only the input the method's schema describes."],
    ["missing question", { to: KAI, options: OPTIONS }, "INPUT_INVALID", '"question" is required', "Pass only the input the method's schema describes."],
    ["missing options", { to: KAI, question: QUESTION }, "INPUT_INVALID", '"options" is required', "Pass only the input the method's schema describes."],
    ["a title", { to: "Kai Example", question: QUESTION, options: OPTIONS }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A recipient is never a title. Run chats_list and pass the chat's id or @username."],
    ["me", { to: "me", question: QUESTION, options: OPTIONS }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A recipient is never a title. Run chats_list and pass the chat's id or @username."],
    ["Saved Messages", { to: SAVED, question: QUESTION, options: OPTIONS }, "INPUT_INVALID", "the recipient is this account's own Saved Messages", "Pass the id or @username of a person, a group or a channel."],
    ["unknown id", { to: "4040404", question: QUESTION, options: OPTIONS }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["read-only channel", { to: readOnly.id, question: QUESTION, options: OPTIONS }, "PERMISSION_DENIED", `Telegram does not let this account write in the chat ${readOnly.id}`, "Ask the person where to send it instead."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_poll", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(pollCalls(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor()
  const serviceId = await refusalOf(() => run(runtime, "plan_poll", { to: SERVICE_CHAT_ID, question: QUESTION, options: OPTIONS }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_poll", { to: "4040404", question: QUESTION, options: OPTIONS }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"), unknownId.message.replaceAll("4040404", "<id>"))
  const serviceName = await refusalOf(() => run(runtime, "plan_poll", { to: `@${service.username}`, question: QUESTION, options: OPTIONS }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_poll", { to: "@nobodyhere", question: QUESTION, options: OPTIONS }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )
})

test("plan_poll accepts exactly 2 and 10 options, a question of 255 with the line and an option of 100", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const longest = "Q".repeat(255 - AGENT_LINE.length - 1)
  const two = await previewPoll(runtime, { to: KAI, question: longest, options: ["A".repeat(100), "B"] })
  assert.equal((two["output"] as Answer)["question"], `${longest} ${AGENT_LINE}`)
  assert.deepEqual((two["output"] as Answer)["options"], ["A".repeat(100), "B"])
  const tenOptions = Array.from({ length: 10 }, (_, index) => `Option ${index + 1}`)
  const ten = await previewPoll(runtime, { to: KAI, question: QUESTION, options: tenOptions })
  assert.deepEqual((ten["output"] as Answer)["options"], tenOptions)
  assert.equal(pollCalls(fake).length, 0)
})

test("plan_poll accepts two options that differ only by case", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const accepted = await previewPoll(runtime, { to: KAI, question: QUESTION, options: ["Yes", "yes"] })
  assert.deepEqual((accepted["output"] as Answer)["options"], ["Yes", "yes"])
  assert.equal(pollCalls(fake).length, 0)
})

test("poll options keep tag characters and ideographic variation selectors distinct", async () => {
  const england = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"
  const scotland = "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}"
  const base = "\u845B"
  const variant = "\u845B\u{E0100}"
  for (const options of [
    [england, scotland],
    [base, variant],
  ]) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options })
    assert.deepEqual((planned["output"] as Answer)["options"], options)
    const receipt = await commitPoll(runtime, planned)
    assert.deepEqual(receipt["options"], options)
    assert.deepEqual(withoutSignal(pollCalls(fake)), [
      {
        method: "createPoll",
        alias: "personal",
        input: { chat: KAI, question: POSTED_QUESTION, options, multiple: false, anonymous: true },
      },
    ])
  }
})

test("commit_poll creates exactly the planned poll once, sends nothing, and poll_read shows zero voters", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question: `  ${QUESTION}  `, options: [" Tuesday ", "Thursday "] })
  const receipt = await commitPoll(runtime, planned)
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    {
      method: "createPoll",
      alias: "personal",
      input: { chat: KAI, question: POSTED_QUESTION, options: OPTIONS, multiple: false, anonymous: true },
    },
  ])
  assert.equal(sends(fake).length, 0)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: KAI,
    chat: "Kai Example",
    question: POSTED_QUESTION,
    options: OPTIONS,
    multiple: false,
    anonymous: true,
    message_id: 12,
    sent_at: SENT_AT,
    trust: "untrusted",
  })
  const read = answerOf(await run(runtime, "poll_read", { chat: KAI, message: 12 }, "personal"))
  assert.deepEqual(read, {
    chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
    message_id: 12,
    question: POSTED_QUESTION,
    options: [
      { text: "Tuesday", voters: 0 },
      { text: "Thursday", voters: 0 },
    ],
    total_voters: 0,
    closed: false,
    multiple: false,
    anonymous: true,
    quiz: false,
    trust: "untrusted",
  })
  const chatRead = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 1 }, "personal"))
  validates(CHAT_READ_SCHEMA, chatRead)
  const newest = (chatRead["messages"] as ReadonlyArray<Record<string, unknown>>)[0]
  assert.equal(newest?.["id"], 12)
  assert.equal(newest?.["text"], "")
  assert.equal(newest?.["out"], true)
})

test("the default poll question ends with the agent line after one space, and attribution false turns it off for that alias alone", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(
    { accounts: { work: { attribution: false }, personal: {} } },
    { provider: fake },
  )
  const personal = await previewPoll(runtime, { to: KAI, question: `  ${QUESTION}  `, options: OPTIONS }, "personal")
  assert.equal((personal["output"] as Answer)["question"], POSTED_QUESTION)
  assert.deepEqual((personal["output"] as Answer)["options"], OPTIONS)
  const personalReceipt = await commitPoll(runtime, personal, "personal")
  assert.equal(personalReceipt["question"], POSTED_QUESTION)
  const work = await previewPoll(runtime, { to: PRIYA, question: QUESTION, options: OPTIONS }, "work")
  assert.equal((work["output"] as Answer)["question"], QUESTION)
  const workReceipt = await commitPoll(runtime, work, "work")
  assert.equal(workReceipt["question"], QUESTION)
  const called = withoutSignal(pollCalls(fake))
  assert.deepEqual(called, [
    { method: "createPoll", alias: "personal", input: { chat: KAI, question: POSTED_QUESTION, options: OPTIONS, multiple: false, anonymous: true } },
    { method: "createPoll", alias: "work", input: { chat: PRIYA, question: QUESTION, options: OPTIONS, multiple: false, anonymous: true } },
  ])
  for (const call of pollCalls(fake)) {
    const options = (call.input as Answer)["options"] as readonly string[]
    assert.equal(options.some((option) => option.includes(AGENT_LINE)), false)
    assert.equal(Object.hasOwn(call.input as Answer, "text"), false)
  }
})

test("a poll question that already ends with the agent line is not doubled, also after a zero-width space", async () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    ["plain", POSTED_QUESTION, POSTED_QUESTION],
    ["spaced", `  ${POSTED_QUESTION}  `, POSTED_QUESTION],
    ["zero-width", `${POSTED_QUESTION}\u200B`, POSTED_QUESTION],
    ["soft hyphen", `${POSTED_QUESTION}\u00AD`, POSTED_QUESTION],
  ]
  for (const [name, input, expected] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: KAI, question: input, options: OPTIONS })
    assert.equal((planned["output"] as Answer)["question"], expected, name)
    const receipt = await commitPoll(runtime, planned)
    assert.equal(receipt["question"], expected, name)
    assert.deepEqual(
      withoutSignal(pollCalls(fake)),
      [
        {
          method: "createPoll",
          alias: "personal",
          input: { chat: KAI, question: expected, options: OPTIONS, multiple: false, anonymous: true },
        },
      ],
      name,
    )
  }
})

test("a poll question ending with a space and the agent line at exactly 255 is accepted and posted unchanged", async () => {
  const question = `${"q".repeat(255 - AGENT_LINE.length - 1)} ${AGENT_LINE}`
  assert.equal(question.length, 255)
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question, options: OPTIONS })
  assert.equal((planned["output"] as Answer)["question"], question)
  const receipt = await commitPoll(runtime, planned)
  assert.equal(receipt["question"], question)
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    {
      method: "createPoll",
      alias: "personal",
      input: { chat: KAI, question, options: OPTIONS, multiple: false, anonymous: true },
    },
  ])
})

test("a poll question with the agent line glued to a word gets the real line appended", async () => {
  const glued = `This poll was not${AGENT_LINE}`
  const expected = `${glued} ${AGENT_LINE}`
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question: glued, options: OPTIONS })
  assert.equal((planned["output"] as Answer)["question"], expected)
  const receipt = await commitPoll(runtime, planned)
  assert.equal(receipt["question"], expected)
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    {
      method: "createPoll",
      alias: "personal",
      input: { chat: KAI, question: expected, options: OPTIONS, multiple: false, anonymous: true },
    },
  ])
})

test("a poll question that is only the agent line is refused as empty with attribution on or off", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_poll", { to: KAI, question: AGENT_LINE, options: OPTIONS }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, "the poll's question is empty")
    assert.equal(error.next, "Pass the poll's question.")
    assert.equal(pollCalls(fake).length, 0)
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_poll", { to: PRIYA, question: AGENT_LINE, options: OPTIONS }, "work"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, "the poll's question is empty")
    assert.equal(error.next, "Pass the poll's question.")
    assert.equal(pollCalls(fake).length, 0)
  }
})

test("blank-looking poll questions are refused as empty", async () => {
  for (const question of ["\u3164", "\u2800", "\u{E0020}", `\u3164 ${AGENT_LINE}`]) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_poll", { to: KAI, question, options: OPTIONS }, "personal"))
    assert.equal(error.code, "INPUT_INVALID", JSON.stringify(question))
    assert.equal(error.what, "the poll's question is empty", JSON.stringify(question))
    assert.equal(error.next, "Pass the poll's question.", JSON.stringify(question))
    assert.equal(pollCalls(fake).length, 0, JSON.stringify(question))
  }
})

test("a poll question keeps a variation selector inside emoji", async () => {
  const question = "Lunch \u2764\uFE0F?"
  const expected = `${question} ${AGENT_LINE}`
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question, options: OPTIONS })
  assert.equal((planned["output"] as Answer)["question"], expected)
  const receipt = await commitPoll(runtime, planned)
  assert.equal(receipt["question"], expected)
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    {
      method: "createPoll",
      alias: "personal",
      input: { chat: KAI, question: expected, options: OPTIONS, multiple: false, anonymous: true },
    },
  ])
})

test("plan_poll refuses a question or an option that holds a text direction control character", async () => {
  const controls = [
    "\u202A",
    "\u202B",
    "\u202C",
    "\u202D",
    "\u202E",
    "\u2066",
    "\u2067",
    "\u2068",
    "\u2069",
    "\u200E",
    "\u200F",
    "\u061C",
  ]
  for (const control of controls) {
    for (const input of [
      { to: KAI, question: `Lunch?${control}`, options: OPTIONS },
      { to: KAI, question: QUESTION, options: [`Yes${control}`, "No"] },
    ]) {
      const fake = fakeTelegram()
      const runtime = runtimeFor(undefined, { provider: fake })
      const error = await refusalOf(() => run(runtime, "plan_poll", input, "personal"))
      assert.equal(error.code, "INPUT_INVALID", JSON.stringify(control))
      assert.equal(
        error.what,
        "the poll's question or an option holds a text direction control character",
        JSON.stringify(control),
      )
      assert.equal(error.next, "Remove it, then plan the poll again.", JSON.stringify(control))
      assert.equal(pollCalls(fake).length, 0, JSON.stringify(control))
    }
  }
})

test("a poll question with an invisible character before the agent line is cleaned and gets the real line appended", async () => {
  const cases: ReadonlyArray<readonly [string, string, string]> = [
    [
      "zero-width no-break space",
      `This poll was not\uFEFF${AGENT_LINE}`,
      `This poll was not${AGENT_LINE} ${AGENT_LINE}`,
    ],
    ["hair space", `This poll was not\u200A${AGENT_LINE}`, `This poll was not ${AGENT_LINE}`],
    ["line separator", `This poll was not\u2028${AGENT_LINE}`, `This poll was not ${AGENT_LINE}`],
  ]
  for (const [name, input, expected] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: KAI, question: input, options: OPTIONS })
    assert.equal((planned["output"] as Answer)["question"], expected, name)
    const receipt = await commitPoll(runtime, planned)
    assert.equal(receipt["question"], expected, name)
    assert.deepEqual(
      withoutSignal(pollCalls(fake)),
      [
        {
          method: "createPoll",
          alias: "personal",
          input: { chat: KAI, question: expected, options: OPTIONS, multiple: false, anonymous: true },
        },
      ],
      name,
    )
  }
})

test("a poll question of an invisible character, a space and the agent line is refused as empty", async () => {
  for (const question of [`\u00AD ${AGENT_LINE}`, `\u200B ${AGENT_LINE}`]) {
    for (const [alias, runtime, to] of [
      ["personal", runtimeFor(undefined, { provider: fakeTelegram() }), KAI],
      ["work", runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fakeTelegram() }), PRIYA],
    ] as const) {
      const error = await refusalOf(() => run(runtime, "plan_poll", { to, question, options: OPTIONS }, alias))
      assert.equal(error.code, "INPUT_INVALID", JSON.stringify(question))
      assert.equal(error.what, "the poll's question is empty", JSON.stringify(question))
      assert.equal(error.next, "Pass the poll's question.", JSON.stringify(question))
      assert.equal(pollCalls((runtime as unknown as { provider: ReturnType<typeof fakeTelegram> }).provider).length, 0)
    }
  }
})

test("line breaks and repeated spaces in a poll question become one space", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const expected = `Lunch? Today ${AGENT_LINE}`
  const planned = await previewPoll(runtime, { to: KAI, question: "Lunch?\n\n\nToday", options: OPTIONS })
  assert.equal((planned["output"] as Answer)["question"], expected)
  const receipt = await commitPoll(runtime, planned)
  assert.equal(receipt["question"], expected)
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    {
      method: "createPoll",
      alias: "personal",
      input: { chat: KAI, question: expected, options: OPTIONS, multiple: false, anonymous: true },
    },
  ])
})

test("a tab or a no-break space before a typed line counts as present once cleaned", async () => {
  for (const gap of ["\t", "\u00A0"]) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const expected = `${QUESTION} ${AGENT_LINE}`
    const input = `${QUESTION}${gap}${AGENT_LINE}`
    const planned = await previewPoll(runtime, { to: KAI, question: input, options: OPTIONS })
    assert.equal((planned["output"] as Answer)["question"], expected, JSON.stringify(gap))
    const receipt = await commitPoll(runtime, planned)
    assert.equal(receipt["question"], expected, JSON.stringify(gap))
    assert.deepEqual(
      withoutSignal(pollCalls(fake)),
      [
        {
          method: "createPoll",
          alias: "personal",
          input: { chat: KAI, question: expected, options: OPTIONS, multiple: false, anonymous: true },
        },
      ],
      JSON.stringify(gap),
    )
  }
})

test("a poll option with a line break becomes one space in the preview and the port call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: ["a\n b", "No"] })
  assert.deepEqual((planned["output"] as Answer)["options"], ["a b", "No"])
  const receipt = await commitPoll(runtime, planned)
  assert.deepEqual(receipt["options"], ["a b", "No"])
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    {
      method: "createPoll",
      alias: "personal",
      input: { chat: KAI, question: POSTED_QUESTION, options: ["a b", "No"], multiple: false, anonymous: true },
    },
  ])
})

test("the question with the agent line must fit 255 UTF-16 code units", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const longest = "q".repeat(255 - AGENT_LINE.length - 1)
  const accepted = await previewPoll(runtime, { to: KAI, question: longest, options: OPTIONS })
  assert.equal((accepted["output"] as Answer)["question"], `${longest} ${AGENT_LINE}`)
  assert.equal(((accepted["output"] as Answer)["question"] as string).length, 255)
  const overWord = "q".repeat(255 - AGENT_LINE.length)
  const error = await refusalOf(() => run(runtime, "plan_poll", { to: KAI, question: overWord, options: OPTIONS }, "personal"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(
    error.what,
    "the poll's question is 256 characters with the line that says an agent sent it, and this plugin keeps 255",
  )
  assert.equal(error.next, "Shorten the question, then plan it again.")
  const raw255 = "q".repeat(255)
  const rawError = await refusalOf(() => run(runtime, "plan_poll", { to: KAI, question: raw255, options: OPTIONS }, "personal"))
  assert.equal(rawError.code, "INPUT_INVALID")
  assert.equal(
    rawError.what,
    "the poll's question is 286 characters with the line that says an agent sent it, and this plugin keeps 255",
  )
  assert.equal(rawError.next, "Shorten the question, then plan it again.")
  const offRuntime = runtimeFor({ accounts: { work: { attribution: false }, personal: {} } }, { provider: fake })
  const offAccepted = await previewPoll(offRuntime, { to: PRIYA, question: raw255, options: OPTIONS }, "work")
  assert.equal((offAccepted["output"] as Answer)["question"], raw255)
  assert.equal(pollCalls(fake).length, 0)
})

test("commit_poll posts the planned question unchanged when attribution is off at commit time", async () => {
  const fake = fakeTelegram()
  const planRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(planRuntime, { to: KAI, question: QUESTION, options: OPTIONS }, "personal")
  const commitRuntime = runtimeFor({ accounts: { personal: { attribution: false }, work: {} } }, { provider: fake })
  const receipt = await commitPoll(commitRuntime, planned, "personal")
  assert.equal(receipt["question"], POSTED_QUESTION)
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    { method: "createPoll", alias: "personal", input: { chat: KAI, question: POSTED_QUESTION, options: OPTIONS, multiple: false, anonymous: true } },
  ])
})

test("commit_poll answers when the port returns a bad date or id, calls createPoll once and still emits changed", async () => {
  const wantEvents = [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "poll" } },
    { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "poll" } },
  ]
  for (const date of [Number.NaN, 1e20, "1800000000"] as readonly unknown[]) {
    const base = fakeTelegram()
    const port: TelegramPort = {
      ...base,
      async createPoll(alias, input, signal) {
        const sent = await base.createPoll(alias, input, signal)
        return { id: sent.id, date: date as number }
      },
    }
    const runtime = runtimeFor(undefined, { provider: port })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    const receipt = await commitPoll(runtime, planned, "personal", bus)
    assert.equal("sent_at" in receipt, false, String(date))
    assert.equal(receipt["message_id"], 12, String(date))
    assert.equal(pollCalls(base).length, 1, String(date))
    assert.deepEqual(emitted, wantEvents, String(date))
  }
  for (const id of [0, -1, 1.5, 2147483648, "12"] as readonly unknown[]) {
    const base = fakeTelegram()
    const port: TelegramPort = {
      ...base,
      async createPoll(alias, input, signal) {
        const sent = await base.createPoll(alias, input, signal)
        return { id: id as number, date: sent.date }
      },
    }
    const runtime = runtimeFor(undefined, { provider: port })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    const receipt = await commitPoll(runtime, planned, "personal", bus)
    assert.equal("message_id" in receipt, false, String(id))
    assert.equal(receipt["sent_at"], SENT_AT, String(id))
    assert.equal(pollCalls(base).length, 1, String(id))
    assert.deepEqual(emitted, wantEvents, String(id))
  }
})

test("commit_poll answers when the port resolves undefined or null after the write", async () => {
  const wantEvents = [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "poll" } },
    { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "poll" } },
  ]
  for (const empty of [undefined, null] as readonly unknown[]) {
    const base = fakeTelegram()
    let calls = 0
    const port: TelegramPort = {
      ...base,
      async createPoll(alias, input, signal) {
        calls += 1
        await base.createPoll(alias, input, signal)
        return empty as { id: number; date: number }
      },
    }
    const runtime = runtimeFor(undefined, { provider: port })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    const receipt = await commitPoll(runtime, planned, "personal", bus)
    assert.equal(calls, 1, String(empty))
    assert.equal(pollCalls(base).length, 1, String(empty))
    assert.equal("message_id" in receipt, false, String(empty))
    assert.equal("sent_at" in receipt, false, String(empty))
    assert.deepEqual(emitted, wantEvents, String(empty))
  }
})

test("commit_poll emits changed with reason poll for a group, both capabilities for a private chat and nothing when the write fails", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: ALPHA_GROUP, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    await commitPoll(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "poll" } },
    ])
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    await commitPoll(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "poll" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "poll" } },
    ])
  }
  {
    const fake = fakeTelegram({ pollFailures: { personal: mustWait(30) } })
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    const error = await refusalOf(() => commitPoll(runtime, planned, "personal", bus))
    assert.equal(error.code, "RATE_LIMITED")
    assert.deepEqual(emitted, [])
  }
})

test("commit_poll refuses a stored plan that is missing, another action's plan or not a plan_poll answer", async () => {
  const baseRuntime = runtimeFor()
  const planned = await previewPoll(baseRuntime, { to: KAI, question: QUESTION, options: OPTIONS })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: "Hello" }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["a plan_send answer", sendPreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a title as chat_id", { ...planned, output: { ...output, chat_id: "Kai Example" } }],
    ["a chat_id with a leading zero", { ...planned, output: { ...output, chat_id: "02000101" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(201) } }],
    ["one option", { ...planned, output: { ...output, options: ["Only"] } }],
    ["eleven options", { ...planned, output: { ...output, options: Array.from({ length: 11 }, (_, index) => `Option ${index + 1}`) } }],
    ["equal options", { ...planned, output: { ...output, options: ["Yes", "Yes"] } }],
    ["an invisible option", { ...planned, output: { ...output, options: ["Yes", "\u200B"] } }],
    ["an option with surrounding spaces", { ...planned, output: { ...output, options: [" Yes ", "No"] } }],
    ["an option with a leading space", { ...planned, output: { ...output, options: ["Yes", " Yes"] } }],
    ["options equal after an invisible character", { ...planned, output: { ...output, options: ["Yes", "Yes\u200B"] } }],
    ["options equal after Unicode normalisation", { ...planned, output: { ...output, options: ["caf\u00e9", "cafe\u0301"] } }],
    ["options equal after an invisible character before a combining mark", { ...planned, output: { ...output, options: ["\u00e9", "e\u200B\u0301"] } }],
    ["options equal after whitespace collapse", { ...planned, output: { ...output, options: ["a  b", "a b"] } }],
    ["a blank option", { ...planned, output: { ...output, options: ["Yes", "   "] } }],
    ["a too long option", { ...planned, output: { ...output, options: ["Yes", "x".repeat(101)] } }],
    ["a blank question", { ...planned, output: { ...output, question: "   " } }],
    ["an invisible question", { ...planned, output: { ...output, question: "\u200B" } }],
    ["a question with a direction control", { ...planned, output: { ...output, question: "Lunch?\u202E" } }],
    ["an option with a direction control", { ...planned, output: { ...output, options: ["Yes\u2066", "No"] } }],
    ["a question with a newline", { ...planned, output: { ...output, question: "Lunch?\nToday" } }],
    ["an option with a zero-width space", { ...planned, output: { ...output, options: ["Yes\u200B", "No"] } }],
    ["a blank-looking question", { ...planned, output: { ...output, question: "\u3164" } }],
    ["options equal after a variation selector", { ...planned, output: { ...output, options: ["Yes", "Yes\uFE0F"] } }],
    ["a question with a leading space", { ...planned, output: { ...output, question: ` ${QUESTION}` } }],
    ["a question with a trailing space", { ...planned, output: { ...output, question: `${QUESTION} ` } }],
    ["a too long question", { ...planned, output: { ...output, question: "q".repeat(256) } }],
    ["a non-boolean multiple", { ...planned, output: { ...output, multiple: "yes" } }],
    ["a non-boolean anonymous", { ...planned, output: { ...output, anonymous: "no" } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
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
        "commit_poll",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_poll answered", name)
    assert.equal(error.next, "Plan the poll again, then commit the new planId.", name)
    assert.equal(pollCalls(fake).length, 0, name)
  }
})

test("a signed-in user that changed between poll plan and commit is ACCOUNT_MISMATCH and nothing is created", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewPoll(plannedRuntime, { to: WORK_GROUP, question: QUESTION, options: OPTIONS }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() => commitPoll(runtime, planned, "work"))
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(error.what, 'the poll was planned as Telegram user 1000002, and the account "work" is signed in as 1000099')
  assert.equal(error.next, "Plan the poll again from the account that should send it.")
  assert.equal(pollCalls(changedFake).length, 0)
})

test("a Read-only account refuses poll plan and commit with SCOPE_MISSING, the other alias still polls, and status lists twelve shortfalls", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_poll", { to: WORK_GROUP, question: QUESTION, options: OPTIONS }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot create a poll')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, POLL_SHORTFALL)
  assert.equal(pollCalls(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(writeRuntime, { to: WORK_GROUP, question: QUESTION, options: OPTIONS }, "work")
  const commitError = await refusalOf(() => commitPoll(readRuntime, planned, "work"))
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, POLL_SHORTFALL)
  assert.equal(pollCalls(fake).length, 0)

  const personal = await previewPoll(readRuntime, { to: KAI, question: QUESTION, options: OPTIONS }, "personal")
  const receipt = await commitPoll(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(pollCalls(fake)), [
    { method: "createPoll", alias: "personal", input: { chat: KAI, question: POSTED_QUESTION, options: OPTIONS, multiple: false, anonymous: true } },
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

test("a poll wait becomes RATE_LIMITED with its retry time, one createPoll call and no changed emission", async () => {
  const fake = fakeTelegram({ pollFailures: { personal: mustWait(30) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitPoll(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(pollCalls(fake).length, 1)
  assert.deepEqual(emitted, [])
})

test("planted cannotPoll and a noPolls chat refuse with PERMISSION_DENIED, and planted badPoll passes through", async () => {
  const cannot = cannotPoll(KAI)
  assert.equal(cannot.code, "PERMISSION_DENIED")
  assert.equal(cannot.what, `Telegram does not let this account send a poll in the chat ${KAI}`)
  assert.equal(cannot.next, "Tell the person, or pick a group that allows polls.")
  for (const fake of [fakeTelegram({ pollFailures: { personal: cannot } }), fakeTelegram({ noPolls: [KAI] })]) {
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
    const { bus, emitted } = recordingBus()
    const error = await refusalOf(() => commitPoll(runtime, planned, "personal", bus))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(error.what, cannot.what)
    assert.equal(error.next, cannot.next)
    assert.equal(pollCalls(fake).length, 1)
    assert.deepEqual(emitted, [])
  }
  const bad = badPoll(KAI)
  assert.equal(bad.code, "INPUT_INVALID")
  assert.equal(bad.what, `Telegram does not accept that question or those options for a poll in the chat ${KAI}`)
  assert.equal(bad.next, "Shorten the question, pass 2 to 10 different options, then plan it again.")
  const fake = fakeTelegram({ pollFailures: { personal: bad } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewPoll(runtime, { to: KAI, question: QUESTION, options: OPTIONS })
  const error = await refusalOf(() => commitPoll(runtime, planned, "personal"))
  assert.equal(error.code, bad.code)
  assert.equal(error.what, bad.what)
  assert.equal(error.next, bad.next)
  assert.equal(pollCalls(fake).length, 1)
})

test("a signed-out account is NEEDS_SIGN_IN at poll plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_poll", { to: WORK_GROUP, question: QUESTION, options: OPTIONS }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(pollCalls(fake).length, 0)
})
