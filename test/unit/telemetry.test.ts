import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { createAccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { isTraceparent, traceIdOf, validateEvent, type TelemetryEvent } from "@we-the-rebel-alliance/plugin-contract/telemetry"
import { manifest, version } from "../../src/manifest.ts"
import { PERSONAL_USER, WORK_USER } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

/** The events a log holds, each checked against the contract's catalogue. */
function eventsAt(path: string): TelemetryEvent[] {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return []
  }
  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const checked = validateEvent(JSON.parse(line) as unknown)
      if (!checked.ok) throw new Error(`the log holds an event that does not validate: ${checked.problems.join("; ")}`)
      return checked.value
    })
}

test("a status writes one account.signed_in@1 event per ready account with plain subjects.acct, and a repeated status writes none", async () => {
  const directory = mkdtempSync(join(tmpdir(), "account-events-"))
  try {
    const path = join(directory, "events.jsonl")
    const runtime = runtimeFor(undefined, { accountTelemetry: createAccountTelemetry(manifest, { version, path }) })

    await run(runtime, "status", {})
    const first = eventsAt(path)
    assert.deepEqual(
      first.map((event) => event.type),
      ["account.signed_in@1", "account.signed_in@1"],
    )
    assert.deepEqual(
      first.map((event) => event.subjects?.acct),
      [`telegram:${WORK_USER.id}`, `telegram:${PERSONAL_USER.id}`],
    )
    assert.deepEqual(
      first.map((event) => event.data.account),
      ["work", "personal"],
    )
    for (const event of first) {
      assert.equal(isTraceparent(event.traceparent), true)
      assert.equal(traceIdOf(event.traceparent ?? ""), "4bf92f3577b34da6a3ce929d0e0e4736")
    }

    await run(runtime, "status", {})
    assert.equal(eventsAt(path).length, first.length, "a repeated status wrote an event for an unchanged account")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
