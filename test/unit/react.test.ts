import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { REACT_INPUT, REACT_OUTPUT, REACT_PLAN_ANSWER } from "../../src/handlers/react.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramMessage, TelegramSender } from "../../src/provider/port.ts"
import { badReaction, mustWait } from "../../src/provider/telegram.ts"
import { FAKE_REACTIONS, fakeTelegram, ownReaction, PERSONAL, PERSONAL_USER, reactionCalls, WORK, WORK_USER, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const SAVED = PERSONAL_USER.id
const WORK_SAVED = WORK_USER.id
const WORK_GROUP = "-1000000700000001"
const READ_ONLY_CHANNEL = "-1000000600000002"
const EMOJI = "👍"
const OTHER_EMOJI = "🔥"
const UNKNOWN_EMOJI = "🦄"
const TEXT = "Friday works for me."
const KAI_SENDER: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
const REACT_SHORTFALL = { what: "Telegram: add or remove a reaction", fix: "sign_in", signIn: { access: "write" } }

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

async function previewReact(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_react", input, account))
  validates(REACT_PLAN_ANSWER, answer)
  validates(REACT_OUTPUT, answer["output"])
  assert.equal(Array.isArray(answer["reaches"]), true, "a reaction preview names the chat it reaches")
  return answer
}

async function commitReact(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_react",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(REACT_OUTPUT, answer)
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

test("the react action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.react")
  assert.ok(action !== undefined, "telegram.react is declared")
  assert.deepEqual(action.input, REACT_INPUT)
  assert.deepEqual(action.output, REACT_OUTPUT)
  assert.equal(action.title, "Add or remove a reaction")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_react")
  assert.equal(action.commit, "commit_react")
})

