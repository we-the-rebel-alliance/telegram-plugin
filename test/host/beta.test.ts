/**
 * The v2 beta engineering cases for #38: personal sources with exact consent, a synthetic send with decline then
 * approval, schedule cancellation through its tested undo, account switching, anti-retry and all twelve confirmation
 * paths. Every port is the local fake and no test opens a connection.
 */
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import assert from "node:assert/strict"
import { generateKeyPairSync, randomUUID } from "node:crypto"
import { test } from "node:test"
import { signGrant } from "@we-the-rebel-alliance/plugin-contract/grant"
import { manifestHash } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { ACTION_KEY, grantWiring } from "../../src/grants.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { manifest, packageName } from "../../src/manifest.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import {
  archiveCalls,
  cancels,
  downloads,
  drafts,
  edits,
  fakeTelegram,
  forwards,
  inviteCalls,
  markReads,
  pinCalls,
  pollCalls,
  pollCloseCalls,
  queueOf,
  reactionCalls,
  removals,
  schedules,
  sends,
  unpinCalls,
  WORK,
  WORK_USER,
  type FakeAccountData,
  type FakeTelegram,
} from "../support/fake.ts"
import { FIXTURE_NOW, run, runtimeFor } from "../support/handlers.ts"
import { registered } from "../support/register.ts"

const WORK_GROUP = "-1000000700000001"
const WORK_SAVED = "1000002"
const WORK_PRIVATE = "2100101"
const SINCE = "2026-11-18T00:00:00Z"

function answerOf(value: unknown): Record<string, unknown> {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Record<string, unknown>
}

async function refusalCode(action: () => Promise<unknown>): Promise<string> {
  try {
    await action()
  } catch (error) {
    const held = error as Error & { readonly code?: unknown; readonly data?: { readonly code?: unknown } }
    const message = error instanceof Error ? error.message : String(error)
    const fromMessage = /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1]
    return String(held.data?.code ?? held.code ?? fromMessage ?? "UNAVAILABLE")
  }
  assert.fail("expected a refusal")
}

const FILE_BYTES = new TextEncoder().encode("synthetic beta attachment\n")

function scheduledWork(): FakeAccountData {
  return {
    ...WORK,
    messages: {
      ...WORK.messages,
      [WORK_GROUP]: [
        ...(WORK.messages[WORK_GROUP] ?? []).map((entry) =>
          entry.id === 2
            ? {
                ...entry,
                files: [{ kind: "document" as const, name: "beta-notes.txt", mime: "text/plain", size: FILE_BYTES.length }],
              }
            : entry,
        ),
        {
          chatId: WORK_GROUP,
          id: 99,
          date: 1795000000,
          out: true,
          from: { id: WORK_USER.id, name: WORK_USER.name },
          text: "",
          mentioned: false,
          files: [],
        },
      ],
    },
    fileBytes: { [WORK_GROUP]: { 2: [FILE_BYTES] } },
    polls: {
      [WORK_GROUP]: {
        99: {
          question: "Synthetic open poll?",
          options: [{ text: "Yes", voters: 0 }, { text: "No", voters: 0 }],
          totalVoters: 0,
          closed: false,
          multiple: false,
          anonymous: true,
          quiz: false,
        },
      },
    },
    scheduled: {
      [WORK_GROUP]: [
        {
          chatId: WORK_GROUP,
          id: 1,
          sendAt: Date.parse("2027-01-05T09:00:00Z") / 1000,
          out: true,
          from: { id: WORK_USER.id, name: WORK_USER.name },
          text: "A synthetic scheduled message.",
          files: [],
        },
      ],
    },
  }
}

