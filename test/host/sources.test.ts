import assert from "node:assert/strict"
import { test } from "node:test"
import { fakeTelegram } from "../support/fake.ts"
import { FIXTURE_NOW, runtimeFor } from "../support/handlers.ts"
import { registered } from "../support/register.ts"

const SINCE = "2026-11-18T00:00:00Z"
const WORK_SUPERGROUP = "-1000000700000001"
const WORK_FOLDER = "1"

type Page = Record<string, unknown> & {
  readonly source: string
  readonly events: readonly Record<string, unknown>[]
}

function answerOf(value: unknown): Page {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Page
}

test("the tool door refuses a denied source without a port call and a later agent allow rule runs it alone", async () => {
  for (const [method, source, expected] of [
    ["direct_list", "direct", ["2100101:2"]],
    ["mentions_list", "mentions", [`${WORK_SUPERGROUP}:2`]],
  ] as const) {
    const fake = fakeTelegram()
    const plugin = await registered(runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW }), { access: "all" })
    try {
      const before = fake.calls.length
      await assert.rejects(
        () => plugin.call(method, { account: "work", since: SINCE }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /^PERMISSION_DENIED:/, method)
          return true
        },
      )
      assert.equal(fake.calls.length, before, method)

      plugin.addAgentRule({ action: `telegram.${method}`, resource: "*", effect: "allow" })
      const page = answerOf(await plugin.call(method, { account: "work", since: SINCE }))
      assert.equal(page.source, source, method)
      assert.deepEqual(
        page.events.map((event) => String(event["external_id"])),
        [...expected],
        method,
      )
      if (method === "direct_list") {
        for (const event of page.events) {
          assert.equal(String(event["external_id"]).split(":")[0]?.startsWith("-"), false, method)
        }
      }

      const beforeRpc = fake.calls.length
      await assert.rejects(
        () => plugin.rpc(method, { account: "work", since: SINCE }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          const held = error as Error & { readonly data?: { readonly code?: string } }
          assert.equal(held.data?.code, "PERMISSION_DENIED", method)
          assert.match(held.message, /is off under the plugin's access setting/, method)
          return true
        },
      )
      assert.equal(fake.calls.length, beforeRpc, method)
    } finally {
      await plugin.dispose()
    }
  }
})

test("events_list runs with the generated rules and needs its scope", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW }), { access: "all" })
  try {
    await assert.rejects(
      () => plugin.call("events_list", { account: "work", since: SINCE }),
      (error: unknown) => {
        assert.ok(error instanceof Error)
        assert.match(error.message, /^INPUT_INVALID:/)
        assert.match(error.message, /events_list needs the chats or folders to read/)
        return true
      },
    )
    const chatPage = answerOf(
      await plugin.call("events_list", { account: "work", scope: { chats: [WORK_SUPERGROUP] }, since: SINCE }),
    )
    assert.equal(chatPage.source, "chats")
    assert.ok(chatPage.events.length > 0)
    const folderPage = answerOf(
      await plugin.call("events_list", { account: "work", scope: { folders: [WORK_FOLDER] }, since: SINCE }),
    )
    assert.equal(folderPage.source, "chats")
    assert.ok(folderPage.events.length > 0)
  } finally {
    await plugin.dispose()
  }
})
