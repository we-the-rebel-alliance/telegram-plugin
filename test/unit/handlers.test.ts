import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { STATUS_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { PROBE_SCHEMA, SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { ACCOUNTS_SCHEMA } from "../../src/handlers/accounts.ts"
import { fakeTelegram, PERSONAL_USER, WORK_USER } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

const runtime = runtimeFor()

function answerOf(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Record<string, unknown>
}

/** Run one call and return the SourceError it throws. */
async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

/** Prove an answer validates against its output schema. */
function validates(schema: JsonSchema, answer: unknown): void {
  const compiled = inlineOutputSchema(schema)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
}

const personalOwner = { id: `telegram:${PERSONAL_USER.id}`, label: PERSONAL_USER.name }
const workOwner = { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name }

test("status reports both signed-in accounts with their own owners and integration ids", async () => {
  const fake = fakeTelegram()
  const answer = answerOf(await run(runtimeFor(undefined, { provider: fake }), "status", {}))
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
  assert.equal(answer.name, "telegram")
  assert.equal(answer.version, pkg.version)
  assert.equal(answer.state, "ready")
  assert.equal(answer.nextStep, null)
  assert.deepEqual(answer.host, {
    version: "2.6.7",
    range: "2.6.7",
    tested: [],
    note: "OpenCode 2.6.7 is the supported target for telegram, and has not been recorded as tested yet.",
  })
  assert.deepEqual(answer.accounts, [
    { alias: "work", state: "ready", integrationID: "telegram-work", owner: workOwner },
    { alias: "personal", state: "ready", integrationID: "telegram-personal", owner: personalOwner },
  ])
  assert.deepEqual(answer.unguardedAgents, [])
  validates(STATUS_SCHEMA, answer)
  assert.deepEqual(
    fake.calls.map((call) => call.alias),
    ["work", "personal"],
  )
})

test("status names an agent that no longer holds the generated rules", async () => {
  const answer = answerOf(await run(runtime, "status", {}, "work", { ok: true, agents: ["build"] }))
  assert.deepEqual(answer.unguardedAgents, ["build"])
})

test("status reports a failed agent list as a problem and no agent", async () => {
  const answer = answerOf(await run(runtime, "status", {}, "work", { ok: false, error: "the agent list could not be read" }))
  assert.equal(answer.state, "error")
  assert.equal(answer.nextStep, "the agent list could not be read")
  assert.deepEqual(answer.unguardedAgents, [])
})

test("status redacts a next step and reports an error state", async () => {
  const answer = answerOf(
    await run(
      runtimeFor(undefined, { problems: ["the provider refused the refresh token at https://example.test/callback?token=secret-value"] }),
      "status",
      {},
    ),
  )
  assert.equal(answer.state, "error")
  assert.equal(answer.nextStep, "the provider refused the refresh token at https://example.test/callback?token=…")
})

test("status reads problems at call time when they are a function", async () => {
  let calls = 0
  const runtime = runtimeFor(undefined, {
    problems: () => {
      calls += 1
      return calls === 1 ? [] : ["the second problem"]
    },
  })
  assert.equal(calls, 0)
  const first = answerOf(await run(runtime, "status", {}))
  assert.equal(calls, 1)
  assert.equal(first.nextStep, null)
  const second = answerOf(await run(runtime, "status", {}))
  assert.equal(calls, 2)
  assert.equal(second.state, "error")
  assert.equal(second.nextStep, "the second problem")
})

test("status marks an alias without a session needs_sign_in and leaves the other ready", async () => {
  const runtime = runtimeFor(undefined, { provider: fakeTelegram({ signedOut: ["work"] }) })
  const answer = answerOf(await run(runtime, "status", {}))
  assert.equal(answer.state, "needs_sign_in")
  assert.equal(typeof answer.nextStep, "string")
  assert.ok(String(answer.nextStep).length > 0)
  assert.match(String(answer.nextStep), /sign in/i)
  assert.deepEqual(answer.accounts, [
    { alias: "work", state: "needs_sign_in", integrationID: "telegram-work" },
    { alias: "personal", state: "ready", integrationID: "telegram-personal", owner: personalOwner },
  ])
  validates(STATUS_SCHEMA, answer)
})

test("status gives only a coded or fixed reason and never echoes error text", async () => {
  const country = ["+", "44"].join("")
  const phone = [country, "7700", "900", "123"].join(" ")
  const compactPhone = phone.replaceAll(" ", "")
  const registration = ["123", "4567"].join("")
  const longWord = ["abcdefghij", "abcdefghij", "abcdefghij"].join("")
  const planted = [phone, compactPhone, registration, longWord]
  const errorText = `call ${phone} with registration ${registration} and ${longWord}`
  const fixed = "The account could not be read."
  const cases: ReadonlyArray<readonly [string, unknown, string]> = [
    [
      "SourceError with a contract code",
      new SourceError({ code: "RATE_LIMITED", what: errorText, next: `Try again with ${longWord}.` }),
      `RATE_LIMITED: ${fixed}`,
    ],
    ["plain Error", new Error(errorText), fixed],
    ["thrown string", errorText, fixed],
    [
      "SourceError with a malformed code",
      new SourceError({ code: "bad" as never, what: errorText, next: "Try again later." }),
      fixed,
    ],
  ]
  for (const [name, thrown, expected] of cases) {
    const provider =
      thrown instanceof Error
        ? fakeTelegram({ failures: { work: thrown } })
        : {
            ...fakeTelegram(),
            async user(alias: string) {
              if (alias === "work") throw thrown
              return PERSONAL_USER
            },
          }
    const runtime = runtimeFor(undefined, { provider })
    const answer = answerOf(await run(runtime, "status", {}))
    const accounts = answer.accounts as ReadonlyArray<Record<string, unknown>>
    const work = accounts.find((account) => account["alias"] === "work")
    const personal = accounts.find((account) => account["alias"] === "personal")
    assert.ok(work !== undefined, name)
    assert.equal(work["state"], "error", name)
    assert.equal(work["integrationID"], "telegram-work", name)
    assert.equal(work["reason"], expected, name)
    const json = JSON.stringify(answer)
    for (const value of planted) assert.ok(!json.includes(value), `${name}: the answer carried ${value}`)
    assert.deepEqual(personal, { alias: "personal", state: "ready", integrationID: "telegram-personal", owner: personalOwner }, name)
    validates(STATUS_SCHEMA, answer)
  }
})

test("status and probe label a user by username when the name is empty and by id when both are missing", async () => {
  const provider = {
    ...fakeTelegram(),
    async user(alias: string) {
      return alias === "work" ? { id: "1000003", name: "", username: "ana_example" } : { id: "1000004", name: "" }
    },
  }
  const runtime = runtimeFor(undefined, { provider })
  const status = answerOf(await run(runtime, "status", {}))
  assert.deepEqual(status.accounts, [
    { alias: "work", state: "ready", integrationID: "telegram-work", owner: { id: "telegram:1000003", label: "@ana_example" } },
    { alias: "personal", state: "ready", integrationID: "telegram-personal", owner: { id: "telegram:1000004", label: "1000004" } },
  ])
  const probe = answerOf(await run(runtime, "probe", {}, "personal"))
  assert.deepEqual(probe.owner, { id: "telegram:1000004", label: "1000004" })
})

test("status and probe trim whitespace from names and usernames before choosing a label", async () => {
  const provider = {
    ...fakeTelegram(),
    async user(alias: string) {
      return alias === "work"
        ? { id: "1000003", name: "   ", username: " ana_example " }
        : { id: "1000004", name: "   ", username: "   " }
    },
  }
  const runtime = runtimeFor(undefined, { provider })
  const status = answerOf(await run(runtime, "status", {}))
  assert.deepEqual(status.accounts, [
    { alias: "work", state: "ready", integrationID: "telegram-work", owner: { id: "telegram:1000003", label: "@ana_example" } },
    { alias: "personal", state: "ready", integrationID: "telegram-personal", owner: { id: "telegram:1000004", label: "1000004" } },
  ])
  const probe = answerOf(await run(runtime, "probe", {}, "personal"))
  assert.deepEqual(probe.owner, { id: "telegram:1000004", label: "1000004" })
})

test("accounts_list lists both signed-in accounts in the options' order, marked untrusted", async () => {
  const fake = fakeTelegram()
  const answer = answerOf(await run(runtimeFor(undefined, { provider: fake }), "accounts_list", {}))
  assert.deepEqual(answer, {
    accounts: [
      { account: "work", userId: WORK_USER.id, user: WORK_USER.name },
      { account: "personal", userId: PERSONAL_USER.id, user: PERSONAL_USER.name, username: PERSONAL_USER.username },
    ],
    trust: "untrusted",
  })
  validates(ACCOUNTS_SCHEMA, answer)
  assert.deepEqual(
    fake.calls.map((call) => call.alias),
    ["work", "personal"],
  )
})

test("accounts_list trims whitespace and omits a blank user or username", async () => {
  const provider = {
    ...fakeTelegram(),
    async user(alias: string) {
      return alias === "work"
        ? { id: "1000003", name: "   ", username: " ana_example " }
        : { id: "1000004", name: "   ", username: "   " }
    },
  }
  const answer = answerOf(await run(runtimeFor(undefined, { provider }), "accounts_list", {}))
  assert.deepEqual(answer, {
    accounts: [
      { account: "work", userId: "1000003", username: "ana_example" },
      { account: "personal", userId: "1000004" },
    ],
    trust: "untrusted",
  })
  validates(ACCOUNTS_SCHEMA, answer)
})

test("accounts_list leaves out an alias without a session and one whose read fails", async () => {
  const signedOut = answerOf(await run(runtimeFor(undefined, { provider: fakeTelegram({ signedOut: ["work"] }) }), "accounts_list", {}))
  assert.deepEqual(signedOut, {
    accounts: [{ account: "personal", userId: PERSONAL_USER.id, user: PERSONAL_USER.name, username: PERSONAL_USER.username }],
    trust: "untrusted",
  })
  const failed = answerOf(
    await run(runtimeFor(undefined, { provider: fakeTelegram({ failures: { work: new Error("the read failed") } }) }), "accounts_list", {}),
  )
  assert.deepEqual(failed, signedOut)
})

test("probe answers each alias's own owner, never the other's", async () => {
  for (const [alias, user, other] of [
    ["work", WORK_USER, PERSONAL_USER],
    ["personal", PERSONAL_USER, WORK_USER],
  ] as const) {
    const fake = fakeTelegram()
    const answer = answerOf(await run(runtimeFor(undefined, { provider: fake }), "probe", {}, alias))
    assert.equal(answer.account, alias)
    assert.deepEqual(answer.owner, { id: `telegram:${user.id}`, label: user.name })
    assert.ok((answer.owner as { readonly id: string }).id !== `telegram:${other.id}`)
    assert.equal(answer.trust, "untrusted")
    assert.equal(answer.source, undefined)
    validates(PROBE_SCHEMA, answer)
    assert.deepEqual(
      fake.calls.map((call) => call.alias),
      [alias],
    )
  }
})

test("probe refuses an alias with no session with NEEDS_SIGN_IN in the contract form", async () => {
  const runtime = runtimeFor(undefined, { provider: fakeTelegram({ signedOut: ["work"] }) })
  const error = await refusalOf(() => run(runtime, "probe", {}, "work"))
  assert.equal(error.code, "NEEDS_SIGN_IN")
  assert.match(error.message, /^NEEDS_SIGN_IN: .+\. Next step: .+\.$/)
})

test("probe refuses any source, and refuses it before reading the port", async () => {
  for (const source of ["messages", "other"]) {
    const fake = fakeTelegram()
    const error = await refusalOf(() => run(runtimeFor(undefined, { provider: fake }), "probe", { source }, "work"))
    assert.equal(error.code, "SOURCE_UNKNOWN", source)
    assert.equal(error.next, 'Pass "chats", "direct" or "mentions", or omit source to read the owner only.')
    assert.deepEqual(fake.calls, [])
  }
})

test("a refusal names at most eight unknown keys and counts the rest", async () => {
  const input = Object.fromEntries(Array.from({ length: 2000 }, (_, index) => [`unknown_${index}`, index]))
  const error = await refusalOf(() => run(runtime, "chats_list", input))
  assert.equal(error.code, "INPUT_INVALID")
  assert.ok(error.message.length < 2000, `refusal was ${error.message.length} characters`)
  assert.ok(error.what.includes('"unknown_0"'))
  assert.ok(error.what.includes('"unknown_7"'))
  assert.equal(error.what.includes('"unknown_8"'), false)
  assert.ok(error.what.includes("1992 more"))
})

test("malformed input is refused with INPUT_INVALID for every method", async () => {
  for (const method of [
    "status",
    "accounts_list",
    "accounts_add",
    "accounts_remove",
    "probe",
    "chats_list",
    "folders_list",
    "chat_read",
    "search",
    "thread_read",
    "events_list",
    "direct_list",
    "mentions_list",
    "plan_send",
    "commit_send",
    "plan_reply",
    "commit_reply",
    "plan_edit",
    "commit_edit",
    "plan_delete",
    "commit_delete",
    "plan_mark_read",
    "commit_mark_read",
    "plan_draft",
    "commit_draft",
    "plan_note",
    "commit_note",
    "plan_react",
    "commit_react",
    "plan_schedule",
    "commit_schedule",
    "scheduled_list",
    "plan_schedule_cancel",
    "commit_schedule_cancel",
    "plan_poll",
    "commit_poll",
    "poll_read",
    "file_read",
    "plan_invite",
    "commit_invite",
  ] as const) {
    const extra = await refusalOf(() => run(runtime, method, { notAField: 1 }))
    assert.equal(extra.code, "INPUT_INVALID", `${method} extra key`)
    const wrong = await refusalOf(() => run(runtime, method, "not an object" as unknown as Readonly<Record<string, unknown>>))
    assert.equal(wrong.code, "INPUT_INVALID", `${method} wrong type`)
  }
  const malformed: ReadonlyArray<readonly [Parameters<typeof run>[1], Readonly<Record<string, unknown>>, string]> = [
    ["probe", { source: 7 }, "probe wrong source type"],
    ["probe", { account: "work" }, "probe account key"],
    ["chats_list", { limit: 1, extra: true }, "chats_list unknown key"],
    ["chats_list", { limit: "5" }, "chats_list wrong limit type"],
    ["chats_list", { limit: 0 }, "chats_list limit below range"],
    ["folders_list", { extra: true }, "folders_list unknown key"],
    ["folders_list", { source: 7 }, "folders_list wrong source type"],
    ["chat_read", { chat: "2000101", extra: true }, "chat_read unknown key"],
    ["chat_read", { chat: 5 }, "chat_read wrong chat type"],
    ["chat_read", {}, "chat_read missing chat"],
    ["chat_read", { chat: "2000101", limit: "5" }, "chat_read wrong limit type"],
    ["chat_read", { chat: "2000101", limit: 101 }, "chat_read limit above range"],
    ["search", { query: "code", extra: true }, "search unknown key"],
    ["search", { query: 5 }, "search wrong query type"],
    ["search", {}, "search missing query"],
    ["search", { query: "   " }, "search blank query"],
    ["search", { query: "code", limit: 0 }, "search limit below range"],
    ["thread_read", {}, "thread_read neither way in"],
    ["events_list", { scope: { chats: ["2000101"] }, limit: 0 }, "events_list limit below range"],
    ["direct_list", { limit: 0 }, "direct_list limit below range"],
    ["mentions_list", { scope: { chats: ["2000101"] } }, "mentions_list scope"],
  ]
  for (const [method, input, name] of malformed) {
    const error = await refusalOf(() => run(runtime, method, input))
    assert.equal(error.code, "INPUT_INVALID", name)
  }
})