function futureAt(): string {
  return new Date(Date.now() + 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z")
}

test("personal sources answer from fake chats, direct and mentions with exact consent and no leaks", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake, now: () => FIXTURE_NOW })

  const chats = answerOf(
    await run(runtime, "events_list", { scope: { chats: [WORK_GROUP] }, since: SINCE, limit: 100 }, "work"),
  )
  assert.equal(chats["source"], "chats")
  const chatEvents = chats["events"] as readonly Record<string, unknown>[]
  assert.ok(chatEvents.length > 0)
  for (const event of chatEvents) {
    assert.equal(String(event["external_id"]).split(":")[0], WORK_GROUP, "the exact confirmed chat is the only target")
    assert.equal(event["account"], "work")
  }
  const defaultChats = answerOf(await run(runtime, "events_list", { since: SINCE, limit: 100 }, "work"))
  assert.equal(defaultChats["source"], "chats")
  assert.ok((defaultChats["events"] as readonly unknown[]).length > 0)
  assert.equal(await refusalCode(() => run(runtime, "events_list", { scope: {}, since: SINCE }, "work")), "INPUT_INVALID")

  const direct = answerOf(await run(runtime, "direct_list", { since: SINCE, limit: 100 }, "work"))
  assert.equal(direct["source"], "direct")
  const directEvents = direct["events"] as readonly Record<string, unknown>[]
  assert.ok(directEvents.length > 0)
  for (const event of directEvents) {
    const chat = String(event["external_id"]).split(":")[0] ?? ""
    assert.ok(Number(chat) > 0, "direct_list stays in private user or bot chats")
    assert.equal(event["account"], "work")
  }
  assert.equal(JSON.stringify(direct).includes("777000"), false, "the service chat is never returned")

  const mentions = answerOf(await run(runtime, "mentions_list", { since: SINCE, limit: 100 }, "work"))
  assert.equal(mentions["source"], "mentions")
  const mentionEvents = mentions["events"] as readonly Record<string, unknown>[]
  assert.ok(mentionEvents.length > 0)
  for (const event of mentionEvents) {
    assert.equal(event["account"], "work")
    assert.ok((event["labels"] as readonly string[]).includes("mention"))
  }

  for (const source of manifest.sources) {
    assert.equal(source.private, true)
    assert.equal(source.category, "chat")
    if (source.id === "telegram.chats") assert.deepEqual(source.scope?.keys, ["chats", "folders"])
    else if (source.id === "telegram.scheduled") assert.deepEqual(source.scope?.keys, ["chats"])
    else assert.equal(source.scope, undefined, `${source.id} has no filter and needs whole-source consent`)
  }
})

test("an exact-target send is previewed, declined under ask-changes, then approved once and replayed without another send", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "ask-changes", answer: "deny" })
  const text = "A synthetic beta message."
  try {
    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_PRIVATE, text }),
    )
    assert.equal(preview["method"], "commit_send")
    assert.equal(preview["trust"], "untrusted")
    assert.deepEqual(preview["reaches"], [{ id: `telegram:${WORK_PRIVATE}`, label: "Priya Example (@priyaexample)" }])
    const output = answerOf(preview["output"])
    assert.equal(output["account"], "work")
    assert.equal(output["chat_id"], WORK_PRIVATE)
    assert.equal(output["text"], `${text}\n\n${AGENT_LINE}`)
    assert.equal(sends(fake).length, 0, "the preview writes nothing")

    await assert.rejects(
      () => plugin.call("plan_send", { account: "work", to: "Priya Example", text }),
      /INPUT_INVALID:/,
    )
    await assert.rejects(
      () => plugin.call("plan_send", { account: "work", to: "-1000000500000001", text }),
      /INPUT_INVALID:/,
    )
    assert.equal(sends(fake).length, 0, "a wrong recipient sends nothing")

    const planId = String(preview["planId"])
    const beforeDecline = plugin.asked.length
    await assert.rejects(() => plugin.call("commit_send", { planId }), /PERMISSION_DENIED:/)
    const declined = plugin.asked.slice(beforeDecline).find((ask) => ask.action === "telegram.commit_send")
    assert.deepEqual(declined?.resources, ["work:account.read", "work:messages.send"])
    assert.equal(sends(fake).length, 0, "a declined confirmation sends nothing")
    assert.equal(await refusalCode(() => plugin.call("commit_send", { planId, account: "personal" })), "PLAN_INVALID")

    plugin.setAnswer("allow")
    const committed = answerOf(await plugin.call("commit_send", { planId }))
    assert.equal(committed["chat_id"], WORK_PRIVATE)
    assert.equal(sends(fake).length, 1)
    assert.equal(sends(fake)[0]?.alias, "work")
    assert.deepEqual(sends(fake)[0]?.input, { chat: WORK_PRIVATE, text: `${text}\n\n${AGENT_LINE}` })
    const replay = answerOf(await plugin.call("commit_send", { planId }))
    assert.deepEqual(replay, committed)
    assert.equal(sends(fake).length, 1, "a completed planId replays without another send")
  } finally {
    await plugin.dispose()
  }
})

