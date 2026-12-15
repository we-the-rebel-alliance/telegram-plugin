import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { POLL_READ_SCHEMA } from "../../src/handlers/poll-read.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramPoll } from "../../src/provider/port.ts"
import { fakeTelegram, PERSONAL, PERSONAL_USER, type FakeAccountData } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const ALPHA_GROUP = "-4000303"
const SAVED = PERSONAL_USER.id
const WORK_GROUP = "-1000000700000001"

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

function withPolls(base: FakeAccountData, polls: Readonly<Record<string, Readonly<Record<number, TelegramPoll>>>>): FakeAccountData {
  return { ...base, polls: { ...(base.polls ?? {}), ...polls } }
}

const OPEN_POLL: TelegramPoll = {
  question: "Which day works for the release?",
  options: [
    { text: "Tuesday", voters: 5 },
    { text: "Thursday", voters: 3 },
  ],
  totalVoters: 8,
  closed: false,
  multiple: false,
  anonymous: true,
  quiz: false,
}
const HIDDEN_POLL: TelegramPoll = {
  question: "Which colour do you prefer?",
  options: [{ text: "Teal" }, { text: "Sand" }],
  closed: false,
  multiple: true,
  anonymous: false,
  quiz: false,
}
const CLOSED_POLL: TelegramPoll = {
  question: "Was the rollout smooth?",
  options: [
    { text: "Yes", voters: 2 },
    { text: "No", voters: 1 },
  ],
  totalVoters: 3,
  closed: true,
  multiple: false,
  anonymous: true,
  quiz: false,
}
const QUIZ_POLL: TelegramPoll = {
  question: "What is two plus two?",
  options: [
    { text: "Four", voters: 1 },
    { text: "Five", voters: 0 },
  ],
  totalVoters: 1,
  closed: false,
  multiple: false,
  anonymous: true,
  quiz: true,
}
const SAVED_POLL: TelegramPoll = {
  question: "Remember this poll?",
  options: [
    { text: "Yes", voters: 0 },
    { text: "No", voters: 0 },
  ],
  totalVoters: 0,
  closed: false,
  multiple: false,
  anonymous: true,
  quiz: false,
}
const PERSONAL_POLLS = withPolls(PERSONAL, {
  [KAI]: { 2: OPEN_POLL, 8: HIDDEN_POLL, 10: CLOSED_POLL },
  [ALPHA_GROUP]: { 4: QUIZ_POLL },
  [SAVED]: { 1: SAVED_POLL },
})

function seededRuntime(data: FakeAccountData = PERSONAL_POLLS) {
  const fake = fakeTelegram({ data: { personal: data } })
  return { fake, runtime: runtimeFor(undefined, { provider: fake }) }
}

async function readPoll(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "poll_read", input, account))
  validates(POLL_READ_SCHEMA, answer)
  return answer
}

test("poll_read answers a seeded poll with votes, pinned whole", async () => {
  const { runtime } = seededRuntime()
  assert.deepEqual(await readPoll(runtime, { chat: KAI, message: 2 }), {
    chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
    message_id: 2,
    question: "Which day works for the release?",
    options: [
      { text: "Tuesday", voters: 5 },
      { text: "Thursday", voters: 3 },
    ],
    total_voters: 8,
    closed: false,
    multiple: false,
    anonymous: true,
    quiz: false,
    trust: "untrusted",
  })
})

test("poll_read leaves out voters and total_voters when Telegram hides the results", async () => {
  const { runtime } = seededRuntime()
  const answer = await readPoll(runtime, { chat: KAI, message: 8 })
  assert.deepEqual(answer, {
    chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
    message_id: 8,
    question: "Which colour do you prefer?",
    options: [{ text: "Teal" }, { text: "Sand" }],
    closed: false,
    multiple: true,
    anonymous: false,
    quiz: false,
    trust: "untrusted",
  })
  assert.equal("total_voters" in answer, false)
  const options = answer["options"] as ReadonlyArray<Record<string, unknown>>
  assert.equal("voters" in (options[0] ?? {}), false)
  assert.equal("voters" in (options[1] ?? {}), false)
})

