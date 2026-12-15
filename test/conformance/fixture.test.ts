import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { findSource } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { acceptAnswer } from "@we-the-rebel-alliance/plugin-contract/read"
import { manifest, packageName, sourceId } from "../../src/manifest.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

interface RecordedCase {
  readonly name: string
  readonly input: Readonly<Record<string, unknown>>
  readonly expect?: unknown
  readonly answer?: unknown
  readonly refuses?: string
}

interface Fixture {
  readonly plugin: string
  readonly namespace: string
  readonly accounts: { readonly real: boolean; readonly aliases: readonly string[] }
  readonly sources: Record<string, { readonly cases: readonly RecordedCase[]; readonly probe: { readonly input: Readonly<Record<string, unknown>>; readonly answer: unknown }; readonly suggest: { readonly input: Readonly<Record<string, unknown>>; readonly answer: unknown } }>
  readonly events: { readonly emitted: readonly string[]; readonly status: unknown }
  readonly actions?: ReadonlyArray<{ readonly id: string; readonly preview?: { readonly answer?: unknown }; readonly commit?: { readonly answer?: unknown } }>
  readonly rpc?: { readonly inputs?: Readonly<Record<string, Readonly<Record<string, unknown>>>> }
}

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Fixture
const runtime = runtimeFor()
const source = findSource(manifest, sourceId)
const recorded = fixture.sources[sourceId]
if (source === undefined) throw new Error(`the manifest declares no ${sourceId} source`)
if (recorded === undefined) throw new Error(`fixtures/conformance.json records no ${sourceId} source`)

/** The input a handler sees: register removes the account selector. */
function answerOf(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null)
  return value as Record<string, unknown>
}

function withoutAccount(input: Readonly<Record<string, unknown>>): { readonly account: string; readonly input: Record<string, unknown> } {
  const { account, ...rest } = input
  return { account: typeof account === "string" ? account : "work", input: rest }
}

test("the fixture was recorded for this package and names the real two-account run", () => {
  assert.equal(fixture.plugin, packageName)
  assert.equal(fixture.namespace, manifest.plugin.summary)
  assert.equal(fixture.accounts.real, true)
  assert.deepEqual(fixture.accounts.aliases, ["work", "personal"])
})

test("every recorded page is what the handlers answer today", async () => {
  for (const item of recorded.cases) {
    const { account, input } = withoutAccount(item.input)
    if (item.refuses !== undefined) {
      await assert.rejects(
        () => run(runtime, "events_list", input, account),
        (error: unknown) => error instanceof SourceError && error.message === item.refuses,
        item.name,
      )
      continue
    }
    const answer = await run(runtime, "events_list", input, account)
    assert.deepEqual(answer, item.answer, item.name)
    const accepted = acceptAnswer(source, account, answer)
    if (!accepted.ok) throw new Error(`${item.name}: ${accepted.failure.message}`)
  }
})

test("the tie cases page two messages at one time, and their union is exactly both", () => {
  const answerOfCase = (name: string): ReadonlyArray<{ readonly external_id: string }> => {
    const item = recorded.cases.find((candidate) => candidate.name === name)
    assert.ok(item !== undefined && typeof item.answer === "object" && item.answer !== null, name)
    return (item.answer as { readonly events: ReadonlyArray<{ readonly external_id: string }> }).events
  }
  const first = answerOfCase("one event at a time, the first of a tie")
  const second = answerOfCase("the cursor after the first of a tie lists the second")
  assert.deepEqual(first.map((event) => event.external_id), ["m-work-tie-a"])
  assert.deepEqual(second.map((event) => event.external_id), ["m-work-tie-b"])
  const ids = [...first, ...second].map((event) => event.external_id)
  assert.deepEqual(ids, ["m-work-tie-a", "m-work-tie-b"])
  assert.equal(new Set(ids).size, ids.length)
})

