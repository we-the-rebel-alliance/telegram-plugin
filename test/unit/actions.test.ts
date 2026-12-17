/**
 * Every write the plugin owns is a declared action, and every action's input has a title and a description on every
 * property.
 *
 * A host previews an action and commits it under a host-signed grant (contract §8). The plugin's own writes therefore
 * pair a read-only plan with a commit, named `plan_<action>` and `commit_<action>`, and every commit asks at every
 * access level.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { manifest } from "../../src/manifest.ts"

/** The properties under a JSON Schema, including an array's item properties and nested object properties. */
function untitled(schema: unknown, path = "input"): string[] {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return []
  const record = schema as Record<string, unknown>
  const found: string[] = []
  if (typeof record["properties"] === "object" && record["properties"] !== null && !Array.isArray(record["properties"])) {
    for (const [key, value] of Object.entries(record["properties"] as Record<string, unknown>)) {
      const property = typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
      if (typeof property["title"] !== "string" || property["title"].trim() === "") found.push(`${path}.${key}`)
      if (typeof property["description"] !== "string" || property["description"].trim() === "") found.push(`${path}.${key} description`)
      found.push(...untitled(value, `${path}.${key}`))
    }
  }
  if (record["items"] !== undefined) found.push(...untitled(record["items"], `${path}[]`))
  return found
}

test("every write the plugin owns is the commit of a declared action", () => {
  const commits = new Set(manifest.actions.map((action) => action.commit))
  const missing = Object.entries(manifest.methods)
    .filter(
      ([method, item]) =>
        !method.startsWith("mcp:") && method !== "file_read" && item.class !== "read" && !commits.has(method),
    )
    .map(([method]) => method)
  assert.deepEqual(missing, [], `own writes without an action: ${missing.join(", ")}`)
})

test("every action pairs a read-only plan with a write named plan_<x> and commit_<x>, and every input property has a title", () => {
  assert.deepEqual(
    manifest.actions.map((action) => action.id),
    ["telegram.send", "telegram.reply", "telegram.edit", "telegram.delete", "telegram.mark-read", "telegram.draft", "telegram.note", "telegram.react", "telegram.schedule", "telegram.schedule-cancel", "telegram.poll", "telegram.invite"],
  )
  for (const action of manifest.actions) {
    const preview = manifest.methods[action.preview]
    const commit = manifest.methods[action.commit]
    assert.equal(preview?.class, "read", `${action.id}'s preview writes nothing`)
    assert.equal(preview?.plans, true, `${action.id}'s preview plans`)
    assert.notEqual(commit?.class, "read", `${action.id}'s commit writes`)
    assert.equal(commit?.commits, action.preview, `${action.id}'s commit names its plan`)
    assert.equal(commit?.effect, "ask", `${action.id}'s commit asks at every access level`)
    assert.match(action.preview, /^plan_/, `${action.id}'s preview is plan_<x>`)
    assert.match(action.commit, /^commit_/, `${action.id}'s commit is commit_<x>`)
    assert.equal(action.preview.slice("plan_".length), action.commit.slice("commit_".length), `${action.id}'s pair names one action`)
    assert.equal(
      action.preview.slice("plan_".length),
      action.id.split(".").at(-1)?.replaceAll("-", "_"),
      `${action.id}'s method suffix names the action`,
    )
    assert.deepEqual(untitled(action.input), [], `${action.id}'s input has a title and description on every property`)
  }
})

test("only the reply action input names the account", () => {
  for (const action of manifest.actions) {
    const properties = action.input["properties"] as Record<string, unknown> | undefined
    const hasAccount = properties !== undefined && Object.hasOwn(properties, "account")
    assert.equal(hasAccount, action.id === "telegram.reply", `${action.id}'s input`)
  }
})
