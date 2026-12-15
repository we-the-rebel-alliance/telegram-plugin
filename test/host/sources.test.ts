import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { downloads, fakeTelegram, WORK, type FakeAccountData } from "../support/fake.ts"
import { FIXTURE_NOW, runtimeFor } from "../support/handlers.ts"
import { registered } from "../support/register.ts"
import { manualTiming } from "../support/timing.ts"

const SINCE = "2026-11-18T00:00:00Z"
const WORK_SUPERGROUP = "-1000000700000001"
const WORK_FOLDER = "1"
const WORK_FILE_CHAT = "2100101"
const WORK_FILE_BYTES = new TextEncoder().encode("invented work notes\n")
const WORK_WITH_FILE: FakeAccountData = {
  ...WORK,
  messages: {
    ...WORK.messages,
    [WORK_FILE_CHAT]: (WORK.messages[WORK_FILE_CHAT] ?? []).map((entry) =>
      entry.id === 2
        ? {
            ...entry,
            files: [{ kind: "document" as const, name: "work-notes.txt", mime: "text/plain", size: WORK_FILE_BYTES.length }],
          }
        : entry,
    ),
  },
  fileBytes: { [WORK_FILE_CHAT]: { 2: [WORK_FILE_BYTES] } },
}

type Page = Record<string, unknown> & {
  readonly source: string
  readonly events: readonly Record<string, unknown>[]
}

type Status = Record<string, unknown> & {
  readonly state: string
  readonly unguardedAgents: readonly string[]
}

function answerOf(value: unknown): Page {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Page
}

function statusOf(value: unknown): Status {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Status
}

function isDeniedRpc(error: unknown, method: string): boolean {
  assert.ok(error instanceof Error)
  const held = error as Error & { readonly data?: { readonly code?: string } }
  assert.equal(held.data?.code, "PERMISSION_DENIED", method)
  assert.match(held.message, /is off under the plugin's access setting/, method)
  return true
}

test("the tool door and RPC refuse a denied source at every access level, before and after a later allow rule", async () => {
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    for (const [method, source, expected] of [
      ["direct_list", "direct", ["2100101:2"]],
      ["mentions_list", "mentions", [`${WORK_SUPERGROUP}:2`]],
    ] as const) {
      const fake = fakeTelegram()
      const plugin = await registered(runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW }), { access: level })
      try {
        const before = fake.calls.length
        await assert.rejects(
          () => plugin.call(method, { account: "work", since: SINCE }),
          (error: unknown) => {
            assert.ok(error instanceof Error)
            assert.match(error.message, /^PERMISSION_DENIED:/, `${level} ${method}`)
            return true
          },
        )
        assert.equal(fake.calls.length, before, `${level} ${method} tool before the rule`)

        const beforeRuleRpc = fake.calls.length
        await assert.rejects(
          () => plugin.rpc(method, { account: "work", since: SINCE }),
          (error: unknown) => isDeniedRpc(error, `${level} ${method} rpc before the rule`),
        )
        assert.equal(fake.calls.length, beforeRuleRpc, `${level} ${method} rpc before the rule`)

        plugin.addAgentRule({ action: `telegram.${method}`, resource: "*", effect: "allow" })
        const page = answerOf(await plugin.call(method, { account: "work", since: SINCE }))
        assert.equal(page.source, source, `${level} ${method}`)
        assert.deepEqual(
          page.events.map((event) => String(event["external_id"])),
          [...expected],
          `${level} ${method}`,
        )
        if (method === "direct_list") {
          for (const event of page.events) {
            assert.equal(String(event["external_id"]).split(":")[0]?.startsWith("-"), false, `${level} ${method}`)
          }
        }

        const beforeRpc = fake.calls.length
        await assert.rejects(
          () => plugin.rpc(method, { account: "work", since: SINCE }),
          (error: unknown) => isDeniedRpc(error, `${level} ${method} rpc after the rule`),
        )
        assert.equal(fake.calls.length, beforeRpc, `${level} ${method} rpc after the rule`)
      } finally {
        await plugin.dispose()
      }
    }
  }
})

