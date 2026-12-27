import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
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

test("the tool and RPC doors ask freshly for direct_list and mentions_list at every access level", async () => {
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    for (const method of ["direct_list", "mentions_list"] as const) {
      const fake = fakeTelegram()
      const plugin = await registered(runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW }), { access: level })
      try {
        for (const door of ["tool", "rpc"] as const) {
          for (let round = 0; round < 2; round += 1) {
            const beforeCalls = fake.calls.length
            const beforeAsked = plugin.questions.length
            if (door === "tool") await plugin.call(method, { account: "work", since: SINCE })
            else await plugin.rpc(method, { account: "work", since: SINCE })
            assert.ok(fake.calls.length > beforeCalls, `${level} ${method} ${door} ran after asking`)
            const question = plugin.questions.slice(beforeAsked).find((ask) => ask.action === `telegram.${method}`)
            assert.ok(question !== undefined, `${level} ${method} ${door} asked the person`)
            const metadata = question.metadata as { readonly required?: unknown; readonly input?: unknown } | undefined
            assert.equal(metadata?.required, true, `${level} ${method} ${door} asks with metadata.required`)
            assert.equal(typeof metadata?.input, "object", `${level} ${method} ${door} carries its input summary`)
            assert.equal(question.save, undefined, `${level} ${method} ${door} offers no saved answer`)
          }
        }
        plugin.setAnswer("deny")
        plugin.addAgentRule({ action: `telegram.${method}`, resource: "*", effect: "allow" })
        const beforeDecline = fake.calls.length
        await assert.rejects(
          () => plugin.call(method, { account: "work", since: SINCE }),
          (error: unknown) => {
            assert.ok(error instanceof Error)
            assert.match(error.message, /^PERMISSION_DENIED:/, `${level} ${method} declined tool`)
            return true
          },
        )
        await assert.rejects(
          () => plugin.rpc(method, { account: "work", since: SINCE }),
          (error: unknown) => {
            const held = error as Error & { readonly data?: { readonly code?: string } }
            assert.equal(held.data?.code, "PERMISSION_DENIED", `${level} ${method} declined rpc`)
            return true
          },
        )
        assert.equal(fake.calls.length, beforeDecline, `${level} ${method} declined ask makes no provider call`)
      } finally {
        await plugin.dispose()
      }
    }
  }
})

test("file_read asks freshly at every access level and downloads only after the ask is approved", async () => {
  for (const level of ["all", "ask-changes", "read-only"] as const) {
    const folder = await mkdtemp(join(tmpdir(), "tg-files-"))
    const fake = fakeTelegram({ data: { work: WORK_WITH_FILE } })
    const plugin = await registered(runtimeFor(undefined, { provider: fake, workingFolder: folder }), { access: level })
    try {
      if (level === "read-only") {
        await assert.rejects(
          () => plugin.call("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
          (error: unknown) => {
            assert.ok(error instanceof Error)
            assert.match(error.message, /^PERMISSION_DENIED:/, `${level} file_read`)
            return true
          },
        )
        await assert.rejects(
          () => plugin.rpc("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
          (error: unknown) => {
            const held = error as Error & { readonly data?: { readonly code?: string } }
            assert.equal(held.data?.code, "PERMISSION_DENIED", `${level} file_read rpc`)
            return true
          },
        )
        assert.equal(downloads(fake).length, 0, `${level} file_read downloads nothing`)
      } else {
        const toolAnswer = (await plugin.call("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 })) as Record<string, unknown>
        const toolQuestion = plugin.questions.find((ask) => ask.action === "telegram.file_read")
        assert.ok(toolQuestion !== undefined, `${level} file_read tool asked`)
        const toolMetadata = toolQuestion.metadata as { readonly required?: unknown; readonly input?: unknown } | undefined
        assert.equal(toolMetadata?.required, true)
        assert.equal(typeof toolMetadata?.input, "object")
        assert.equal(toolQuestion.save, undefined)
        assert.equal(downloads(fake).length, 1, `${level} file_read downloaded once after approval`)

        assert.equal(typeof toolAnswer["path"], "string")
        await rm(join(folder, String(toolAnswer["path"])))
        const beforeRpcAsked = plugin.questions.length
        await plugin.rpc("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 })
        const rpcQuestion = plugin.questions.slice(beforeRpcAsked).find((ask) => ask.action === "telegram.file_read")
        assert.ok(rpcQuestion !== undefined, `${level} file_read rpc asked again`)
        const rpcMetadata = rpcQuestion.metadata as { readonly required?: unknown; readonly input?: unknown } | undefined
        assert.equal(rpcMetadata?.required, true)
        assert.equal(typeof rpcMetadata?.input, "object")
        assert.equal(rpcQuestion.save, undefined)
        assert.equal(downloads(fake).length, 2, `${level} file_read downloaded once more after its fresh ask`)

        plugin.setAnswer("deny")
        plugin.addAgentRule({ action: "telegram.file_read", resource: "*", effect: "allow" })
        const beforeDecline = fake.calls.length
        await assert.rejects(
          () => plugin.call("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
          (error: unknown) => {
            assert.ok(error instanceof Error)
            assert.match(error.message, /^PERMISSION_DENIED:/, `${level} declined file_read`)
            return true
          },
        )
        await assert.rejects(
          () => plugin.rpc("file_read", { account: "work", chat: WORK_FILE_CHAT, message: 2 }),
          (error: unknown) => {
            const held = error as Error & { readonly data?: { readonly code?: string } }
            assert.equal(held.data?.code, "PERMISSION_DENIED", `${level} declined file_read rpc`)
            return true
          },
        )
        assert.equal(fake.calls.length, beforeDecline, `${level} declined file_read makes no provider call`)
        assert.equal(downloads(fake).length, 2, `${level} declined file_read downloads nothing`)
      }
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
