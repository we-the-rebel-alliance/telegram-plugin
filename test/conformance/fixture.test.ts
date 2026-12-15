import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { manifest, packageName } from "../../src/manifest.ts"
import { run, runtimeFor } from "../support/handlers.ts"

interface Fixture {
  readonly plugin: string
  readonly namespace: string
  readonly accounts: {
    readonly real: boolean
    readonly aliases: readonly string[]
    readonly required: { readonly method: string; readonly code: string }
    readonly unknown: { readonly method: string; readonly account: string; readonly code: string }
  }
  readonly probe: Readonly<Record<string, unknown>>
  readonly events: { readonly emitted: readonly string[]; readonly status: unknown }
}

const fixture = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as Fixture
const runtime = runtimeFor()

test("the fixture was recorded for this package and names two accounts", () => {
  assert.equal(fixture.plugin, packageName)
  assert.equal(fixture.namespace, manifest.plugin.summary)
  assert.equal(fixture.accounts.real, true)
  assert.deepEqual(fixture.accounts.aliases, ["work", "personal"])
  assert.deepEqual(fixture.accounts.required, { method: "probe", code: "ACCOUNT_REQUIRED" })
  assert.deepEqual(fixture.accounts.unknown, { method: "probe", account: "nobodyhere", code: "ACCOUNT_UNKNOWN" })
})

test("the recorded status and probe answers are what the handlers answer today", async () => {
  assert.deepEqual(await run(runtime, "status", {}), fixture.events.status)
  for (const alias of fixture.accounts.aliases) {
    assert.deepEqual(await run(runtime, "probe", {}, alias), fixture.probe[alias], alias)
  }
})

test("the fixture declares no bus event", () => {
  assert.deepEqual(fixture.events.emitted, [])
  assert.deepEqual(manifest.events, {})
})

test("the fixture holds nothing shaped like a phone number, a session or a registration value", () => {
  const data = JSON.parse(readFileSync(new URL("../../fixtures/conformance.json", import.meta.url), "utf8")) as unknown
  const forbiddenKey = /^(?:phone|phone_number|session|session_string|api_id|api_hash|registration)$/i
  const phone = /^\+\d{8,15}$/
  const barePhone = /^\d{10,15}$/
  const opaque = /^[A-Za-z0-9+/=_-]{64,}$/
  const visit = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      assert.doesNotMatch(value, phone, `${path} is shaped like a phone number`)
      assert.doesNotMatch(value, barePhone, `${path} is shaped like a phone number`)
      assert.doesNotMatch(value, opaque, `${path} is shaped like a session or registration value`)
      return
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        visit(item, `${path}[${index}]`)
      })
      return
    }
    if (typeof value === "object" && value !== null) {
      for (const [key, entry] of Object.entries(value)) {
        assert.doesNotMatch(key, forbiddenKey, `${path}.${key} is a phone, session or registration field`)
        visit(entry, `${path}.${key}`)
      }
    }
  }
  visit(data, "fixture")
})
