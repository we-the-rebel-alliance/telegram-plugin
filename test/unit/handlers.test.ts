import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { findSource } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { acceptAnswer } from "@we-the-rebel-alliance/plugin-contract/read"
import { manifest, sourceId } from "../../src/manifest.ts"
import { SEND_OUTPUT } from "../../src/handlers/send.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

const runtime = runtimeFor()

function codeOf(action: () => Promise<unknown>): Promise<string | undefined> {
  return action().then(
    () => undefined,
    (error: unknown) => (error instanceof SourceError ? error.code : undefined),
  )
}

function answerOf(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null)
  return value as Record<string, unknown>
}

test("status names the plugin, its host, both accounts and no unguarded agent", async () => {
  const answer = answerOf(await run(runtime, "status", {}))
  assert.equal(answer.name, "telegram")
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
  assert.equal(answer.version, pkg.version)
  assert.equal(answer.state, "ready")
  assert.equal(answer.nextStep, null)
  assert.deepEqual(answer.host, { version: "2.5.1", range: ">=2.4.5 <2.6.0", tested: ["2.5.1"] })
  const accounts = answer.accounts as Record<string, unknown>[]
  assert.deepEqual(accounts.map((account) => account.alias), ["work", "personal"])
  assert.ok(accounts.every((account) => account.state === "ready" && typeof account.owner === "object"))
  assert.deepEqual(answer.unguardedAgents, [])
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
  const answer = answerOf(await run(runtimeFor(undefined, { problems: ["the provider refused the refresh token at https://telegram.test/callback?token=secret-value"] }), "status", {}))
  assert.equal(answer.state, "error")
  assert.equal(answer.nextStep, "the provider refused the refresh token at https://telegram.test/callback?token=…")
})

test("probe answers the account's owner and no content", async () => {
  const answer = answerOf(await run(runtime, "probe", {}, "personal"))
  assert.equal(answer.account, "personal")
  assert.deepEqual(answer.owner, { id: "mailto:personal@telegram.test", label: "Personal" })
  assert.equal(answer.trust, "untrusted")
  assert.equal(answer.events, undefined)
})

test("probe refuses an unknown source and extra input", async () => {
  assert.equal(await codeOf(() => run(runtime, "probe", { source: "other" })), "SOURCE_UNKNOWN")
  assert.equal(await codeOf(() => run(runtime, "probe", { limit: 1 })), "INPUT_INVALID")
})

test("events_list answers a page the consumer's own check accepts", async () => {
  const answer = await run(runtime, "events_list", { source: "messages", since: "2026-11-01T00:00:00.000Z" })
  const source = findSource(manifest, sourceId)
  assert.ok(source !== undefined)
  const accepted = acceptAnswer(source, "work", answer)
  if (!accepted.ok) throw new Error(accepted.failure.message)
  assert.equal(accepted.kind, "events")
  assert.equal(accepted.page.events.length, 5)
})

test("events_list refuses an unknown source, an unknown scope key and an invalid limit", async () => {
  assert.equal(await codeOf(() => run(runtime, "events_list", { source: "other" })), "SOURCE_UNKNOWN")
  assert.equal(await codeOf(() => run(runtime, "events_list", { scope: { users: ["U1"] } })), "INPUT_INVALID")
  assert.equal(await codeOf(() => run(runtime, "events_list", { limit: 0 })), "INPUT_INVALID")
})

test("list_channels answers the account's channels and refuses an unknown source", async () => {
  assert.deepEqual(await run(runtime, "list_channels", {}, "work"), { options: [{ id: "C1", label: "general" }, { id: "C2", label: "random" }] })
  assert.equal(await codeOf(() => run(runtime, "list_channels", { source: "other" })), "SOURCE_UNKNOWN")
})