test("the recorded probe and suggest answers are what the handlers answer today", async () => {
  const probe = withoutAccount(recorded.probe.input)
  assert.deepEqual(await run(runtime, "probe", probe.input, probe.account), recorded.probe.answer)
  const suggest = withoutAccount(recorded.suggest.input)
  assert.deepEqual(await run(runtime, "list_channels", suggest.input, suggest.account), recorded.suggest.answer)
})

test("the recorded status is what the status handler answers today", async () => {
  assert.deepEqual(await run(runtime, "status", {}), fixture.events.status)
})

test("the recorded preview replays through plan_send, which writes nothing", async () => {
  const action = fixture.actions?.find((item) => item.id === "telegram.messages.send")
  assert.ok(action !== undefined, "fixtures/conformance.json records no telegram.messages.send action")
  const recorded = action.preview?.answer
  assert.ok(recorded !== undefined, "the action records no preview")
  // The preview's fields sit at the top level of plan_send's answer; planId and method are the register's.
  const plan = answerOf(recorded)
  const sendInput = withoutAccount(fixture.rpc?.inputs?.plan_send ?? {})
  const preview = answerOf(await run(runtime, "plan_send", sendInput.input, sendInput.account))
  assert.deepEqual(preview.output, plan.output, "the preview's output drifted from the recording")
  assert.deepEqual(preview.reaches, plan.reaches, "the preview's reaches drifted from the recording")
  assert.deepEqual(preview.changes, plan.changes, "the preview's changes drifted from the recording")
  assert.equal(preview.cost, plan.cost, "the preview's cost drifted from the recording")
  assert.equal(preview.trust, "untrusted")
  // The preview answered no message id, and wrote nothing: the page is what the feed held before it.
  assert.equal((answerOf(preview.output))["message_id"], undefined)
  const page = answerOf(await run(runtime, "events_list", { source: "messages", since: "2026-11-01T00:00:00.000Z" }, "work"))
  assert.equal((page.events as readonly unknown[]).length, 5)
})

test("the recorded commit replays through send_message against the preview's plan, and answers { output, trust }", async () => {
  const action = fixture.actions?.find((item) => item.id === "telegram.messages.send")
  assert.ok(action !== undefined)
  const recorded = action.commit?.answer
  assert.ok(recorded !== undefined, "the action records no commit")
  const expected = answerOf(recorded)
  // The commit reads the plan the preview answers; a fresh provider makes the plan and the posted message in one run.
  const sendInput = withoutAccount(fixture.rpc?.inputs?.plan_send ?? {})
  const plan = answerOf(await run(runtime, "plan_send", sendInput.input, sendInput.account))
  const emitted: Array<{ readonly event: string; readonly data: unknown }> = []
  const posted = answerOf(await run(runtime, "send_message", { planId: "plan_replay" }, "work", { ok: true, agents: [] }, { plan, bus: recordingBus(emitted) }))
  // The pair `act` checks: the action's output, and trust.
  assert.deepEqual(Object.keys(posted).sort(), ["output", "trust"])
  assert.equal(posted.trust, "untrusted")
  const output = answerOf(posted.output)
  const recordedOutput = answerOf(expected.output)
  assert.equal(output.account, recordedOutput.account)
  assert.equal(output.channel, recordedOutput.channel)
  assert.equal(output.text, recordedOutput.text)
  // The recorded commit's message id is the first the fake provider created; a fresh run creates the same one.
  assert.equal(output.message_id, recordedOutput.message_id)
  assert.equal(output.trust, "untrusted")
  assert.match(String(output.message_id), /\S/)
  assert.deepEqual(emitted, [{ event: "changed", data: { capability: "telegram.messages", account: "work", reason: "send_message" } }])
  const page = answerOf(await run(runtime, "events_list", { source: "messages", since: "2026-11-01T00:00:00.000Z" }, "work"))
  assert.ok((page.events as ReadonlyArray<{ readonly external_id: string }>).some((event) => event.external_id === output.message_id))
})

test("the fixture declares the changed event and no other", () => {
  assert.deepEqual(fixture.events?.emitted, ["changed"])
})