test("schedule is cancelled by its separate tested undo and never sends", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  const at = futureAt()
  try {
    assert.equal(manifest.actions.find((action) => action.id === "telegram.schedule")?.undo, "telegram.schedule-cancel")
    const preview = answerOf(
      await plugin.call("plan_schedule", { account: "work", to: WORK_GROUP, text: "A scheduled synthetic message.", at }),
    )
    assert.equal(schedules(fake).length, 0, "the schedule preview queues nothing")
    const committed = answerOf(await plugin.call("commit_schedule", { planId: String(preview["planId"]) }))
    const scheduledId = Number(committed["scheduled_id"])
    assert.equal(schedules(fake).length, 1)
    assert.equal(queueOf(fake, "work", WORK_GROUP).length, 1)
    assert.equal(sends(fake).length, 0)

    const cancelPreview = answerOf(
      await plugin.call("plan_schedule_cancel", { account: "work", chat: WORK_GROUP, scheduled: scheduledId }),
    )
    assert.equal(cancelPreview["method"], "commit_schedule_cancel")
    assert.equal(cancels(fake).length, 0, "the cancel preview cancels nothing")
    const cancelled = answerOf(await plugin.call("commit_schedule_cancel", { planId: String(cancelPreview["planId"]) }))
    assert.equal(cancelled["cancelled"], true)
    assert.equal(cancels(fake).length, 1)
    assert.equal(queueOf(fake, "work", WORK_GROUP).length, 0)
    assert.equal(sends(fake).length, 0, "cancellation never sends the scheduled message")
  } finally {
    await plugin.dispose()
  }
})

test("account switching fences a plan, then a fresh plan recovers on the right account", async () => {
  const base = fakeTelegram()
  let switched = false
  const provider = {
    ...base,
    async user(alias: string, signal?: AbortSignal) {
      if (alias === "work" && switched) return { id: "2000999", name: "Other Example" }
      return base.user(alias, signal)
    },
  }
  const plugin = await registered(runtimeFor(undefined, { provider }), { access: "all" })
  try {
    const first = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_PRIVATE, text: "Before the switch." }),
    )
    switched = true
    assert.equal(
      await refusalCode(() => plugin.call("commit_send", { planId: String(first["planId"]) })),
      "ACCOUNT_MISMATCH",
    )
    assert.equal(sends(base).length, 0)
    assert.equal(
      await refusalCode(() => plugin.call("commit_send", { planId: String(first["planId"]) })),
      "PLAN_USED",
      "the failed plan is consumed rather than retried",
    )
    switched = false
    const second = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_PRIVATE, text: "After the switch." }),
    )
    const committed = answerOf(await plugin.call("commit_send", { planId: String(second["planId"]) }))
    assert.equal(committed["account"], "work")
    assert.equal(sends(base).length, 1, "only the fresh plan on the right account sends")
  } finally {
    await plugin.dispose()
  }
})

test("an ambiguous send through the register reports a redacted uncertain status and spends the plan", async () => {
  const marker = "private-register-send-marker"
  const fake = fakeTelegram({ sendFailures: { work: new Error(`transport lost: ${marker}`) } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_PRIVATE, text: "A message with an unclear outcome." }),
    )
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.rpc("commit_send", { planId }), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^UNAVAILABLE: commit_send was dispatched, but its outcome could not be confirmed: Telegram did not confirm the change, so its outcome is uncertain\./)
      assert.match(error.message, /Do not retry automatically\./)
      assert.equal(error.message.includes(marker), false)
      assert.equal(/try again/i.test(error.message), false)
      return true
    })
    assert.equal(sends(fake).length, 1)
    assert.equal(await refusalCode(() => plugin.rpc("commit_send", { planId })), "PLAN_USED")
    assert.equal(sends(fake).length, 1, "the spent plan is never automatically replayed")
  } finally {
    await plugin.dispose()
  }
})