test("file_read is denied without an allowing rule and fetches one file after a later allow rule", async () => {
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    const folder = await mkdtemp(join(tmpdir(), "tg-files-"))
    const fake = fakeTelegram({ data: { work: WORK_WITH_FILE } })
    const plugin = await registered(runtimeFor(undefined, { provider: fake, workingFolder: folder }), { access: level })
    try {
      await assert.rejects(
        () => plugin.call("file_read", { account: "nobodyhere", chat: WORK_FILE_CHAT, message: 2 }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /^ACCOUNT_UNKNOWN:/, `${level} unknown alias`)
          return true
        },
      )
      await assert.rejects(
        () => plugin.call("file_read", { chat: WORK_FILE_CHAT, message: 2 }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /^ACCOUNT_REQUIRED:/, `${level} missing account`)
          return true
        },
      )
      await assert.rejects(
        () => plugin.call("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /^PERMISSION_DENIED:/, `${level} denied`)
          return true
        },
      )
      const beforeRuleRpc = fake.calls.length
      await assert.rejects(
        () => plugin.rpc("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
        (error: unknown) => isDeniedRpc(error, `${level} rpc before the rule`),
      )
      assert.equal(fake.calls.length, beforeRuleRpc, `${level} rpc before the rule calls`)
      assert.equal(downloads(fake).length, 0, `${level} denied download`)

      plugin.addAgentRule({ action: "telegram.file_read", resource: "*", effect: "allow" })
      const answer = (await plugin.call("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 })) as Record<
        string,
        unknown
      >
      assert.equal(answer["path"], `telegram-files/work-${WORK_FILE_CHAT}-2-0-work-notes.txt`, `${level} path`)
      assert.equal(downloads(fake).length, 1, `${level} one download`)
      assert.deepEqual(
        new Uint8Array(await readFile(join(folder, String(answer["path"])))),
        WORK_FILE_BYTES,
        `${level} bytes`,
      )
      const beforeRpc = fake.calls.length
      await assert.rejects(
        () => plugin.rpc("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
        (error: unknown) => isDeniedRpc(error, `${level} rpc after the rule`),
      )
      assert.equal(fake.calls.length, beforeRpc, `${level} rpc after the rule calls`)
      assert.equal(downloads(fake).length, 1, `${level} one download after rpc`)
    } finally {
      await plugin.dispose()
      await rm(folder, { recursive: true, force: true })
    }
  }
})

test("a later allow rule makes status name the build agent while state stays ready", async () => {
  const plugin = await registered(runtimeFor(undefined, { provider: fakeTelegram(), now: () => FIXTURE_NOW }), {
    access: "all",
  })
  try {
    const before = statusOf(await plugin.call("status", {}))
    assert.deepEqual(before.unguardedAgents, [])
    assert.equal(before.state, "ready")
    plugin.addAgentRule({ action: "telegram.direct_list", resource: "*", effect: "allow" })
    const after = statusOf(await plugin.call("status", {}))
    assert.deepEqual(after.unguardedAgents, ["build"])
    assert.equal(after.state, "ready")
  } finally {
    await plugin.dispose()
  }
})

test("a fake arrival emits changed through the registered RPC events after the timer", async () => {
  const fake = fakeTelegram()
  const timing = manualTiming()
  const plugin = await registered(runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW }), {
    access: "all",
    timing: timing.timing,
  })
  try {
    await plugin.call("chats_list", { account: "work" })
    fake.arrive("work", {
      chatId: WORK_SUPERGROUP,
      text: "A new message",
      from: { id: "2000101", name: "Kai Example" },
    })
    timing.tick(1999)
    assert.deepEqual(plugin.emitted, [])
    timing.tick(1)
    assert.deepEqual(plugin.emitted, [
      {
        id: "telegram",
        event: "changed",
        data: { capability: "telegram.chats", account: "work", reason: "message" },
      },
    ])
  } finally {
    await plugin.dispose()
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