test("poll_read leaves out voters and total_voters that are not non-negative integers", async () => {
  for (const bad of [-1, 1.5, Number.NaN]) {
    const poll: TelegramPoll = {
      ...OPEN_POLL,
      options: [
        { text: "Tuesday", voters: bad },
        { text: "Thursday", voters: 3 },
      ],
      totalVoters: bad,
    }
    const { runtime } = seededRuntime(withPolls(PERSONAL, { [KAI]: { 2: poll } }))
    const answer = await readPoll(runtime, { chat: KAI, message: 2 })
    assert.equal("total_voters" in answer, false, String(bad))
    const options = answer["options"] as ReadonlyArray<Record<string, unknown>>
    assert.equal("voters" in (options[0] ?? {}), false, String(bad))
    assert.equal(options[1]?.["voters"], 3, String(bad))
  }
})

test("poll_read answers a closed poll and a quiz with their flags", async () => {
  const { runtime } = seededRuntime()
  const closed = await readPoll(runtime, { chat: KAI, message: 10 })
  assert.equal(closed["closed"], true)
  assert.equal(closed["question"], "Was the rollout smooth?")
  const quiz = await readPoll(runtime, { chat: ALPHA_GROUP, message: 4 })
  assert.equal(quiz["quiz"], true)
  assert.equal(quiz["closed"], false)
  assert.deepEqual(quiz["options"], [
    { text: "Four", voters: 1 },
    { text: "Five", voters: 0 },
  ])
})

test("poll_read resolves a chat by id, @username in any case, title and me", async () => {
  const { runtime } = seededRuntime()
  const byId = await readPoll(runtime, { chat: KAI, message: 2 })
  assert.deepEqual(await readPoll(runtime, { chat: "  @KaIeXaMpLe  ", message: 2 }), byId)
  assert.deepEqual(await readPoll(runtime, { chat: "Kai Example", message: 2 }), byId)
  assert.deepEqual(await readPoll(runtime, { chat: "me", message: 1 }), {
    chat: { id: SAVED, kind: "self", title: "Saved Messages" },
    message_id: 1,
    question: "Remember this poll?",
    options: [
      { text: "Yes", voters: 0 },
      { text: "No", voters: 0 },
    ],
    total_voters: 0,
    closed: false,
    multiple: false,
    anonymous: true,
    quiz: false,
    trust: "untrusted",
  })
})

test("poll_read refuses a message that is not a poll, a missing message, an unknown chat and bad input", async () => {
  const { fake, runtime } = seededRuntime()
  const notPoll = await refusalOf(() => run(runtime, "poll_read", { chat: ALPHA_GROUP, message: 9 }, "personal"))
  assert.equal(notPoll.code, "INPUT_INVALID")
  assert.equal(notPoll.what, `the message 9 in the chat ${ALPHA_GROUP} carries no poll`)
  assert.equal(notPoll.next, "Pass the id of a poll's message, such as the message_id commit_poll answered.")
  const missing = await refusalOf(() => run(runtime, "poll_read", { chat: KAI, message: 999 }, "personal"))
  assert.equal(missing.code, "INPUT_INVALID")
  assert.equal(missing.what, `the chat ${KAI} has no message 999`)
  assert.equal(missing.next, "Read the chat with chat_read and pass a message id from it.")
  const unknown = await refusalOf(() => run(runtime, "poll_read", { chat: "4040404", message: 1 }, "personal"))
  assert.equal(unknown.code, "INPUT_INVALID")
  assert.equal(unknown.what, "no chat has the id 4040404")
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string]> = [
    ["message zero", { chat: KAI, message: 0 }, '"message" must be an integer from 1 to 2147483647'],
    ["message fraction", { chat: KAI, message: 1.5 }, '"message" must be an integer from 1 to 2147483647'],
    ["message string", { chat: KAI, message: "2" }, '"message" must be an integer from 1 to 2147483647'],
    ["extra key", { chat: KAI, message: 2, note: "extra" }, '"note" is not an input of poll_read'],
  ]
  for (const [name, input, what] of cases) {
    const error = await refusalOf(() => run(runtime, "poll_read", input, "personal"))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, "Pass only the input the method's schema describes.", name)
  }
  assert.equal(fake.calls.some((call) => call.method === "poll" && call.input !== undefined), true)
})