test("a rate-limited send makes one provider call, spends the plan and never retries", async () => {
  const fake = fakeTelegram({ sendFailures: { work: mustWait(30) } })
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_PRIVATE, text: "A message that waits." }),
    )
    const planId = String(preview["planId"])
    await assert.rejects(() => plugin.call("commit_send", { planId }), (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /^RATE_LIMITED:.*Telegram asked this account to wait 30 seconds\./)
      assert.match(error.message, /Do not retry/)
      return true
    })
    assert.equal(sends(fake).length, 1, "the plugin makes one send call and does not retry")
    assert.equal(await refusalCode(() => plugin.call("commit_send", { planId })), "PLAN_USED")
    assert.equal(sends(fake).length, 1, "replaying the spent plan does not call the provider again")
  } finally {
    await plugin.dispose()
  }
})

interface ConfirmationCase {
  readonly commit: string
  readonly plan: string
  readonly input: Readonly<Record<string, unknown>>
  readonly writes: (fake: FakeTelegram) => readonly unknown[]
}

const CONFIRMATION_CASES: readonly ConfirmationCase[] = [
  { commit: "commit_send", plan: "plan_send", input: { to: WORK_GROUP, text: "Synthetic beta send." }, writes: sends },
  { commit: "commit_reply", plan: "plan_reply", input: { chat: WORK_GROUP, message: 2, text: "Synthetic beta reply." }, writes: sends },
  { commit: "commit_edit", plan: "plan_edit", input: { chat: WORK_SAVED, message: 1, text: "Synthetic beta edit." }, writes: edits },
  { commit: "commit_delete", plan: "plan_delete", input: { chat: WORK_SAVED, message: 1 }, writes: removals },
  { commit: "commit_mark_read", plan: "plan_mark_read", input: { chat: WORK_GROUP }, writes: markReads },
  { commit: "commit_draft", plan: "plan_draft", input: { chat: WORK_GROUP, text: "Synthetic beta draft." }, writes: drafts },
  { commit: "commit_note", plan: "plan_note", input: { text: "Synthetic beta note." }, writes: sends },
  { commit: "commit_react", plan: "plan_react", input: { chat: WORK_GROUP, message: 2, emoji: "👍" }, writes: reactionCalls },
  { commit: "commit_schedule", plan: "plan_schedule", input: { to: WORK_GROUP, text: "Synthetic beta schedule.", at: futureAt() }, writes: schedules },
  { commit: "commit_schedule_cancel", plan: "plan_schedule_cancel", input: { chat: WORK_GROUP, scheduled: 1 }, writes: cancels },
  { commit: "commit_poll", plan: "plan_poll", input: { to: WORK_GROUP, question: "Synthetic beta poll?", options: ["Yes", "No"] }, writes: pollCalls },
  { commit: "commit_invite", plan: "plan_invite", input: { chat: WORK_GROUP, user: WORK_PRIVATE }, writes: inviteCalls },
  { commit: "commit_forward", plan: "plan_forward", input: { from_chat: WORK_GROUP, message: 2, to: WORK_PRIVATE }, writes: forwards },
  { commit: "commit_pin", plan: "plan_pin", input: { chat: WORK_GROUP, message: 2 }, writes: pinCalls },
  { commit: "commit_unpin", plan: "plan_unpin", input: { chat: WORK_GROUP, message: 2 }, writes: unpinCalls },
  { commit: "commit_archive", plan: "plan_archive", input: { chat: WORK_GROUP, archived: true }, writes: archiveCalls },
  { commit: "commit_poll_close", plan: "plan_poll_close", input: { chat: WORK_GROUP, message: 99 }, writes: pollCloseCalls },
  { commit: "commit_file_export", plan: "plan_file_export", input: { chat: WORK_GROUP, message: 2 }, writes: downloads },
]

