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
  assert.deepEqual(answer.host, { version: "2.5.1", range: ">=2.4.5 <2.6.0", tested: ["2.5.1"] })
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

test("status keeps a plain failure's text out of the answer and scrubs a SourceError's reason", async () => {
  const phone = ["+", "44", "7700", "900", "123"].join("")
  const digits = phone.slice(1)
  const registration = ["123", "4567"].join("")
  const hexWord = ["0123456789abcdef", "0123456789abcdef"].join("")
  const word30 = ["abcdefghij", "abcdefghij", "abcdefghij"].join("")
  const exact = `PHONE_NUMBER_INVALID for ${phone} with registration ${registration} ${hexWord}`
  const planted = [phone, digits, registration, hexWord, word30]
  const cases: ReadonlyArray<{ readonly name: string; readonly error: Error; readonly fixed: boolean }> = [
    { name: "plain Error", error: new Error(exact), fixed: true },
    {
      name: "SourceError",
      error: new SourceError({ code: "RATE_LIMITED", what: exact, next: "Try again later." }),
      fixed: false,
    },
    {
      name: "SourceError with a 30-character word",
      error: new SourceError({ code: "UNAVAILABLE", what: `${exact} ${word30}`, next: "Try again later." }),
      fixed: false,
    },
  ]
  for (const item of cases) {
    const runtime = runtimeFor(undefined, { provider: fakeTelegram({ failures: { work: item.error } }) })
    const answer = answerOf(await run(runtime, "status", {}))
    const accounts = answer.accounts as ReadonlyArray<Record<string, unknown>>
    const work = accounts.find((account) => account["alias"] === "work")
    const personal = accounts.find((account) => account["alias"] === "personal")
    assert.ok(work !== undefined, item.name)
    assert.equal(work["state"], "error", item.name)
    assert.equal(work["integrationID"], "telegram-work", item.name)
    assert.equal(typeof work["reason"], "string", item.name)
    if (item.fixed) assert.equal(work["reason"], "The account could not be read.", item.name)
    else assert.match(String(work["reason"]), /redacted/, item.name)
    const json = JSON.stringify(answer)
    for (const value of planted) assert.ok(!json.includes(value), `${item.name}: the answer carried ${value}`)
    assert.deepEqual(
      personal,
      { alias: "personal", state: "ready", integrationID: "telegram-personal", owner: personalOwner },
      item.name,
    )
    validates(STATUS_SCHEMA, answer)
  }
})

test("status and probe label a user by username when the name is empty and by id when both are missing", async () => {
  const provider = {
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
    assert.deepEqual(fake.calls, [])
  }
})

test("malformed input is refused with INPUT_INVALID for every method", async () => {
  for (const method of ["status", "accounts_list", "probe"] as const) {
    const extra = await refusalOf(() => run(runtime, method, { limit: 1 }))
    assert.equal(extra.code, "INPUT_INVALID", `${method} extra key`)
    const wrong = await refusalOf(() => run(runtime, method, "not an object" as unknown as Readonly<Record<string, unknown>>))
    assert.equal(wrong.code, "INPUT_INVALID", `${method} wrong type`)
  }
  const wrongSource = await refusalOf(() => run(runtime, "probe", { source: 7 }))
  assert.equal(wrongSource.code, "INPUT_INVALID")
  const accountKey = await refusalOf(() => run(runtime, "probe", { account: "work" }))
  assert.equal(accountKey.code, "INPUT_INVALID")
})