test("plan_send previews a message and writes nothing", async () => {
  const answer = answerOf(await run(runtime, "plan_send", { channel: "C1", text: " A planned message. " }))
  assert.equal(answer.method, "send_message")
  assert.equal(answer.trust, "untrusted")
  const output = answerOf(answer.output)
  assert.equal(output.account, "work")
  assert.equal(output.channel, "C1")
  assert.equal(output.text, "A planned message.")
  assert.equal(output.trust, "untrusted")
  assert.deepEqual(answer.reaches, [{ id: "channel:C1", label: "general" }])
  // The preview reads no written message: the page after it is the page before it.
  const page = answerOf(await run(runtime, "events_list", { source: "messages", since: "2026-11-01T00:00:00.000Z" }))
  assert.equal((page.events as readonly unknown[]).length, 5)
})

test("plan_send refuses an unknown channel, empty text and an over-long message", async () => {
  assert.equal(await codeOf(() => run(runtime, "plan_send", { channel: "C9", text: "hello" })), "INPUT_INVALID")
  assert.equal(await codeOf(() => run(runtime, "plan_send", { channel: "C1", text: "   " })), "INPUT_INVALID")
  assert.equal(await codeOf(() => run(runtime, "plan_send", { channel: "C1", text: "x".repeat(4001) })), "INPUT_INVALID")
})

test("send_message commits the planned message, emits changed and refuses a foreign plan", async () => {
  const emitted: Array<{ readonly event: string; readonly data: unknown }> = []
  const bus = recordingBus(emitted)
  const plan = answerOf(await run(runtime, "plan_send", { channel: "C2", text: "A committed message." }))
  const answered = answerOf(
    await run(runtime, "send_message", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan, bus }),
  )
  // The pair `act` checks: the action's output, and trust. The message's fields are inside `output`.
  assert.deepEqual(Object.keys(answered).sort(), ["output", "trust"])
  assert.equal(answered.trust, "untrusted")
  const output = answerOf(answered.output)
  assert.equal(output.account, "work")
  assert.equal(output.channel, "C2")
  assert.equal(output.text, "A committed message.")
  assert.equal(output.trust, "untrusted")
  assert.match(String(output.message_id), /^m-work-sent-1$/)
  assert.deepEqual(emitted, [{ event: "changed", data: { capability: "telegram.messages", account: "work", reason: "send_message" } }])
  // The commit is a real write: the next page carries the message it posted.
  const page = answerOf(await run(runtime, "events_list", { source: "messages", since: "2026-11-01T00:00:00.000Z" }))
  const ids = (page.events as ReadonlyArray<{ readonly external_id: string }>).map((event) => event.external_id)
  assert.ok(ids.includes("m-work-sent-1"))
})

test("a commit answers exactly the action's output and trust, as act checks it", async () => {
  // The action's declared output is what `act` checks the commit's `output` against; the commit's own schema is the
  // pair `{ output, trust }`. Keeping them in step is the difference between a working commit and SCHEMA_VIOLATION.
  const action = manifest.actions.find((item) => item.id === "telegram.messages.send")
  assert.ok(action !== undefined)
  const shape = SEND_OUTPUT as { readonly properties?: Record<string, unknown>; readonly required?: readonly string[] }
  assert.deepEqual([...(shape.required ?? [])].sort(), ["output", "trust"])
  assert.deepEqual(shape.properties?.output, action.output, "the commit's output schema is not the action's output")
  const plan = answerOf(await run(runtime, "plan_send", { channel: "C1", text: "Checked pair." }))
  const answered = answerOf(await run(runtime, "send_message", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan }))
  assert.deepEqual(Object.keys(answered).sort(), ["output", "trust"])
})

test("send_message refuses a plan it did not write", async () => {
  assert.equal(
    await codeOf(() => run(runtime, "send_message", { planId: "plan_test" }, "work", { ok: true, agents: [] }, { plan: { method: "something_else" } })),
    "PLAN_INVALID",
  )
  assert.equal(
    await codeOf(() => run(runtime, "send_message", { planId: "plan_test" }, "work", { ok: true, agents: [] }, {})),
    "PLAN_INVALID",
  )
})
