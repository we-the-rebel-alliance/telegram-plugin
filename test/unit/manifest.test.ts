import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { accountName, accountsOf } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { checkManifest, manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { methodEntries } from "@we-the-rebel-alliance/plugin-contract/register"
import { DELETE_INPUT, DELETE_OUTPUT } from "../../src/handlers/delete.ts"
import { EDIT_INPUT, EDIT_OUTPUT } from "../../src/handlers/edit.ts"
import { handlersFor } from "../../src/handlers/index.ts"
import { REPLY_INPUT, REPLY_OUTPUT } from "../../src/handlers/reply.ts"
import { SEND_INPUT, SEND_OUTPUT } from "../../src/handlers/send.ts"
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

test("the manifest declares the eleven read methods and the send, reply, edit and delete plans and commits with their operations", () => {
  assert.deepEqual(Object.keys(manifest.methods).sort(), [
    "accounts_list",
    "chat_read",
    "chats_list",
    "commit_delete",
    "commit_edit",
    "commit_reply",
    "commit_send",
    "direct_list",
    "events_list",
    "folders_list",
    "mentions_list",
    "plan_delete",
    "plan_edit",
    "plan_reply",
    "plan_send",
    "probe",
    "search",
    "status",
    "thread_read",
  ])
  const expected = {
    status: { accounts: "none", operations: ["account.read"] },
    accounts_list: { accounts: "none", operations: ["account.read"] },
    probe: { accounts: "optional", operations: ["account.read"] },
    chats_list: { accounts: "optional", operations: ["chats.list"] },
    folders_list: { accounts: "optional", operations: ["folders.list"] },
    chat_read: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    search: { accounts: "optional", operations: ["account.read", "chats.list", "messages.search"] },
    thread_read: { accounts: "optional", operations: ["account.read", "chats.list", "folders.list", "messages.read"] },
    events_list: { accounts: "optional", operations: ["account.read", "chats.list", "folders.list", "messages.read"] },
    direct_list: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    mentions_list: { accounts: "optional", operations: ["account.read", "messages.mentions"] },
    plan_send: { accounts: "optional", operations: ["account.read", "chats.list"] },
    plan_reply: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_edit: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
    plan_delete: { accounts: "optional", operations: ["account.read", "chats.list", "messages.read"] },
  } as const
  for (const [name, entry] of Object.entries(expected)) {
    assert.equal(manifest.methods[name]?.class, "read", name)
    assert.equal(manifest.methods[name]?.accounts, entry.accounts, name)
    assert.deepEqual(manifest.methods[name]?.operations, entry.operations, name)
  }
  assert.equal(manifest.methods.plan_send?.plans, true)
  assert.equal(manifest.methods.plan_reply?.plans, true)
  assert.equal(manifest.methods.plan_edit?.plans, true)
  assert.equal(manifest.methods.plan_delete?.plans, true)
  for (const [method, plan] of [["commit_send", "plan_send"], ["commit_reply", "plan_reply"]] as const) {
    assert.equal(manifest.methods[method]?.class, "send", method)
    assert.equal(manifest.methods[method]?.accounts, "optional", method)
    assert.equal(manifest.methods[method]?.commits, plan, method)
    assert.equal(manifest.methods[method]?.effect, "ask", method)
    assert.deepEqual(manifest.methods[method]?.operations, ["account.read", "messages.send"], method)
  }
  assert.equal(manifest.methods.commit_edit?.class, "send")
  assert.equal(manifest.methods.commit_edit?.accounts, "optional")
  assert.equal(manifest.methods.commit_edit?.commits, "plan_edit")
  assert.equal(manifest.methods.commit_edit?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_edit?.operations, ["account.read", "messages.read", "messages.edit"])
  assert.equal(manifest.methods.commit_delete?.class, "delete")
  assert.equal(manifest.methods.commit_delete?.accounts, "optional")
  assert.equal(manifest.methods.commit_delete?.commits, "plan_delete")
  assert.equal(manifest.methods.commit_delete?.effect, "ask")
  assert.deepEqual(manifest.methods.commit_delete?.operations, ["account.read", "messages.read", "messages.delete"])
  assert.equal(manifest.methods.direct_list?.effect, "deny")
  assert.equal(manifest.methods.mentions_list?.effect, "deny")
  for (const name of [
    "status",
    "accounts_list",
    "probe",
    "chats_list",
    "folders_list",
    "chat_read",
    "search",
    "thread_read",
    "events_list",
    "plan_send",
    "plan_reply",
    "plan_edit",
    "plan_delete",
  ] as const) {
    assert.equal(manifest.methods[name]?.effect, undefined, name)
  }
  assert.deepEqual(
    manifest.sources.map((source) => source.id),
    ["telegram.chats", "telegram.direct", "telegram.mentions"],
  )
  assert.deepEqual(
    manifest.actions.map((entry) => entry.id),
    ["telegram.send", "telegram.reply", "telegram.edit", "telegram.delete"],
  )
  const send = manifest.actions[0]
  const reply = manifest.actions[1]
  const edit = manifest.actions[2]
  const del = manifest.actions[3]
  assert.ok(send !== undefined && reply !== undefined && edit !== undefined && del !== undefined)
  assert.deepEqual(send.input, SEND_INPUT, "the send action's input is the preview's own schema")
  assert.deepEqual(send.output, SEND_OUTPUT, "the send action's output is the commit's own schema")
  assert.equal(send.title, "Send a message")
  assert.equal(send.reversible, false)
  assert.equal(send.effect, "notify")
  assert.equal(send.preview, "plan_send")
  assert.equal(send.commit, "commit_send")
  assert.deepEqual(reply.input, REPLY_INPUT, "the reply action's input is the preview's own schema")
  assert.deepEqual(reply.output, REPLY_OUTPUT, "the reply action's output is the commit's own schema")
  assert.equal(reply.title, "Reply to a message")
  assert.equal(reply.reversible, false)
  assert.equal(reply.effect, "notify")
  assert.equal(reply.preview, "plan_reply")
  assert.equal(reply.commit, "commit_reply")
  assert.deepEqual(edit.input, EDIT_INPUT, "the edit action's input is the preview's own schema")
  assert.deepEqual(edit.output, EDIT_OUTPUT, "the edit action's output is the commit's own schema")
  assert.equal(edit.title, "Edit a message")
  assert.equal(edit.reversible, false)
  assert.equal(edit.effect, "notify")
  assert.equal(edit.preview, "plan_edit")
  assert.equal(edit.commit, "commit_edit")
  assert.deepEqual(del.input, DELETE_INPUT, "the delete action's input is the preview's own schema")
  assert.deepEqual(del.output, DELETE_OUTPUT, "the delete action's output is the commit's own schema")
  assert.equal(del.title, "Delete a message")
  assert.equal(del.reversible, false)
  assert.equal(del.effect, "irreversible")
  assert.equal(del.preview, "plan_delete")
  assert.equal(del.commit, "commit_delete")
  assert.deepEqual(manifest.events, { changed: {} })
})

test("the manifest and the handler table declare the same methods", () => {
  const runtime = runtimeFor()
  const entries = methodEntries(manifest, handlersFor(runtime))
  assert.deepEqual(
    entries.map((entry) => entry.name).sort(),
    Object.keys(manifest.methods).sort(),
  )
})
