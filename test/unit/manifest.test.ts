import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { accountName, accountsOf } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { checkManifest, manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { methodEntries } from "@we-the-rebel-alliance/plugin-contract/register"
import { handlersFor } from "../../src/handlers/index.ts"
import { manifest, packageName, version } from "../../src/manifest.ts"
import { runtimeFor } from "../support/handlers.ts"

test("the package is named for its repository, and the manifest keeps the plugin id", () => {
  assert.equal(manifest.plugin.name, "telegram")
  assert.equal(packageName, "@we-the-rebel-alliance/telegram-plugin")
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
  assert.equal(version, pkg.version)
  assert.equal(checkManifest(manifest).ok, true)
  assert.match(manifestHash(manifest), /^sha256:[0-9a-f]{64}$/)
  assert.equal(manifest.plugin.vendor.domain, "telegram.org")
})

test("accounts are held through one OpenCode integration per alias", () => {
  assert.equal(manifest.accounts?.via, "integration")
  assert.equal(manifest.accounts?.owner, "telegram")
  const plan = accountsOf(manifest, { accounts: { work: {}, personal: {} } })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.deepEqual(
    plan.value.accounts.map((account) => account.alias),
    ["work", "personal"],
  )
  assert.equal(accountName(manifest.plugin.name, "default"), "telegram")
  assert.equal(accountName(manifest.plugin.name, "work"), "telegram-work")
  assert.equal(accountName(manifest.plugin.name, "personal"), "telegram-personal")

  const options = manifest.options as {
    readonly properties?: Record<
      string,
      {
        readonly additionalProperties?: {
          readonly properties?: Record<string, Record<string, unknown>>
          readonly additionalProperties?: unknown
        }
      }
    >
  }
  const profile = options.properties?.accounts?.additionalProperties
  assert.ok(profile !== undefined)
  assert.equal(profile.additionalProperties, false)
  assert.deepEqual(Object.keys(profile.properties ?? {}).sort(), ["access", "attribution"])
  assert.deepEqual(profile.properties?.["access"]?.["enum"], ["read", "write"])
  assert.equal(profile.properties?.["access"]?.["default"], "write")
  assert.equal(profile.properties?.["attribution"]?.["type"], "boolean")
  assert.equal(profile.properties?.["attribution"]?.["default"], true)
})

test("the manifest declares exactly status, accounts_list and probe, each reading an account", () => {
  assert.deepEqual(Object.keys(manifest.methods).sort(), ["accounts_list", "probe", "status"])
  assert.equal(manifest.methods["status"]?.class, "read")
  assert.equal(manifest.methods["status"]?.accounts, "none")
  assert.equal(manifest.methods["accounts_list"]?.class, "read")
  assert.equal(manifest.methods["accounts_list"]?.accounts, "none")
  assert.equal(manifest.methods["probe"]?.class, "read")
  assert.equal(manifest.methods["probe"]?.accounts, "optional")
  for (const name of ["status", "accounts_list", "probe"]) {
    assert.deepEqual(manifest.methods[name]?.operations, ["account.read"], name)
  }
  assert.deepEqual(manifest.sources, [])
  assert.deepEqual(manifest.actions, [])
  assert.deepEqual(manifest.events, {})
})

test("the manifest and the handler table declare the same methods", () => {
  const runtime = runtimeFor()
  const entries = methodEntries(manifest, handlersFor(runtime))
  assert.deepEqual(
    entries.map((entry) => entry.name).sort(),
    Object.keys(manifest.methods).sort(),
  )
})
