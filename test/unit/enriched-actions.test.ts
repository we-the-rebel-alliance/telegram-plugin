/**
 * Unit tests for the six enriched preview-then-commit actions (`telegram.forward`, `telegram.pin`, `telegram.unpin`,
 * `telegram.archive`, `telegram.poll-close`, `telegram.file-export`), including guard service-chat fencing, read-only
 * account refusal, account-mismatch fencing and real adapter method calls over stub clients.
 */
import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { createAdapter } from "../../src/provider/adapter.ts"
import type { LibraryClient } from "../../src/provider/client.ts"
import type { Connections } from "../../src/provider/connections.ts"
import { SERVICE_CHAT_ID, withLoginCodeGuard } from "../../src/provider/guard.ts"
import {
  archiveCalls,
  downloads,
  fakeTelegram,
  forwards,
  pinCalls,
  pinnedIdsOf,
  pollCloseCalls,
  unpinCalls,
  WORK,
  WORK_USER,
  type FakeAccountData,
} from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

const WORK_GROUP = "-1000000700000001"
const WORK_PRIVATE = "2100101"
const WORK_SAVED = WORK_USER.id
const READ_ONLY_OPTIONS = { accounts: { work: { access: "read" }, personal: {} } } as const

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

test("telegram.forward previews without writing, commits once, nudges changed, and refuses Read-only or service chat", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })

  const plan = (await run(runtime, "plan_forward", { from_chat: WORK_GROUP, message: 2, to: WORK_PRIVATE }, "work")) as Record<string, unknown>
  assert.equal(plan["method"], "commit_forward")
  assert.equal(plan["trust"], "untrusted")
  assert.equal(forwards(fake).length, 0)

  const { bus, emitted } = recordingBus()
  const committed = (await run(
    runtime,
    "commit_forward",
    { planId: "plan_fwd_1" },
    "work",
    { ok: true, agents: [] },
    { plan, bus },
  )) as Record<string, unknown>
  assert.equal(forwards(fake).length, 1)
  assert.equal(committed["from_chat_id"], WORK_GROUP)
  assert.equal(committed["to_chat_id"], WORK_PRIVATE)
  assert.equal(typeof committed["forwarded_message_id"], "number")
  assert.equal(typeof committed["sent_at"], "string")
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "forward" } },
    { event: "changed", data: { capability: "telegram.direct", account: "work", reason: "forward" } },
  ])

  const savedPlan = (await run(runtime, "plan_forward", { from_chat: WORK_GROUP, message: 2, to: WORK_SAVED }, "work")) as Record<string, unknown>
  assert.equal((savedPlan["output"] as Record<string, unknown>)["to_chat_id"], WORK_SAVED)

  const titleRefused = await refusalOf(() => run(runtime, "plan_forward", { from_chat: "Bo Team", message: 2, to: WORK_PRIVATE }, "work"))
  assert.equal(titleRefused.code, "INPUT_INVALID")

  const roRuntime = runtimeFor(READ_ONLY_OPTIONS, { provider: fake })
  const roRefused = await refusalOf(() => run(roRuntime, "plan_forward", { from_chat: WORK_GROUP, message: 2, to: WORK_PRIVATE }, "work"))
  assert.equal(roRefused.code, "SCOPE_MISSING")

  const guarded = withLoginCodeGuard(fake)
  assert.equal((await refusalOf(() => guarded.forward("work", { fromChat: SERVICE_CHAT_ID, toChat: WORK_PRIVATE, id: 1 }))).code, "INPUT_INVALID")
  assert.equal((await refusalOf(() => guarded.forward("work", { fromChat: WORK_GROUP, toChat: SERVICE_CHAT_ID, id: 2 }))).code, "INPUT_INVALID")
  fake.arrive("work", {
    chatId: WORK_GROUP,
    id: 55,
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
    text: "Login code: HIDDEN",
  })
  assert.equal((await refusalOf(() => guarded.forward("work", { fromChat: WORK_GROUP, toChat: WORK_PRIVATE, id: 55 }))).code, "INPUT_INVALID")
})

