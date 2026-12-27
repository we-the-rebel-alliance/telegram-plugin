import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { RefusalError } from "../../src/errors.ts"
import { INVITE_INPUT, INVITE_OUTPUT, INVITE_PLAN_ANSWER } from "../../src/handlers/invite.ts"
import { manifest } from "../../src/manifest.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import { alreadyMember, cannotBeInvited, cannotInvite, mustWait } from "../../src/provider/telegram.ts"
import { fakeTelegram, inviteCalls, memberIdsOf, PERSONAL, PERSONAL_USER, WORK, type FakeAccountData, type TelegramCall } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const PRIYA = "2100101"
const BOT = "3000202"
const ALPHA_GROUP = "-4000303"
const DESIGN = "-1000000500000001"
const CHANNEL = "-1000000600000001"
const WORK_GROUP = "-1000000700000001"
const SAVED = PERSONAL_USER.id
const INVITE_SHORTFALL = { what: "Telegram: invite a person to a group", fix: "sign_in", signIn: { access: "write" } }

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

function withPersonal(data: FakeAccountData = PERSONAL, options: { readonly inviteFailures?: Readonly<Record<string, Error>> } = {}) {
  const fake = fakeTelegram({ data: { personal: data }, ...options })
  return { fake, runtime: runtimeFor(undefined, { provider: fake }) }
}

function changingChat(base: FakeAccountData, chatId: string, change: Partial<(typeof base.chats)[number]>): FakeAccountData {
  return { ...base, chats: base.chats.map((entry) => (entry.id === chatId ? { ...entry, ...change } : entry)) }
}

async function previewInvite(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_invite", input, account))
  validates(INVITE_PLAN_ANSWER, answer)
  validates(INVITE_OUTPUT, answer["output"])
  return answer
}