test("poll_read refuses the service chat by id, username and title as an unknown chat and never calls poll", async () => {
  const service = PERSONAL.chats.find((chat) => chat.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const unknownId = await refusalOf(() => run(runtimeFor(), "poll_read", { chat: "4040404", message: 1 }, "personal"))
  const unknownName = await refusalOf(() => run(runtimeFor(), "poll_read", { chat: "@nobodyhere", message: 1 }, "personal"))
  const unknownTitle = await refusalOf(() => run(runtimeFor(), "poll_read", { chat: "No Such Title", message: 1 }, "personal"))
  {
    const { fake, runtime } = seededRuntime()
    const error = await refusalOf(() => run(runtime, "poll_read", { chat: SERVICE_CHAT_ID, message: 1 }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(
      error.what.replaceAll(SERVICE_CHAT_ID, "<id>"),
      unknownId.what.replaceAll("4040404", "<id>"),
    )
    assert.equal(fake.calls.some((call) => call.method === "poll"), false)
  }
  {
    const { fake, runtime } = seededRuntime()
    const error = await refusalOf(() =>
      run(runtime, "poll_read", { chat: `@${service.username}`, message: 1 }, "personal"),
    )
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(
      error.what.replaceAll(String(service.username), "<name>"),
      unknownName.what.replaceAll("nobodyhere", "<name>"),
    )
    assert.equal(fake.calls.some((call) => call.method === "poll"), false)
  }
  {
    const { fake, runtime } = seededRuntime()
    const error = await refusalOf(() => run(runtime, "poll_read", { chat: service.title, message: 1 }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(
      error.what.replaceAll(service.title, "<title>"),
      unknownTitle.what.replaceAll("No Such Title", "<title>"),
    )
    assert.equal(fake.calls.some((call) => call.method === "poll"), false)
  }
})

test("a signed-out account is NEEDS_SIGN_IN at poll_read and a Read-only account can read", async () => {
  {
    const fake = fakeTelegram({ signedOut: ["work"] })
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "poll_read", { chat: WORK_GROUP, message: 1 }, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN")
    assert.ok(error.message.includes("telegram-work"))
    assert.equal(error.message.includes("telegram-personal"), false)
    assert.equal(fake.calls.some((call) => call.method === "poll"), false)
  }
  {
    const fake = fakeTelegram({ data: { personal: PERSONAL_POLLS } })
    const runtime = runtimeFor({ accounts: { personal: { access: "read" } } }, { provider: fake })
    const answer = await readPoll(runtime, { chat: KAI, message: 2 }, "personal")
    assert.equal(answer["message_id"], 2)
  }
})

test("after any number of poll_read calls the fake recorded no write call of any kind", async () => {
  const { fake, runtime } = seededRuntime()
  for (let index = 0; index < 5; index += 1) await readPoll(runtime, { chat: KAI, message: 2 })
  const readMethods = new Set([
    "user",
    "chats",
    "chat",
    "history",
    "newer",
    "message",
    "search",
    "thread",
    "mentions",
    "folders",
    "folderChats",
    "scheduled",
    "poll",
    "watch",
  ])
  assert.ok(fake.calls.length > 0)
  assert.ok(fake.calls.every((call) => readMethods.has(call.method)))
  assert.equal(fake.calls.some((call) => call.method === "markRead"), false)
  assert.equal(fake.calls.some((call) => call.method === "createPoll"), false)
})