test("telegram.pin and telegram.unpin preview, commit once, update pinned state and guard the service chat", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })

  const pinPlan = (await run(runtime, "plan_pin", { chat: WORK_GROUP, message: 2, notify: true }, "work")) as Record<string, unknown>
  assert.equal(pinCalls(fake).length, 0)
  assert.equal((pinPlan["output"] as Record<string, unknown>)["notify"], true)

  const { bus, emitted } = recordingBus()
  const pinned = (await run(runtime, "commit_pin", { planId: "plan_pin_1" }, "work", { ok: true, agents: [] }, { plan: pinPlan, bus })) as Record<string, unknown>
  assert.equal(pinned["pinned"], true)
  assert.equal(pinCalls(fake).length, 1)
  assert.deepEqual(pinnedIdsOf(fake, "work", WORK_GROUP), [2])

  const unpinPlan = (await run(runtime, "plan_unpin", { chat: WORK_GROUP, message: 2 }, "work")) as Record<string, unknown>
  assert.equal(unpinCalls(fake).length, 0)
  const unpinned = (await run(runtime, "commit_unpin", { planId: "plan_unpin_1" }, "work", { ok: true, agents: [] }, { plan: unpinPlan, bus })) as Record<string, unknown>
  assert.equal(unpinned["unpinned"], true)
  assert.equal(unpinCalls(fake).length, 1)
  assert.deepEqual(pinnedIdsOf(fake, "work", WORK_GROUP), [])
  assert.deepEqual(emitted, [
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "pin" } },
    { event: "changed", data: { capability: "telegram.chats", account: "work", reason: "unpin" } },
  ])

  const guarded = withLoginCodeGuard(fake)
  assert.equal((await refusalOf(() => guarded.pin("work", { chat: SERVICE_CHAT_ID, id: 1 }))).code, "INPUT_INVALID")
  assert.equal((await refusalOf(() => guarded.unpin("work", { chat: SERVICE_CHAT_ID, id: 1 }))).code, "INPUT_INVALID")
})

test("telegram.archive archives and unarchives a chat, refuses Saved Messages and guards the service chat", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })

  const archivePlan = (await run(runtime, "plan_archive", { chat: WORK_GROUP, archived: true }, "work")) as Record<string, unknown>
  assert.equal(archiveCalls(fake).length, 0)
  const archived = (await run(runtime, "commit_archive", { planId: "plan_arc_1" }, "work", { ok: true, agents: [] }, { plan: archivePlan })) as Record<string, unknown>
  assert.equal(archived["archived"], true)
  assert.equal(archived["done"], true)
  assert.equal((await fake.chat("work", { id: WORK_GROUP }))?.archived, true)

  const unarchivePlan = (await run(runtime, "plan_archive", { chat: WORK_GROUP, archived: false }, "work")) as Record<string, unknown>
  const unarchived = (await run(runtime, "commit_archive", { planId: "plan_arc_2" }, "work", { ok: true, agents: [] }, { plan: unarchivePlan })) as Record<string, unknown>
  assert.equal(unarchived["archived"], false)
  assert.equal(unarchived["done"], true)
  assert.equal((await fake.chat("work", { id: WORK_GROUP }))?.archived, undefined)

  const savedRefused = await refusalOf(() => run(runtime, "plan_archive", { chat: WORK_SAVED, archived: true }, "work"))
  assert.equal(savedRefused.code, "INPUT_INVALID")

  const guarded = withLoginCodeGuard(fake)
  assert.equal((await refusalOf(() => guarded.archive("work", { chat: SERVICE_CHAT_ID, archived: true }))).code, "INPUT_INVALID")
})

test("telegram.poll-close closes only own open polls, refuses already closed or others' polls, and guards the service chat", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })

  const createPlan = (await run(
    runtime,
    "plan_poll",
    { to: WORK_GROUP, question: "Ship v0.0.6?", options: ["Yes", "No"] },
    "work",
  )) as Record<string, unknown>
  const created = (await run(runtime, "commit_poll", { planId: "plan_poll_1" }, "work", { ok: true, agents: [] }, { plan: createPlan })) as Record<string, unknown>
  const pollMessageId = Number(created["message_id"])

  const notOwn = await refusalOf(() => run(runtime, "plan_poll_close", { chat: WORK_GROUP, message: 2 }, "work"))
  assert.equal(notOwn.code, "PERMISSION_DENIED")

  const closePlan = (await run(runtime, "plan_poll_close", { chat: WORK_GROUP, message: pollMessageId }, "work")) as Record<string, unknown>
  assert.equal(pollCloseCalls(fake).length, 0)
  const closed = (await run(runtime, "commit_poll_close", { planId: "plan_close_1" }, "work", { ok: true, agents: [] }, { plan: closePlan })) as Record<string, unknown>
  assert.equal(closed["closed"], true)
  assert.equal(pollCloseCalls(fake).length, 1)

  const alreadyClosed = await refusalOf(() => run(runtime, "plan_poll_close", { chat: WORK_GROUP, message: pollMessageId }, "work"))
  assert.equal(alreadyClosed.code, "INPUT_INVALID")

  const staleCommit = await refusalOf(() =>
    run(runtime, "commit_poll_close", { planId: "plan_close_stale" }, "work", { ok: true, agents: [] }, { plan: closePlan }),
  )
  assert.equal(staleCommit.code, "PLAN_INVALID")

  const guarded = withLoginCodeGuard(fake)
  assert.equal((await refusalOf(() => guarded.closePoll("work", { chat: SERVICE_CHAT_ID, id: 1 }))).code, "INPUT_INVALID")
})