test("every commit refuses a valid synthetic plan when ask-changes denies, then commits once when approved", async () => {
  for (const entry of CONFIRMATION_CASES) {
    const tempDir = entry.commit === "commit_file_export" ? mkdtempSync(join(tmpdir(), "tg-beta-export-")) : undefined
    const fake = fakeTelegram({ data: { work: scheduledWork() } })
    const plugin = await registered(
      runtimeFor(undefined, { provider: fake, ...(tempDir === undefined ? {} : { workingFolder: tempDir }) }),
      { access: "ask-changes" },
    )
    try {
      const preview = answerOf(await plugin.call(entry.plan, { account: "work", ...entry.input }))
      const planId = String(preview["planId"])
      assert.ok(planId.length > 0, `${entry.plan} answers a planId`)
      assert.equal(entry.writes(fake).length, 0, `${entry.plan} writes nothing`)

      plugin.setAnswer("deny")
      assert.equal(await refusalCode(() => plugin.rpc(entry.commit, { planId })), "PERMISSION_DENIED", entry.commit)
      assert.equal(entry.writes(fake).length, 0, `${entry.commit} writes nothing when the ask is denied`)

      plugin.setAnswer("allow")
      const committed = answerOf(await plugin.rpc(entry.commit, { planId }))
      assert.equal(committed["account"], "work", entry.commit)
      assert.equal(entry.writes(fake).length, 1, `${entry.commit} writes once when approved`)
      const replay = answerOf(await plugin.rpc(entry.commit, { planId }))
      assert.deepEqual(replay, committed, `${entry.commit} replays without writing again`)
      assert.equal(entry.writes(fake).length, 1, `${entry.commit} duplicate protection`)
      assert.equal(plugin.asked.some((ask) => ask.action === `telegram.${entry.commit}`), true, `${entry.commit} asked`)
    } finally {
      await plugin.dispose()
      if (tempDir !== undefined) rmSync(tempDir, { recursive: true, force: true })
    }
  }
})

function hostGrants() {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519")
  const scope: Record<PropertyKey, unknown> = {}
  const published = { kid: "host_test", publicKey: publicKey.export({ type: "spki", format: "pem" }).toString() }
  Object.defineProperty(scope, ACTION_KEY, { value: published, configurable: true })
  const receipts = new Map<string, unknown>()
  const storage = {
    async get(key: string): Promise<unknown> {
      return receipts.get(key)
    },
    async set(key: string, value: unknown): Promise<void> {
      receipts.set(key, value)
    },
  }
  const now = Math.floor(Date.now() / 1000)
  const wiring = grantWiring({ storage }, packageName, scope, { now: () => now })
  assert.ok(wiring !== undefined, "a host key and durable storage wire the verifier")
  const sign = (
    planId: string,
    overrides: Partial<Omit<Parameters<typeof signGrant>[0], "cfm">> = {},
    confirm = true,
  ) =>
    signGrant({
      key: privateKey,
      kid: "host_test",
      audience: packageName,
      consumer: "test-consumer",
      capability: "telegram.commit_send",
      account: "work",
      scope: {},
      act: "telegram.send",
      input: { planId },
      manifest: manifestHash(manifest),
      iat: now - 5,
      exp: now + 55,
      jti: randomUUID(),
      ...(confirm ? { cfm: true as const } : {}),
      ...overrides,
    })
  return { wiring, sign }
}