test("plan_react answers the whole preview for a private chat by id and @username, a group, a supergroup and Saved Messages", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const privateExpected = {
    method: "commit_react",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 10,
      emoji: EMOJI,
      remove: false,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      `Set the account's own reaction on message 10 from Kai Example in Kai Example (@kaiexample) to ${EMOJI}, as the account's own Telegram user Ana Example.`,
      "It replaces any reaction this account already put on that message. People in the chat can see it, and the sender may be notified.",
    ],
    cost: "Reacting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  const preview = await previewReact(runtime, { chat: KAI, message: 10, emoji: EMOJI })
  assert.deepEqual(preview, privateExpected)
  assert.deepEqual(await previewReact(runtime, { chat: "  @KaIeXaMpLe  ", message: 10, emoji: EMOJI }), privateExpected)
  assert.equal(JSON.stringify(preview).includes("Voice note attached."), false, "the message text is not copied")
  assert.deepEqual(await previewReact(runtime, { chat: ALPHA_GROUP, message: 9, emoji: EMOJI }), {
    method: "commit_react",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      message_id: 9,
      emoji: EMOJI,
      remove: false,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" }],
    changes: [
      `Set the account's own reaction on message 9 from Kai Example in Project Alpha (group, 3 members) to ${EMOJI}, as the account's own Telegram user Ana Example.`,
      "It replaces any reaction this account already put on that message. People in the chat can see it, and the sender may be notified.",
    ],
    cost: "Reacting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewReact(runtime, { chat: DESIGN, message: 2, emoji: EMOJI }), {
    method: "commit_react",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      message_id: 2,
      emoji: EMOJI,
      remove: false,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${DESIGN}`, label: "Project Alpha Design (group, 12 members)" }],
    changes: [
      `Set the account's own reaction on message 2 from Lee Example in Project Alpha Design (group, 12 members) to ${EMOJI}, as the account's own Telegram user Ana Example.`,
      "It replaces any reaction this account already put on that message. People in the chat can see it, and the sender may be notified.",
    ],
    cost: "Reacting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewReact(runtime, { chat: SAVED, message: 1, emoji: EMOJI }), {
    method: "commit_react",
    output: {
      account: "personal",
      chat_id: SAVED,
      chat: "Saved Messages",
      message_id: 1,
      emoji: EMOJI,
      remove: false,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${SAVED}`, label: "Saved Messages" }],
    changes: [
      `Set the account's own reaction on message 1 from Ana Example in Saved Messages to ${EMOJI}, as the account's own Telegram user Ana Example.`,
      "It replaces any reaction this account already put on that message. Only this account can see it in Saved Messages, and nobody is notified.",
    ],
    cost: "Reacting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.deepEqual(await previewReact(runtime, { chat: WORK_SAVED, message: 1, emoji: EMOJI }, "work"), {
    method: "commit_react",
    output: {
      account: "work",
      chat_id: WORK_SAVED,
      chat: "Saved Messages",
      message_id: 1,
      emoji: EMOJI,
      remove: false,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${WORK_SAVED}`, label: "Saved Messages" }],
    changes: [
      `Set the account's own reaction on message 1 from Bo Example in Saved Messages to ${EMOJI}, as the account's own Telegram user Bo Example.`,
      "It replaces any reaction this account already put on that message. Only this account can see it in Saved Messages, and nobody is notified.",
    ],
    cost: "Reacting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: WORK_USER.id,
  })
  const removal = await previewReact(runtime, { chat: KAI, message: 10, remove: true })
  assert.deepEqual(removal, {
    method: "commit_react",
    output: {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 10,
      remove: true,
      trust: "untrusted",
    },
    reaches: [{ id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }],
    changes: [
      "Remove the account's own reaction from message 10 from Kai Example in Kai Example (@kaiexample), as the account's own Telegram user Ana Example.",
      "Other people's reactions stay.",
    ],
    cost: "Reacting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  })
  assert.equal("emoji" in (removal["output"] as Answer), false)
  assert.deepEqual(await previewReact(runtime, { chat: KAI, message: 10, emoji: EMOJI, remove: false }), privateExpected)
  assert.equal(reactionCalls(fake).length, 0, "the preview changes no reaction")
})

test("after any number of react previews the fake received no react call", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  for (let index = 0; index < 4; index += 1) {
    await previewReact(runtime, { chat: KAI, message: 10, emoji: EMOJI })
  }
  assert.equal(reactionCalls(fake).length, 0)
})

test("plan_react accepts exactly one standard emoji and refuses hidden, partial or combined forms", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const accepted: ReadonlyArray<readonly [string, string]> = [
    ["a thumbs up", "\u{1F44D}"],
    ["a thumbs up with a skin tone", "\u{1F44D}\u{1F3FD}"],
    ["a heart with its selector", "\u2764\uFE0F"],
    ["a flag pair", "\u{1F1EC}\u{1F1E7}"],
    ["a keycap", "1\uFE0F\u20E3"],
    ["a ZWJ family sequence", "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"],
    ["the England tag flag", "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}"],
  ]
  for (const [name, emoji] of accepted) {
    const preview = await previewReact(runtime, { chat: KAI, message: 10, emoji })
    const output = preview["output"] as Answer
    assert.equal(output["emoji"], emoji, name)
    assert.equal(output["remove"], false, name)
    assert.equal(preview["method"], "commit_react", name)
  }
  const refused: ReadonlyArray<readonly [string, string]> = [
    ["a thumbs up followed by tag characters", "\u{1F44D}\u{E0067}"],
    ["a thumbs up followed by tag start and cancel", "\u{1F44D}\u{E0020}\u{E007F}"],
    ["a thumbs up followed by a combining accent", "\u{1F44D}\u0301"],
    ["a thumbs up followed by a trailing zero-width joiner", "\u{1F44D}\u200D"],
    ["a thumbs up followed by a trailing zero-width non-joiner", "\u{1F44D}\u200C"],
    ["a lone regional indicator", "\u{1F1EC}"],
    ["an unassigned code point", "\u{1FAFF}"],
    ["a copyright sign without its selector", "\u00A9"],
    ["a trademark sign without its selector", "\u2122"],
    ["an information sign without its selector", "\u2139"],
    ["a left-right arrow without its selector", "\u2194"],
    ["a word", "thumbs"],
    ["two emoji", "\u{1F44D}\u{1F525}"],
    ["a digit", "1"],
    ["a space", " "],
    ["a lone skin tone", "\u{1F3FD}"],
    ["a lone selector", "\uFE0F"],
    ["a heart without its selector", "\u2764"],
    ["an emoji followed by a newline", "\u{1F44D}\n"],
  ]
  const acceptedByMistake: string[] = []
  for (const [name, emoji] of refused) {
    let caught: SourceError | undefined
    try {
      await run(runtime, "plan_react", { chat: KAI, message: 10, emoji }, "personal")
      acceptedByMistake.push(name)
    } catch (error) {
      assert.ok(error instanceof SourceError, name)
      caught = error
    }
    if (caught !== undefined) {
      assert.equal(caught.code, "INPUT_INVALID", name)
      assert.equal(caught.what, `${JSON.stringify(emoji)} is not one standard emoji`, name)
      assert.equal(caught.next, "Pass one standard emoji.", name)
    }
  }
  assert.deepEqual(acceptedByMistake, [], "refused forms were accepted")
  assert.equal(reactionCalls(fake).length, 0, "no preview changes a reaction")
})

test("commit_react sets, replaces and removes the account's own reaction once each, and a remove with none set succeeds", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: KAI, message: 10, emoji: EMOJI })
    const { bus, emitted } = recordingBus()
    const receipt = await commitReact(runtime, planned, "personal", bus)
    assert.deepEqual(receipt, {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 10,
      emoji: EMOJI,
      remove: false,
      done: true,
      trust: "untrusted",
    })
    assert.deepEqual(withoutSignal(reactionCalls(fake)), [
      { method: "react", alias: "personal", input: { chat: KAI, id: 10, emoji: EMOJI } },
    ])
    assert.equal(ownReaction(fake, "personal", KAI, 10), EMOJI)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "react" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "react" } },
    ])

    const replacement = await previewReact(runtime, { chat: KAI, message: 10, emoji: OTHER_EMOJI })
    const replaced = await commitReact(runtime, replacement, "personal")
    assert.equal(replaced["emoji"], OTHER_EMOJI)
    assert.equal(ownReaction(fake, "personal", KAI, 10), OTHER_EMOJI)
    assert.deepEqual(reactionCalls(fake)[1]?.input, { chat: KAI, id: 10, emoji: OTHER_EMOJI })

    const removalPlan = await previewReact(runtime, { chat: KAI, message: 10, remove: true })
    const removed = await commitReact(runtime, removalPlan, "personal")
    assert.deepEqual(removed, {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      message_id: 10,
      remove: true,
      done: true,
      trust: "untrusted",
    })
    assert.equal("emoji" in removed, false)
    assert.equal(ownReaction(fake, "personal", KAI, 10), undefined)
    assert.deepEqual(reactionCalls(fake)[2]?.input, { chat: KAI, id: 10 })
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: KAI, message: 10, remove: true })
    const receipt = await commitReact(runtime, planned, "personal")
    assert.equal(receipt["done"], true)
    assert.equal(receipt["remove"], true)
    assert.equal(ownReaction(fake, "personal", KAI, 10), undefined)
    assert.deepEqual(withoutSignal(reactionCalls(fake)), [
      { method: "react", alias: "personal", input: { chat: KAI, id: 10 } },
    ])
  }
})

test("react allows a Saved Messages message and a chat with canSend false", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: SAVED, message: 1, emoji: EMOJI })
    await commitReact(runtime, planned, "personal")
    assert.equal(ownReaction(fake, "personal", SAVED, 1), EMOJI)
  }
  {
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
    const planned = await previewReact(runtime, { chat: READ_ONLY_CHANNEL, message: 1, emoji: EMOJI })
    assert.equal((planned["output"] as Answer)["chat"], "Announcements")
    await commitReact(runtime, planned, "personal")
    assert.equal(ownReaction(fake, "personal", READ_ONLY_CHANNEL, 1), EMOJI)
  }
})

test("plan_react refuses a title, me, unknown chats and messages, bad keys, bad ids, bad emoji, both or neither and the service chat", async () => {
  const readRuntime = runtimeFor()
  const read = answerOf(await run(readRuntime, "chat_read", { chat: "Kai Example", limit: 1 }, "personal"))
  assert.equal((read["messages"] as readonly unknown[]).length, 1, "chat_read matches the title")

  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a title", { chat: "Kai Example", message: 10, emoji: EMOJI }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["me", { chat: "me", message: 10, emoji: EMOJI }, "INPUT_INVALID", '"me" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["unknown chat", { chat: "4040404", message: 1, emoji: EMOJI }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown username", { chat: "@nobodyhere", message: 1, emoji: EMOJI }, "INPUT_INVALID", "no chat has the username @nobodyhere", "Run chats_list and pass a chat id or @username from it."],
    ["unknown message", { chat: KAI, message: 999, emoji: EMOJI }, "INPUT_INVALID", `the chat ${KAI} has no message 999`, "Read the chat with chat_read and pass a message id from it."],
    ["message zero", { chat: KAI, message: 0, emoji: EMOJI }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message fraction", { chat: KAI, message: 1.5, emoji: EMOJI }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message string", { chat: KAI, message: "10", emoji: EMOJI }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["message too large", { chat: KAI, message: 2147483648, emoji: EMOJI }, "INPUT_INVALID", '"message" must be an integer from 1 to 2147483647', "Pass only the input the method's schema describes."],
    ["missing chat", { message: 10, emoji: EMOJI }, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["missing message", { chat: KAI, emoji: EMOJI }, "INPUT_INVALID", '"message" is required', "Pass only the input the method's schema describes."],
    ["wrong chat type", { chat: 5, message: 10, emoji: EMOJI }, "INPUT_INVALID", '"chat" must be text', "Pass only the input the method's schema describes."],
    ["wrong emoji type", { chat: KAI, message: 10, emoji: 5 }, "INPUT_INVALID", '"emoji" must be text', "Pass only the input the method's schema describes."],
    ["wrong remove type", { chat: KAI, message: 10, remove: "yes" }, "INPUT_INVALID", '"remove" must be true or false', "Pass only the input the method's schema describes."],
    ["extra key", { chat: KAI, message: 10, emoji: EMOJI, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_react', "Pass only the input the method's schema describes."],
    ["a word", { chat: KAI, message: 10, emoji: "thumbs" }, "INPUT_INVALID", '"thumbs" is not one standard emoji', "Pass one standard emoji."],
    ["two emoji", { chat: KAI, message: 10, emoji: `${EMOJI}${OTHER_EMOJI}` }, "INPUT_INVALID", `"${EMOJI}${OTHER_EMOJI}" is not one standard emoji`, "Pass one standard emoji."],
    ["a digit", { chat: KAI, message: 10, emoji: "1" }, "INPUT_INVALID", '"1" is not one standard emoji', "Pass one standard emoji."],
    ["a space", { chat: KAI, message: 10, emoji: " " }, "INPUT_INVALID", '" " is not one standard emoji', "Pass one standard emoji."],
    ["a custom emoji id", { chat: KAI, message: 10, emoji: "123456" }, "INPUT_INVALID", '"123456" is not one standard emoji', "Pass one standard emoji."],
    ["both emoji and remove", { chat: KAI, message: 10, emoji: EMOJI, remove: true }, "INPUT_INVALID", "pass either an emoji to set or remove: true, not both and not neither", "Pass one emoji, or remove: true."],
    ["neither emoji nor remove", { chat: KAI, message: 10 }, "INPUT_INVALID", "pass either an emoji to set or remove: true, not both and not neither", "Pass one emoji, or remove: true."],
    ["remove false with no emoji", { chat: KAI, message: 10, remove: false }, "INPUT_INVALID", "pass either an emoji to set or remove: true, not both and not neither", "Pass one emoji, or remove: true."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_react", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(reactionCalls(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const runtime = runtimeFor()
  const serviceId = await refusalOf(() => run(runtime, "plan_react", { chat: SERVICE_CHAT_ID, message: 1, emoji: EMOJI }, "personal"))
  const unknownId = await refusalOf(() => run(runtime, "plan_react", { chat: "4040404", message: 1, emoji: EMOJI }, "personal"))
  assert.equal(serviceId.code, "INPUT_INVALID")
  assert.equal(
    serviceId.message.replaceAll(SERVICE_CHAT_ID, "<id>"),
    unknownId.message.replaceAll("4040404", "<id>"),
  )
  const serviceName = await refusalOf(() => run(runtime, "plan_react", { chat: `@${service.username}`, message: 1, emoji: EMOJI }, "personal"))
  const unknownName = await refusalOf(() => run(runtime, "plan_react", { chat: "@nobodyhere", message: 1, emoji: EMOJI }, "personal"))
  assert.equal(serviceName.code, "INPUT_INVALID")
  assert.equal(
    serviceName.message.replaceAll(String(service.username), "<name>"),
    unknownName.message.replaceAll("nobodyhere", "<name>"),
  )
})

test("react at commit refuses an emoji the fake does not accept and a chat with no reactions, with one call and nothing stored", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: KAI, message: 10, emoji: UNKNOWN_EMOJI })
    assert.equal((planned["output"] as Answer)["emoji"], UNKNOWN_EMOJI)
    const { bus, emitted } = recordingBus()
    const planted = badReaction(UNKNOWN_EMOJI, KAI)
    const error = await refusalOf(() => commitReact(runtime, planned, "personal", bus))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, planted.what)
    assert.equal(error.next, planted.next)
    assert.equal(reactionCalls(fake).length, 1)
    assert.deepEqual(reactionCalls(fake)[0]?.input, { chat: KAI, id: 10, emoji: UNKNOWN_EMOJI })
    assert.equal(ownReaction(fake, "personal", KAI, 10), undefined)
    assert.deepEqual(emitted, [])
  }
  {
    const fake = fakeTelegram({ noReactions: [KAI] })
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: KAI, message: 10, emoji: EMOJI })
    const { bus, emitted } = recordingBus()
    const planted = badReaction(EMOJI, KAI)
    const error = await refusalOf(() => commitReact(runtime, planned, "personal", bus))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, planted.what)
    assert.equal(error.next, planted.next)
    assert.equal(reactionCalls(fake).length, 1)
    assert.deepEqual(reactionCalls(fake)[0]?.input, { chat: KAI, id: 10, emoji: EMOJI })
    assert.equal(ownReaction(fake, "personal", KAI, 10), undefined)
    assert.deepEqual(emitted, [])
  }
  assert.ok(FAKE_REACTIONS.includes(EMOJI) && FAKE_REACTIONS.includes(OTHER_EMOJI))
  assert.equal(FAKE_REACTIONS.includes(UNKNOWN_EMOJI), false)
})

test("changed is emitted with reason react for a group, both capabilities for a private chat and chats only for Saved Messages", async () => {
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: ALPHA_GROUP, message: 9, emoji: EMOJI })
    const { bus, emitted } = recordingBus()
    await commitReact(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "react" } },
    ])
  }
  {
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewReact(runtime, { chat: SAVED, message: 1, emoji: EMOJI })
    const { bus, emitted } = recordingBus()
    await commitReact(runtime, planned, "personal", bus)
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "react" } },
    ])
  }
})

test("commit_react refuses a plan that is not a plan_react answer, including both or neither of emoji and remove", async () => {
  const baseRuntime = runtimeFor()
  const planned = await previewReact(baseRuntime, { chat: KAI, message: 10, emoji: EMOJI })
  const output = planned["output"] as Answer
  const removal = await previewReact(baseRuntime, { chat: KAI, message: 10, remove: true })
  const removalOutput = removal["output"] as Answer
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
    ["missing message_id", { ...planned, output: withoutKey(output, "message_id") }],
    ["message_id zero", { ...planned, output: { ...output, message_id: 0 } }],
    ["message_id fraction", { ...planned, output: { ...output, message_id: 1.5 } }],
    ["message_id too large", { ...planned, output: { ...output, message_id: 2147483648 } }],
    ["message_id string", { ...planned, output: { ...output, message_id: "10" } }],
    ["remove not boolean", { ...planned, output: { ...output, remove: "no" } }],
    ["emoji a word", { ...planned, output: { ...output, emoji: "thumbs" } }],
    ["emoji two emoji", { ...planned, output: { ...output, emoji: `${EMOJI}${OTHER_EMOJI}` } }],
    ["emoji empty", { ...planned, output: { ...output, emoji: "" } }],
    ["emoji too long", { ...planned, output: { ...output, emoji: "x".repeat(33) } }],
    ["emoji with a tag character", { ...planned, output: { ...output, emoji: "\u{1F44D}\u{E0067}" } }],
    ["emoji with a combining accent", { ...planned, output: { ...output, emoji: "\u{1F44D}\u0301" } }],
    ["emoji with a trailing zero-width joiner", { ...planned, output: { ...output, emoji: "\u{1F44D}\u200D" } }],
    ["a lone regional indicator", { ...planned, output: { ...output, emoji: "\u{1F1EC}" } }],
    ["an unassigned code point", { ...planned, output: { ...output, emoji: "\u{1FAFF}" } }],
    ["a copyright sign without its selector", { ...planned, output: { ...output, emoji: "\u00A9" } }],
    ["both emoji and remove true", { ...planned, output: { ...output, remove: true } }],
    ["neither emoji nor remove", { ...removal, output: { ...removalOutput, remove: false } }],
    ["remove with an emoji added", { ...removal, output: { ...removalOutput, emoji: EMOJI } }],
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
        "commit_react",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_react answered", name)
    assert.equal(error.next, "Plan it again, then commit the new planId.", name)
    assert.equal(reactionCalls(fake).length, 0, name)
  }
})

test("a signed-in user that changed between react plan and commit is ACCOUNT_MISMATCH", async () => {
  const plannedRuntime = runtimeFor()
  const planned = await previewReact(plannedRuntime, { chat: WORK_GROUP, message: 2, emoji: EMOJI }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() =>
    run(runtime, "commit_react", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(
    error.what,
    'the reaction was planned as Telegram user 1000002, and the account "work" is signed in as 1000099',
  )
  assert.equal(error.next, "Plan it again from the account that should do it.")
  assert.equal(reactionCalls(changedFake).length, 0)
})

test("a Read-only account refuses react plan and commit with SCOPE_MISSING, while the other alias still reacts", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_react", { chat: WORK_GROUP, message: 2, emoji: EMOJI }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot add or remove a reaction')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, REACT_SHORTFALL)
  assert.equal(reactionCalls(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewReact(writeRuntime, { chat: WORK_GROUP, message: 2, emoji: EMOJI }, "work")
  const commitError = await refusalOf(() =>
    run(readRuntime, "commit_react", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: planned }),
  )
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, REACT_SHORTFALL)
  assert.equal(reactionCalls(fake).length, 0)

  const personal = await previewReact(readRuntime, { chat: KAI, message: 10, emoji: EMOJI }, "personal")
  const receipt = await commitReact(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(reactionCalls(fake)), [
    { method: "react", alias: "personal", input: { chat: KAI, id: 10, emoji: EMOJI } },
  ])
})

test("a react wait from Telegram becomes RATE_LIMITED with its retry time, one call and no changed emission", async () => {
  const fake = fakeTelegram({ reactFailures: { personal: mustWait(30) } })
  const runtime = runtimeFor(undefined, { provider: fake })
  const planned = await previewReact(runtime, { chat: KAI, message: 10, emoji: EMOJI })
  const { bus, emitted } = recordingBus()
  const error = await refusalOf(() => commitReact(runtime, planned, "personal", bus))
  assert.equal(error.code, "RATE_LIMITED")
  assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
  assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
  assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
  assert.equal(reactionCalls(fake).length, 1)
  assert.deepEqual(reactionCalls(fake)[0]?.input, { chat: KAI, id: 10, emoji: EMOJI })
  assert.deepEqual(emitted, [])
})

test("a signed-out account is NEEDS_SIGN_IN at react plan time", async () => {
  const fake = fakeTelegram({ signedOut: ["work"] })
  const runtime = runtimeFor(undefined, { provider: fake })
  const error = await refusalOf(() => run(runtime, "plan_react", { chat: WORK_GROUP, message: 2, emoji: EMOJI }, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.ok(error.message.includes("telegram-work"))
  assert.equal(error.message.includes("telegram-personal"), false)
  assert.equal(reactionCalls(fake).length, 0)
})