async function commitInvite(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_invite",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { ...(plan === undefined ? {} : { plan }), ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(INVITE_OUTPUT, answer)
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

test("the invite action's manifest schemas are the handler's schemas", () => {
  const action = manifest.actions.find((entry) => entry.id === "telegram.invite")
  assert.ok(action !== undefined, "telegram.invite is declared")
  assert.deepEqual(action.input, INVITE_INPUT)
  assert.deepEqual(action.output, INVITE_OUTPUT)
  assert.equal(action.title, "Invite a person to a group")
  assert.deepEqual(action.effects, ["notify"])
  assert.equal(action.reversible, false)
  assert.equal(action.preview, "plan_invite")
  assert.equal(action.commit, "commit_invite")
})

test("plan_invite answers the whole preview for a basic group and a supergroup, by chat id and @username and by user id and @username", async () => {
  const { fake, runtime } = withPersonal()
  const basicExpected = {
    method: "commit_invite",
    output: {
      account: "personal",
      chat_id: ALPHA_GROUP,
      chat: "Project Alpha",
      user_id: KAI,
      user: "Kai Example",
      trust: "untrusted",
    },
    reaches: [
      { id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" },
      { id: `telegram:${ALPHA_GROUP}`, label: "Project Alpha (group, 3 members)" },
    ],
    changes: [
      "Add Kai Example (@kaiexample) to Project Alpha (group, 3 members), as the account's own Telegram user Ana Example.",
      "The person joins the group at once and is notified. Everyone in the group sees that this account added them. Telegram may show the person earlier messages, by the group's own settings. Removing a member is not offered here.",
    ],
    cost: "Inviting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewInvite(runtime, { chat: ALPHA_GROUP, user: KAI }), basicExpected)
  assert.deepEqual(await previewInvite(runtime, { chat: `  ${ALPHA_GROUP}  `, user: "  @KaIeXaMpLe  " }), basicExpected)
  const supergroupExpected = {
    method: "commit_invite",
    output: {
      account: "personal",
      chat_id: DESIGN,
      chat: "Project Alpha Design",
      user_id: KAI,
      user: "Kai Example",
      trust: "untrusted",
    },
    reaches: [
      { id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" },
      { id: `telegram:${DESIGN}`, label: "Project Alpha Design (group, 12 members)" },
    ],
    changes: [
      "Add Kai Example (@kaiexample) to Project Alpha Design (group, 12 members), as the account's own Telegram user Ana Example.",
      "The person joins the group at once and is notified. Everyone in the group sees that this account added them. Telegram may show the person earlier messages, by the group's own settings. Removing a member is not offered here.",
    ],
    cost: "Inviting is free. Telegram's own limits apply.",
    trust: "untrusted",
    user: PERSONAL_USER.id,
  }
  assert.deepEqual(await previewInvite(runtime, { chat: DESIGN, user: KAI }), supergroupExpected)
  assert.deepEqual(await previewInvite(runtime, { chat: "  @AlPhA_DeSiGn  ", user: "@KaIeXaMpLe" }), supergroupExpected)
  assert.equal(inviteCalls(fake).length, 0, "previews invite nobody")
})

test("a group with canInvite false is PERMISSION_DENIED at plan time and offers no invite", async () => {
  const data = changingChat(PERSONAL, ALPHA_GROUP, { canInvite: false })
  const { fake, runtime } = withPersonal(data)
  const error = await refusalOf(() => run(runtime, "plan_invite", { chat: ALPHA_GROUP, user: KAI }, "personal"))
  assert.equal(error.code, "PERMISSION_DENIED")
  assert.equal(error.what, `Telegram does not let this account add members to the chat ${ALPHA_GROUP}`)
  assert.equal(error.next, "Tell the person; an administrator of the group can invite, or give this account the right to.")
  assert.equal(inviteCalls(fake).length, 0)
  assert.deepEqual(
    fake.calls.map((call) => call.method),
    ["user", "chat"],
  )
})

test("a group whose canInvite turns false between plan and commit is PERMISSION_DENIED at commit with no invite call", async () => {
  const { runtime: plannedRuntime } = withPersonal()
  const planned = await previewInvite(plannedRuntime, { chat: ALPHA_GROUP, user: KAI })
  const data = changingChat(PERSONAL, ALPHA_GROUP, { canInvite: false })
  const { fake, runtime } = withPersonal(data)
  const error = await refusalOf(() => commitInvite(runtime, planned))
  assert.equal(error.code, "PERMISSION_DENIED")
  assert.equal(error.what, `Telegram does not let this account add members to the chat ${ALPHA_GROUP}`)
  assert.equal(error.next, "Tell the person; an administrator of the group can invite, or give this account the right to.")
  assert.equal(inviteCalls(fake).length, 0)
})

test("plan_invite refuses a non-group chat, titles, names, this account, bots, groups, unknown chats and users and bad keys", async () => {
  const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string, string, string]> = [
    ["a private chat", { chat: KAI, user: KAI }, "INPUT_INVALID", `the chat ${KAI} is not a group, and this plugin invites people to groups only`, "Pass the id or @username of a group from chats_list."],
    ["a channel", { chat: CHANNEL, user: KAI }, "INPUT_INVALID", `the chat ${CHANNEL} is not a group, and this plugin invites people to groups only`, "Pass the id or @username of a group from chats_list."],
    ["Saved Messages", { chat: SAVED, user: KAI }, "INPUT_INVALID", `the chat ${SAVED} is not a group, and this plugin invites people to groups only`, "Pass the id or @username of a group from chats_list."],
    ["a chat by title", { chat: "Project Alpha", user: KAI }, "INPUT_INVALID", '"Project Alpha" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["a user by name", { chat: ALPHA_GROUP, user: "Kai Example" }, "INPUT_INVALID", '"Kai Example" is not a chat id or an @username', "A chat is never named by its title here. Run chats_list and pass the chat's id or @username."],
    ["the account itself", { chat: ALPHA_GROUP, user: SAVED }, "INPUT_INVALID", "the user is this account's own Telegram user", "Pass the id or @username of another person."],
    ["a bot", { chat: ALPHA_GROUP, user: BOT }, "INPUT_INVALID", `"${BOT}" is not a person, and this plugin invites people only`, "Pass the id or @username of a person."],
    ["a group as user", { chat: ALPHA_GROUP, user: ALPHA_GROUP }, "INPUT_INVALID", `"${ALPHA_GROUP}" is not a person, and this plugin invites people only`, "Pass the id or @username of a person."],
    ["unknown chat", { chat: "4040404", user: KAI }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["unknown user", { chat: ALPHA_GROUP, user: "4040404" }, "INPUT_INVALID", "no chat has the id 4040404", "Run chats_list and pass a chat id from it."],
    ["extra key", { chat: ALPHA_GROUP, user: KAI, note: "extra" }, "INPUT_INVALID", '"note" is not an input of plan_invite', "Pass only the input the method's schema describes."],
    ["missing chat", { user: KAI }, "INPUT_INVALID", '"chat" is required', "Pass only the input the method's schema describes."],
    ["missing user", { chat: ALPHA_GROUP }, "INPUT_INVALID", '"user" is required', "Pass only the input the method's schema describes."],
  ]
  for (const [name, input, code, what, next] of cases) {
    const { fake, runtime } = withPersonal()
    const error = await refusalOf(() => run(runtime, "plan_invite", input, "personal"))
    assert.equal(error.code, code, name)
    assert.equal(error.what, what, name)
    assert.equal(error.next, next, name)
    assert.equal(inviteCalls(fake).length, 0, name)
  }

  const service = PERSONAL.chats.find((entry) => entry.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  {
    const { fake, runtime } = withPersonal()
    const serviceError = await refusalOf(() => run(runtime, "plan_invite", { chat: SERVICE_CHAT_ID, user: KAI }, "personal"))
    const unknownError = await refusalOf(() => run(runtimeFor(), "plan_invite", { chat: "4040404", user: KAI }, "personal"))
    assert.equal(serviceError.code, "INPUT_INVALID")
    assert.equal(serviceError.what.replaceAll(SERVICE_CHAT_ID, "<id>"), unknownError.what.replaceAll("4040404", "<id>"))
    assert.equal(inviteCalls(fake).length, 0)
  }
  {
    const { fake, runtime } = withPersonal()
    const serviceError = await refusalOf(() => run(runtime, "plan_invite", { chat: ALPHA_GROUP, user: SERVICE_CHAT_ID }, "personal"))
    const unknownError = await refusalOf(() => run(runtimeFor(), "plan_invite", { chat: ALPHA_GROUP, user: "4040404" }, "personal"))
    assert.equal(serviceError.code, "INPUT_INVALID")
    assert.equal(serviceError.what.replaceAll(SERVICE_CHAT_ID, "<id>"), unknownError.what.replaceAll("4040404", "<id>"))
    assert.equal(inviteCalls(fake).length, 0)
  }
  {
    const { fake, runtime } = withPersonal()
    const serviceError = await refusalOf(() =>
      run(runtime, "plan_invite", { chat: ALPHA_GROUP, user: `@${service.username}` }, "personal"),
    )
    const unknownError = await refusalOf(() => run(runtimeFor(), "plan_invite", { chat: ALPHA_GROUP, user: "@nobodyhere" }, "personal"))
    assert.equal(serviceError.code, "INPUT_INVALID")
    assert.equal(
      serviceError.what.replaceAll(String(service.username), "<name>"),
      unknownError.what.replaceAll("nobodyhere", "<name>"),
    )
    assert.equal(inviteCalls(fake).length, 0)
  }
})

test("commit_invite calls invite once with the planned chat and user, memberIdsOf holds the user and changed names chats only", async () => {
  const { fake, runtime } = withPersonal()
  const planned = await previewInvite(runtime, { chat: ALPHA_GROUP, user: KAI })
  const before = fake.calls.length
  const { bus, emitted } = recordingBus()
  const receipt = await commitInvite(runtime, planned, "personal", bus)
  assert.deepEqual(receipt, {
    account: "personal",
    chat_id: ALPHA_GROUP,
    chat: "Project Alpha",
    user_id: KAI,
    user: "Kai Example",
    invited: true,
    trust: "untrusted",
  })
  assert.deepEqual(withoutSignal(inviteCalls(fake)), [
    { method: "invite", alias: "personal", input: { chat: ALPHA_GROUP, user: KAI } },
  ])
  assert.deepEqual(
    fake.calls.slice(before).map((call) => call.method),
    ["user", "chat", "invite"],
  )
  assert.deepEqual(memberIdsOf(fake, "personal", ALPHA_GROUP), [KAI])
  const group = await fake.chat("personal", { id: ALPHA_GROUP })
  assert.equal(group?.members, 4)
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "invite" } },
  ])
})

test("port refusals at commit pass through unchanged with one invite call: already a member, privacy, cannotInvite and a wait", async () => {
  {
    const member = alreadyMember(KAI, ALPHA_GROUP)
    assert.equal(member.code, "INPUT_INVALID")
    assert.equal(member.what, `the user ${KAI} is already a member of the chat ${ALPHA_GROUP}`)
    assert.equal(member.next, "Nothing to do; tell the person.")
    const { fake, runtime } = withPersonal({ ...PERSONAL, memberIds: { [ALPHA_GROUP]: [KAI] } })
    const planned = await previewInvite(runtime, { chat: ALPHA_GROUP, user: KAI })
    const { bus, emitted } = recordingBus()
    const error = await refusalOf(() => commitInvite(runtime, planned, "personal", bus))
    assert.equal(error.code, member.code)
    assert.equal(error.what, member.what)
    assert.equal(error.next, member.next)
    assert.equal(inviteCalls(fake).length, 1)
    assert.deepEqual(emitted, [])
  }
  {
    const privacy = cannotBeInvited(KAI, ALPHA_GROUP)
    assert.equal(privacy.code, "PERMISSION_DENIED")
    assert.equal(privacy.what, `the privacy settings of the user ${KAI} do not let this account add them to the chat ${ALPHA_GROUP}`)
    assert.equal(privacy.next, "Tell the person; they can send that user an invite link themselves in Telegram.")
    const { fake, runtime } = withPersonal({ ...PERSONAL, privateUsers: [KAI] })
    const planned = await previewInvite(runtime, { chat: ALPHA_GROUP, user: KAI })
    const error = await refusalOf(() => commitInvite(runtime, planned))
    assert.equal(error.code, privacy.code)
    assert.equal(error.what, privacy.what)
    assert.equal(error.next, privacy.next)
    assert.equal(inviteCalls(fake).length, 1)
  }
  {
    const planted = cannotInvite(ALPHA_GROUP)
    const { fake, runtime } = withPersonal(PERSONAL, { inviteFailures: { personal: planted } })
    const planned = await previewInvite(runtime, { chat: ALPHA_GROUP, user: KAI })
    const error = await refusalOf(() => commitInvite(runtime, planned))
    assert.equal(error.code, planted.code)
    assert.equal(error.what, planted.what)
    assert.equal(error.next, planted.next)
    assert.equal(inviteCalls(fake).length, 1)
  }
  {
    const fake = fakeTelegram({ data: { personal: PERSONAL }, inviteFailures: { personal: mustWait(30) } })
    const runtime = runtimeFor(undefined, { provider: fake })
    const planned = await previewInvite(runtime, { chat: ALPHA_GROUP, user: KAI })
    const { bus, emitted } = recordingBus()
    const error = await refusalOf(() => commitInvite(runtime, planned, "personal", bus))
    assert.equal(error.code, "RATE_LIMITED")
    assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
    assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
    assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
    assert.equal(inviteCalls(fake).length, 1)
    assert.deepEqual(emitted, [])
  }
})

test("commit_invite refuses a group gone at commit as INPUT_INVALID and one turned into another kind as PLAN_INVALID", async () => {
  {
    const { runtime: plannedRuntime } = withPersonal()
    const planned = await previewInvite(plannedRuntime, { chat: ALPHA_GROUP, user: KAI })
    const goneData: FakeAccountData = { ...PERSONAL, chats: PERSONAL.chats.filter((entry) => entry.id !== ALPHA_GROUP) }
    const { fake, runtime } = withPersonal(goneData)
    const error = await refusalOf(() => commitInvite(runtime, planned))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, `no chat has the id ${ALPHA_GROUP}`)
    assert.equal(error.next, "Run chats_list and pass a chat id from it.")
    assert.equal(inviteCalls(fake).length, 0)
  }
  {
    const { runtime: plannedRuntime } = withPersonal()
    const planned = await previewInvite(plannedRuntime, { chat: ALPHA_GROUP, user: KAI })
    const changedData = changingChat(PERSONAL, ALPHA_GROUP, { kind: "channel" })
    const { fake, runtime } = withPersonal(changedData)
    const error = await refusalOf(() => commitInvite(runtime, planned))
    assert.equal(error.code, "PLAN_INVALID")
    assert.equal(error.what, `the chat ${ALPHA_GROUP} changed after the invite was planned`)
    assert.equal(error.next, "Plan the invite again, then commit the new planId.")
    assert.equal(inviteCalls(fake).length, 0)
  }
})

test("commit_invite refuses a stored plan that is missing, another action's plan or not a plan_invite answer", async () => {
  const { runtime: baseRuntime } = withPersonal()
  const planned = await previewInvite(baseRuntime, { chat: ALPHA_GROUP, user: KAI })
  const output = planned["output"] as Answer
  const sendPreview = answerOf(await run(baseRuntime, "plan_send", { to: KAI, text: "Hello" }, "personal"))
  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ["missing", undefined],
    ["another method", { ...planned, method: "commit_send" }],
    ["another action's plan", sendPreview],
    ["another account's alias", { ...planned, output: { ...output, account: "work" } }],
    ["a positive chat_id", { ...planned, output: { ...output, chat_id: KAI } }],
    ["a chat_id with a leading zero", { ...planned, output: { ...output, chat_id: "02000101" } }],
    ["the service chat as chat_id", { ...planned, output: { ...output, chat_id: SERVICE_CHAT_ID } }],
    ["a too long chat title", { ...planned, output: { ...output, chat: "x".repeat(201) } }],
    ["user_id equal to the plan's user", { ...planned, output: { ...output, user_id: PERSONAL_USER.id } }],
    ["user_id zero", { ...planned, output: { ...output, user_id: "0" } }],
    ["user_id with a leading zero", { ...planned, output: { ...output, user_id: "01000001" } }],
    ["user_id the service user", { ...planned, output: { ...output, user_id: SERVICE_CHAT_ID } }],
    ["user_id not a number", { ...planned, output: { ...output, user_id: "nobody" } }],
    ["plan user zero", { ...planned, user: "0" }],
    ["plan user with a leading zero", { ...planned, user: "01000001" }],
    ["a too long user name", { ...planned, output: { ...output, user: "x".repeat(201) } }],
    ["an extra plan key", { ...planned, note: "extra" }],
    ["a missing plan key", withoutKey(planned, "changes")],
    ["an extra output key", { ...planned, output: { ...output, note: "extra" } }],
    ["a missing output key", { ...planned, output: withoutKey(output, "trust") }],
    ["a wrong trust", { ...planned, trust: "trusted" }],
    ["a wrong output trust", { ...planned, output: { ...output, trust: "trusted" } }],
    ["a bad user", { ...planned, user: "nobody" }],
  ]
  for (const [name, value] of cases) {
    const { fake, runtime } = withPersonal()
    const error = await refusalOf(() =>
      run(
        runtime,
        "commit_invite",
        { planId: "plan_test" },
        "personal",
        { ok: true, agents: [] },
        value === undefined ? {} : { plan: value },
      ),
    )
    assert.equal(error.code, "PLAN_INVALID", name)
    assert.equal(error.what, "the stored plan is not the preview plan_invite answered", name)
    assert.equal(error.next, "Plan the invite again, then commit the new planId.", name)
    assert.equal(inviteCalls(fake).length, 0, name)
  }
})