test("RPC commits verify actual host-signed single-use grants and refuse missing or invalid ones without a send", async () => {
  const fake = fakeTelegram()
  const host = hostGrants()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), {
    access: "all",
    answer: "deny",
    grant: host.wiring,
  })
  try {
    const preview = answerOf(
      await plugin.rpc("plan_send", { account: "work", to: WORK_GROUP, text: "A granted synthetic message." }, { consumer: "test-consumer" }),
    )
    const planId = String(preview["planId"])
    assert.equal(await refusalCode(() => plugin.rpc("commit_send", { planId })), "PERMISSION_DENIED")
    assert.equal(sends(fake).length, 0, "no grant and a denied ask send nothing")

    const wrongAccount = host.sign(planId, { account: "personal" })
    assert.equal(
      await refusalCode(() =>
        plugin.rpc("commit_send", { planId }, { grant: wrongAccount, consumer: "test-consumer" }),
      ),
      "ACCOUNT_MISMATCH",
    )
    const wrongDigest = host.sign(planId, { input: { planId: "another-plan" } })
    assert.equal(
      await refusalCode(() =>
        plugin.rpc("commit_send", { planId }, { grant: wrongDigest, consumer: "test-consumer" }),
      ),
      "GRANT_INVALID",
    )
    const unconfirmed = host.sign(planId, {}, false)
    assert.equal(
      await refusalCode(() =>
        plugin.rpc("commit_send", { planId }, { grant: unconfirmed, consumer: "test-consumer" }),
      ),
      "GRANT_INVALID",
    )
    const expired = host.sign(planId, { iat: Math.floor(FIXTURE_NOW / 1000) - 120, exp: Math.floor(FIXTURE_NOW / 1000) - 60 })
    assert.equal(
      await refusalCode(() =>
        plugin.rpc("commit_send", { planId }, { grant: expired, consumer: "test-consumer" }),
      ),
      "GRANT_INVALID",
    )
    assert.equal(sends(fake).length, 0, "invalid grants never send")

    const token = host.sign(planId)
    const committed = answerOf(
      await plugin.rpc("commit_send", { planId }, { grant: token, consumer: "test-consumer" }),
    )
    assert.equal(committed["chat_id"], WORK_GROUP)
    assert.equal(sends(fake).length, 1, "the valid host-signed grant sends once")
    assert.equal(
      await refusalCode(() =>
        plugin.rpc("commit_send", { planId }, { grant: token, consumer: "test-consumer" }),
      ),
      "GRANT_INVALID",
      "a replayed grant is invalid",
    )
    assert.equal(sends(fake).length, 1, "replaying a grant never sends again")
  } finally {
    await plugin.dispose()
  }
})

test("user configuration cannot supply a grant or grant verifier for an RPC commit", async () => {
  const fake = fakeTelegram()
  const host = hostGrants()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), {
    access: "all",
    answer: "deny",
    pluginOptions: { grants: [], grant: "configured-grant-is-not-authority", actionKey: "not-a-host-key" },
  })
  try {
    const preview = answerOf(
      await plugin.rpc("plan_send", { account: "work", to: WORK_GROUP, text: "A configured synthetic message." }),
    )
    const planId = String(preview["planId"])
    const token = host.sign(planId)
    assert.equal(
      await refusalCode(() =>
        plugin.rpc("commit_send", { planId }, { grant: token, consumer: "test-consumer" }),
      ),
      "GRANT_INVALID",
    )
    assert.equal(sends(fake).length, 0, "configuration grants nothing without host wiring")
  } finally {
    await plugin.dispose()
  }
})

test("direct_list reads without asking while an approved send nudges without content", async () => {
  const fake = fakeTelegram()
  const plugin = await registered(runtimeFor(undefined, { provider: fake }), { access: "all" })
  try {
    const before = fake.calls.length
    const beforeAsked = plugin.questions.length
    await plugin.call("direct_list", { account: "work", since: SINCE })
    assert.ok(fake.calls.length > before, "direct_list calls the provider")
    const question = plugin.questions.slice(beforeAsked).find((ask) => ask.action === "telegram.direct_list")
    assert.deepEqual(question?.save, ["work:*"], "direct_list no longer forces a fresh unsaved ask")
    assert.equal((question?.metadata as { readonly required?: unknown } | undefined)?.required, undefined)

    const preview = answerOf(
      await plugin.call("plan_send", { account: "work", to: WORK_PRIVATE, text: "Synthetic beta nudge content." }),
    )
    const committed = answerOf(await plugin.call("commit_send", { planId: String(preview["planId"]) }))
    assert.equal(committed["account"], "work")
    const nudges = plugin.emitted.filter((event) => event.event === "changed")
    assert.ok(nudges.length > 0)
    for (const nudge of nudges) {
      assert.deepEqual(Object.keys(answerOf(nudge.data)).sort(), ["account", "capability", "reason"])
      assert.equal(JSON.stringify(nudge.data).includes("Synthetic beta"), false, "the nudge carries no content")
    }
  } finally {
    await plugin.dispose()
  }
})
