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
})

test("two aliases resolve to the names OpenCode signs in to", () => {
  const plan = accountsOf(manifest, { accounts: { work: {}, personal: {} } })
  assert.equal(plan.ok, true)
  if (!plan.ok) return
  assert.deepEqual(plan.value.accounts.map((account) => account.alias), ["work", "personal"])
  assert.equal(accountName(manifest.plugin.name, "work"), "telegram-work")
  assert.equal(accountName(manifest.plugin.name, "personal"), "telegram-personal")
})

test("the manifest and the handler table declare the same methods", () => {
  const runtime = runtimeFor()
  const entries = methodEntries(manifest, handlersFor(runtime))
  assert.deepEqual(entries.map((entry) => entry.name).sort(), Object.keys(manifest.methods).sort())
  const events = entries.find((entry) => entry.name === "events_list")
  assert.ok(events !== undefined)
  assert.equal(events.item.class, "read")
  assert.deepEqual(events.item.operations, ["telegram.messages.list", "telegram.users.get"])
})

test("every action is a declared preview and commit, and every input property carries a title", () => {
  assert.ok(manifest.actions.length > 0, "the plugin declares no action")
  for (const action of manifest.actions) {
    const preview = manifest.methods[action.preview]
    const commit = manifest.methods[action.commit]
    assert.equal(preview?.class, "read", `${action.preview} is not a read`)
    assert.equal(preview?.plans, true, `${action.preview} does not declare plans: true`)
    assert.equal(commit?.commits, action.preview, `${action.commit} does not commit ${action.preview}`)
    const properties = (action.input as { readonly properties?: Record<string, { readonly title?: unknown }> }).properties ?? {}
    assert.ok(Object.keys(properties).length > 0, `${action.id} declares no input property`)
    for (const [name, schema] of Object.entries(properties)) {
      assert.equal(typeof schema.title, "string", `${action.id}'s input property ${name} carries no title`)
      assert.ok(String(schema.title).length > 0)
    }
  }
})