test("telegram.file-export previews metadata without downloading, saves safely on commit and refuses video or overwrites", async () => {
  const bytes = new TextEncoder().encode("exported attachment body\n")
  const data: FakeAccountData = {
    ...WORK,
    messages: {
      ...WORK.messages,
      [WORK_PRIVATE]: [
        ...(WORK.messages[WORK_PRIVATE] ?? []).map((entry) =>
          entry.id === 2
            ? {
                ...entry,
                files: [
                  { kind: "document" as const, name: "report.txt", mime: "text/plain", size: bytes.length },
                  { kind: "video" as const, name: "clip.mp4", mime: "video/mp4", size: 128 },
                ],
              }
            : entry,
        ),
      ],
    },
    fileBytes: { [WORK_PRIVATE]: { 2: [bytes, new Uint8Array(128)] } },
  }
  const folder = await mkdtemp(join(tmpdir(), "tg-file-export-"))
  try {
    const fake = fakeTelegram({ data: { work: data } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: folder })

    const videoRefused = await refusalOf(() => run(runtime, "plan_file_export", { chat: WORK_PRIVATE, message: 2, file: 1 }, "work"))
    assert.equal(videoRefused.code, "INPUT_INVALID")

    const plan = (await run(runtime, "plan_file_export", { chat: WORK_PRIVATE, message: 2 }, "work")) as Record<string, unknown>
    assert.equal(downloads(fake).length, 0, "plan_file_export never downloads")
    assert.equal(plan["method"], "commit_file_export")

    const committed = (await run(
      runtime,
      "commit_file_export",
      { planId: "plan_export_1" },
      "work",
      { ok: true, agents: [] },
      { plan },
    )) as Record<string, unknown>
    assert.equal(downloads(fake).length, 1)
    assert.equal(committed["saved"], true)
    assert.equal(committed["bytes"], bytes.length)
    const relPath = String(committed["path"])
    assert.match(relPath, /^telegram-files\/work-2100101-2-0-report\.txt$/)
    assert.equal(await readFile(join(folder, relPath), "utf8"), "exported attachment body\n")

    const overwriteRefused = await refusalOf(() =>
      run(runtime, "commit_file_export", { planId: "plan_export_2" }, "work", { ok: true, agents: [] }, { plan }),
    )
    assert.equal(overwriteRefused.code, "INPUT_INVALID")
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})

test("real adapter maps forward, pin, unpin, archive and closePoll to @mtcute/core client calls", async () => {
  const seen: string[] = []
  const client = {
    async resolvePeer() {
      return { _: "inputPeerChannel" }
    },
    async forwardMessagesById(params: { readonly fromChatId: number; readonly toChatId: number; readonly messages: number[] }) {
      seen.push(`forward:${params.fromChatId}->${params.toChatId}:${params.messages.join(",")}`)
      return [{ id: 501, date: new Date(1_800_000_000 * 1000) }]
    },
    async pinMessage(params: { readonly chatId: number; readonly message: number; readonly notify?: boolean }) {
      seen.push(`pin:${params.chatId}:${params.message}:${String(params.notify)}`)
      return null
    },
    async unpinMessage(params: { readonly chatId: number; readonly message: number }) {
      seen.push(`unpin:${params.chatId}:${params.message}`)
    },
    async archiveChats(peer: number) {
      seen.push(`archive:${peer}`)
    },
    async unarchiveChats(peer: number) {
      seen.push(`unarchive:${peer}`)
    },
    async closePoll(params: { readonly chatId: number; readonly message: number }) {
      seen.push(`closePoll:${params.chatId}:${params.message}`)
      return {
        question: "Closed?",
        answers: [{ text: "Yes", voters: 3 }],
        voters: 3,
        isClosed: true,
        isMultiple: false,
        isPublic: false,
        isQuiz: false,
      }
    },
  } as unknown as LibraryClient

  const connections: Connections = {
    async use(_alias, _signal, action) {
      return action(client)
    },
    async bind(_alias, _signal, action) {
      return action(connections)
    },
    async watch() {
      return () => undefined
    },
    async closeSession() {},
    async dispose() {},
  }
  const adapter = createAdapter(connections)

  const forwarded = await adapter.forward("work", { fromChat: WORK_GROUP, toChat: WORK_PRIVATE, id: 2 })
  assert.deepEqual(forwarded, { id: 501, date: 1_800_000_000 })
  await adapter.pin("work", { chat: WORK_GROUP, id: 2, notify: true })
  await adapter.unpin("work", { chat: WORK_GROUP, id: 2 })
  await adapter.archive("work", { chat: WORK_GROUP, archived: true })
  await adapter.archive("work", { chat: WORK_GROUP, archived: false })
  const closed = await adapter.closePoll("work", { chat: WORK_GROUP, id: 99 })
  assert.equal(closed.closed, true)
  assert.equal(closed.totalVoters, 3)

  assert.deepEqual(seen, [
    `forward:${WORK_GROUP}->${WORK_PRIVATE}:2`,
    `pin:${WORK_GROUP}:2:true`,
    `unpin:${WORK_GROUP}:2`,
    `archive:${WORK_GROUP}`,
    `unarchive:${WORK_GROUP}`,
    `closePoll:${WORK_GROUP}:99`,
  ])
})