test("a signed-in user that changed between invite plan and commit is ACCOUNT_MISMATCH and nobody is invited", async () => {
  const plannedRuntime = runtimeFor(undefined, { provider: fakeTelegram() })
  const planned = await previewInvite(plannedRuntime, { chat: WORK_GROUP, user: PRIYA }, "work")
  const changedData: FakeAccountData = { ...WORK, user: { id: "1000099", name: "Other Example" } }
  const changedFake = fakeTelegram({ data: { work: changedData } })
  const runtime = runtimeFor(undefined, { provider: changedFake })
  const error = await refusalOf(() => commitInvite(runtime, planned, "work"))
  assert.equal(error.code, "ACCOUNT_MISMATCH")
  assert.equal(error.what, 'the invite was planned as Telegram user 1000002, and the account "work" is signed in as 1000099')
  assert.equal(error.next, "Plan the invite again from the account that should invite.")
  assert.equal(inviteCalls(changedFake).length, 0)
})

test("a Read-only account refuses invite plan and commit with SCOPE_MISSING, while the other alias invites", async () => {
  const fake = fakeTelegram()
  const readRuntime = runtimeFor({ accounts: { work: { access: "read" }, personal: {} } }, { provider: fake })
  const planError = await refusalOf(() => run(readRuntime, "plan_invite", { chat: WORK_GROUP, user: PRIYA }, "work"))
  assert.ok(planError instanceof RefusalError)
  assert.equal(planError.code, "SCOPE_MISSING")
  assert.equal(planError.what, 'the account "work" is Read-only, so it cannot invite a person to a group')
  assert.equal(planError.next, "Sign in to telegram-work again with Read and write, then plan it again.")
  assert.equal(planError.account, "work")
  assert.deepEqual(planError.shortfall, INVITE_SHORTFALL)
  assert.equal(inviteCalls(fake).length, 0)

  const writeRuntime = runtimeFor(undefined, { provider: fake })
  const planned = await previewInvite(writeRuntime, { chat: WORK_GROUP, user: PRIYA }, "work")
  const commitError = await refusalOf(() => commitInvite(readRuntime, planned, "work"))
  assert.ok(commitError instanceof RefusalError)
  assert.equal(commitError.code, "SCOPE_MISSING")
  assert.equal(commitError.account, "work")
  assert.deepEqual(commitError.shortfall, INVITE_SHORTFALL)
  assert.equal(inviteCalls(fake).length, 0)

  const personal = await previewInvite(readRuntime, { chat: ALPHA_GROUP, user: KAI }, "personal")
  const receipt = await commitInvite(readRuntime, personal, "personal")
  assert.equal(receipt["account"], "personal")
  assert.deepEqual(withoutSignal(inviteCalls(fake)), [
    { method: "invite", alias: "personal", input: { chat: ALPHA_GROUP, user: KAI } },
  ])
})

test("a signed-out account is NEEDS_SIGN_IN at invite plan time and commit", async () => {
  {
    const fake = fakeTelegram({ signedOut: ["work"] })
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "plan_invite", { chat: WORK_GROUP, user: PRIYA }, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN")
    assert.ok(error.message.includes("telegram-work"))
    assert.equal(error.message.includes("telegram-personal"), false)
    assert.equal(inviteCalls(fake).length, 0)
  }
  {
    const plannedRuntime = runtimeFor(undefined, { provider: fakeTelegram() })
    const planned = await previewInvite(plannedRuntime, { chat: WORK_GROUP, user: PRIYA }, "work")
    const fake = fakeTelegram({ signedOut: ["work"] })
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => commitInvite(runtime, planned, "work"))
    assert.equal(error.code, "NEEDS_SIGN_IN")
    assert.equal(inviteCalls(fake).length, 0)
  }
})
