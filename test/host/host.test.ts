import assert from "node:assert/strict"
import { test } from "node:test"
import { assertHost } from "@we-the-rebel-alliance/plugin-contract/register"
import { manifest } from "../../src/manifest.ts"

const context = (version: string, options: Readonly<Record<string, unknown>> = {}) => ({ app: { version }, options })

test("the exact supported host starts, and tested stays empty pending binary proof", () => {
  assert.doesNotThrow(() => assertHost(context("2.6.7"), manifest))
  assert.deepEqual(manifest.plugin.host, { opencode: "2.6.7", tested: [] })
})

test("an untested host starts and reports untested status, and only a missing required API is refused by name", () => {
  for (const version of ["2.7.0", "2.6.6", "2.6.4", "2.5.1", "2.4.5", "3.0.0", "not a version"]) {
    const status = assertHost(context(version, { allowUntestedHost: true }), manifest)
    assert.equal(status.tested, false, version)
    assert.equal(status.range, "2.6.7", version)
    assert.match(status.note ?? "", /is untested with telegram/, version)
  }
  const incomplete = { app: { version: "2.6.7" }, options: {}, agent: {} }
  assert.throws(
    () => assertHost(incomplete, manifest),
    (error: unknown) => error instanceof Error && error.message.includes("ctx.agent.list"),
  )
})
