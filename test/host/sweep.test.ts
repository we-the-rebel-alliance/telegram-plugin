/**
 * The #1 sweep evidence on synthetic Telegram data only: similar destinations, wrong aliases, preview, decline and
 * one accepted effect, response loss across a restart with independent readback, and the four feed cursors across
 * page overlap, new arrivals and restarts. No test opens a connection, signs in or uses a real account.
 */
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { MtPeerNotFoundError } from "@mtcute/core"
import { decodeBoundCursor, encodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import type { TelegramChat, TelegramMessage, TelegramPort, TelegramSender, TelegramUser } from "../../src/provider/port.ts"
import { createAdapter } from "../../src/provider/adapter.ts"
import { createConnections, type Connections } from "../../src/provider/connections.ts"
import type { LibraryClient } from "../../src/provider/client.ts"
import { createNudges } from "../../src/nudges.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { fakeTelegram, WORK, WORK_USER, type FakeAccountData, type FakeArrival, type FakeTelegram } from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"
import { manualTiming } from "../support/timing.ts"
import { registered, type Registered } from "../support/register.ts"

type Answer = Record<string, unknown>

const WORK_GROUP = "-1000000700000001"
const SINCE = "2026-12-01T10:00:00Z"
const FIXED_NOW = Date.parse("2026-12-02T12:00:00Z")
const T0 = Date.parse("2026-12-01T10:00:00Z") / 1000

function answerOf(value: unknown): Answer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Answer
}

async function refusal(action: () => Promise<unknown>): Promise<{ readonly code: string; readonly message: string }> {
  try {
    await action()
  } catch (error) {
    const held = error as { readonly data?: { readonly code?: unknown }; readonly code?: unknown }
    const message = error instanceof Error ? error.message : String(error)
    const code = String(held.data?.code ?? held.code ?? /^([A-Z][A-Z0-9_]+):/.exec(message)?.[1] ?? "")
    return { code, message }
  }
  assert.fail("expected a refusal")
}

async function withPlugin<T>(
  fake: FakeTelegram,
  options: {
    readonly journalPath?: string
    readonly access?: "all" | "ask-changes" | "read-only"
    readonly answer?: "allow" | "deny"
    readonly now?: () => number
  },
  work: (plugin: Registered) => Promise<T>,
): Promise<T> {
  const plugin = await registered(
    runtimeFor(undefined, { provider: fake, ...(options.now === undefined ? {} : { now: options.now }) }),
    {
      ...(options.journalPath === undefined ? {} : { journalPath: options.journalPath }),
      ...(options.access === undefined ? {} : { access: options.access }),
      ...(options.answer === undefined ? {} : { answer: options.answer }),
    },
  )
  try {
    return await work(plugin)
  } finally {
    await plugin.dispose()
  }
}

function withJournalDir<T>(work: (journalPath: string) => Promise<T>): Promise<T> {
  const directory = mkdtempSync(join(tmpdir(), "tg-sweep-"))
  return work(join(directory, "execution.sqlite")).finally(() => {
    rmSync(directory, { recursive: true, force: true })
  })
}

test("two similar synthetic destinations stay distinct and a failed alias never falls through", async () => {
  const fake = fakeTelegram()
  await withJournalDir(async (journalPath) => {
    await withPlugin(fake, { journalPath, access: "all" }, async (plugin) => {
      const refusedTitle = await refusal(() =>
        plugin.call("plan_send", { account: "personal", to: "Sam Example", text: "Never by title." }),
      )
      assert.equal(refusedTitle.code, "INPUT_INVALID")
      assert.equal(fake.calls.some((call) => call.method === "send"), false)

      const one = answerOf(
        await plugin.call("plan_send", { account: "personal", to: "2000102", text: "For Sam one." }),
      )
      const two = answerOf(
        await plugin.call("plan_send", { account: "personal", to: "@sam_two", text: "For Sam two." }),
      )
      assert.equal(answerOf(one["output"])["chat_id"], "2000102")
      assert.equal(answerOf(two["output"])["chat_id"], "2000103")
      assert.deepEqual(one["reaches"], [{ id: "telegram:2000102", label: "Sam Example (@sam_one)" }])
      assert.deepEqual(two["reaches"], [{ id: "telegram:2000103", label: "Sam Example (@sam_two)" }])

      const wrongAccount = await refusal(() => plugin.call("commit_send", { planId: String(two["planId"]), account: "work" }))
      assert.equal(wrongAccount.code, "PLAN_INVALID")
      assert.equal(fake.calls.some((call) => call.method === "send"), false)

      const committedOne = answerOf(await plugin.call("commit_send", { planId: String(one["planId"]) }))
      const committedTwo = answerOf(await plugin.call("commit_send", { planId: String(two["planId"]) }))
      assert.equal(committedOne["chat_id"], "2000102")
      assert.equal(committedTwo["chat_id"], "2000103")

      const readOne = answerOf(await plugin.call("chat_read", { account: "personal", chat: "2000102", limit: 100 }))
      const readTwo = answerOf(await plugin.call("chat_read", { account: "personal", chat: "2000103", limit: 100 }))
      const oneTexts = (readOne["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => String(message["text"]))
      const twoTexts = (readTwo["messages"] as ReadonlyArray<Record<string, unknown>>).map((message) => String(message["text"]))
      assert.equal(oneTexts.filter((text) => text === `For Sam one.\n\n${AGENT_LINE}`).length, 1)
      assert.equal(twoTexts.includes(`For Sam one.\n\n${AGENT_LINE}`), false)
      assert.equal(twoTexts.filter((text) => text === `For Sam two.\n\n${AGENT_LINE}`).length, 1)
      assert.equal(oneTexts.includes(`For Sam two.\n\n${AGENT_LINE}`), false)

      assert.equal(
        (await refusal(() => plugin.call("plan_send", { to: "2000102", text: "No account." }))).code,
        "ACCOUNT_REQUIRED",
      )
      assert.equal(
        (await refusal(() => plugin.call("plan_send", { account: "nobodyhere", to: "2000102", text: "Bad alias." }))).code,
        "ACCOUNT_UNKNOWN",
      )
    })

    const signedOutFake = fakeTelegram({ signedOut: ["work"] })
    await withPlugin(signedOutFake, { access: "all" }, async (plugin) => {
      const result = await refusal(() =>
        plugin.call("plan_send", { account: "work", to: "2000102", text: "Never falls through." }),
      )
      assert.equal(result.code, "NEEDS_SIGN_IN")
      assert.match(result.message, /telegram-work/)
      assert.equal(result.message.includes("telegram-personal"), false)
      assert.equal(signedOutFake.calls.some((call) => call.method === "send"), false)
      assert.equal(signedOutFake.calls.every((call) => call.alias === "work"), true)
    })
  })
})

interface SweepAction {
  readonly id: "send" | "reply" | "schedule" | "cancel"
  readonly plan: "plan_send" | "plan_reply" | "plan_schedule" | "plan_schedule_cancel"
  readonly commit: "commit_send" | "commit_reply" | "commit_schedule" | "commit_schedule_cancel"
  readonly write: "send" | "schedule" | "cancelScheduled"
  readonly planInput: Readonly<Record<string, unknown>>
  readonly expectedText: string
  readonly fake: () => FakeTelegram
}

function futureAt(): string {
  return new Date(Date.now() + 10 * 60_000).toISOString().replace(/\.\d{3}Z$/, "Z")
}

function seedCancelData(): FakeAccountData {
  return {
    ...WORK,
    scheduled: {
      [WORK_GROUP]: [
        {
          chatId: WORK_GROUP,
          id: 1,
          sendAt: Math.floor(Date.now() / 1000) + 3600,
          out: true,
          from: { id: WORK_USER.id, name: WORK_USER.name },
          text: "Seeded scheduled message.",
          files: [],
        },
      ],
    },
  }
}

function failureFake(action: SweepAction): FakeTelegram {
  const options =
    action.write === "send"
      ? { sendFailures: { work: mustWait(30) } }
      : action.write === "schedule"
        ? { scheduleFailures: { work: mustWait(30) } }
        : { cancelFailures: { work: mustWait(30) } }
  return fakeTelegram({
    ...options,
    ...(action.id === "cancel" ? { data: { work: seedCancelData() } } : {}),
  })
}

function losingProvider(fake: FakeTelegram, action: SweepAction): TelegramPort {
  if (action.write === "send") {
    return {
      ...fake,
      async send(alias, input, signal) {
        if (alias !== "work") return fake.send(alias, input, signal)
        await fake.send(alias, input, signal)
        throw new Error("synthetic transport lost the accepted response")
      },
    }
  }
  if (action.write === "schedule") {
    return {
      ...fake,
      async schedule(alias, input, signal) {
        if (alias !== "work") return fake.schedule(alias, input, signal)
        await fake.schedule(alias, input, signal)
        throw new Error("synthetic transport lost the accepted response")
      },
    }
  }
  return {
    ...fake,
    async cancelScheduled(alias, input, signal) {
      if (alias !== "work") return fake.cancelScheduled(alias, input, signal)
      await fake.cancelScheduled(alias, input, signal)
      throw new Error("synthetic transport lost the accepted response")
    },
  }
}

function sweepActions(): readonly SweepAction[] {
  const stamp = Date.now()
  const sendText = `Sweep send ${stamp}.`
  const replyText = `Sweep reply ${stamp}.`
  const scheduleText = `Sweep schedule ${stamp}.`
  return [
    {
      id: "send",
      plan: "plan_send",
      commit: "commit_send",
      write: "send",
      planInput: { to: WORK_GROUP, text: sendText },
      expectedText: `${sendText}\n\n${AGENT_LINE}`,
      fake: () => fakeTelegram(),
    },
    {
      id: "reply",
      plan: "plan_reply",
      commit: "commit_reply",
      write: "send",
      planInput: { chat: WORK_GROUP, message: 2, text: replyText },
      expectedText: `${replyText}\n\n${AGENT_LINE}`,
      fake: () => fakeTelegram(),
    },
    {
      id: "schedule",
      plan: "plan_schedule",
      commit: "commit_schedule",
      write: "schedule",
      planInput: { to: WORK_GROUP, text: scheduleText, at: futureAt() },
      expectedText: `${scheduleText}\n\n${AGENT_LINE}`,
      fake: () => fakeTelegram(),
    },
    {
      id: "cancel",
      plan: "plan_schedule_cancel",
      commit: "commit_schedule_cancel",
      write: "cancelScheduled",
      planInput: { chat: WORK_GROUP, scheduled: 1 },
      expectedText: "Seeded scheduled message.",
      fake: () => fakeTelegram({ data: { work: seedCancelData() } }),
    },
  ]
}

async function destinationEffects(plugin: Registered, action: SweepAction): Promise<number> {
  if (action.id === "schedule" || action.id === "cancel") {
    const listed = answerOf(await plugin.call("scheduled_list", { account: "work", chat: WORK_GROUP }))
    const scheduled = listed["scheduled"] as ReadonlyArray<Record<string, unknown>>
    if (action.id === "cancel") return scheduled.length === 0 ? 1 : 0
    return scheduled.filter((entry) => entry["text"] === action.expectedText && entry["mine"] === true).length
  }
  const read = answerOf(await plugin.call("chat_read", { account: "work", chat: WORK_GROUP, limit: 100 }))
  const messages = read["messages"] as ReadonlyArray<Record<string, unknown>>
  return messages.filter(
    (message) =>
      message["out"] === true &&
      message["text"] === action.expectedText &&
      (action.id === "send" || message["replyTo"] === 2),
  ).length
}

function writeCalls(fake: FakeTelegram, method: string): number {
  return fake.calls.filter((call) => call.method === method).length
}

test("send, reply, schedule and cancellation keep one effect through decline, response loss and restart", async () => {
  for (const action of sweepActions()) {
    // Preview, decline, approve once and replay after a dropped success response and restart.
    await withJournalDir(async (journalPath) => {
      const fake = action.fake()
      let planId = ""
      let committed: Answer = {}
      await withPlugin(fake, { journalPath, access: "ask-changes", answer: "deny" }, async (plugin) => {
        const preview = answerOf(await plugin.call(action.plan, { account: "work", ...action.planInput }))
        planId = String(preview["planId"])
        assert.ok(planId.length > 0)
        assert.equal(await destinationEffects(plugin, action), 0, `${action.id} preview writes nothing`)
        const declined = await refusal(() => plugin.rpc(action.commit, { planId }))
        assert.equal(declined.code, "PERMISSION_DENIED", action.id)
        assert.equal(await destinationEffects(plugin, action), 0, `${action.id} decline writes nothing`)
        plugin.setAnswer("allow")
        committed = answerOf(await plugin.rpc(action.commit, { planId }))
        assert.equal(await destinationEffects(plugin, action), 1, `${action.id} approved once`)
      })
      assert.equal(writeCalls(fake, action.write), 1, `${action.id} one provider write`)
      await withPlugin(fake, { journalPath, access: "all" }, async (plugin) => {
        const replay = answerOf(await plugin.rpc(action.commit, { planId }))
        assert.deepEqual(replay, committed, `${action.id} replays its first result after restart`)
        assert.equal(await destinationEffects(plugin, action), 1, `${action.id} readback after restart`)
      })
      assert.equal(writeCalls(fake, action.write), 1, `${action.id} replay sends nothing more`)
    })

    // The provider applies the change, its response is lost, and the plan must not run again after restart.
    await withJournalDir(async (journalPath) => {
      const fake = action.fake()
      const wrapper = losingProvider(fake, action)
      const lossPlugin = await registered(runtimeFor(undefined, { provider: wrapper }), { journalPath, access: "all" })
      let lostPlanId = ""
      try {
        const preview = answerOf(await lossPlugin.call(action.plan, { account: "work", ...action.planInput }))
        lostPlanId = String(preview["planId"])
        assert.equal(await destinationEffects(lossPlugin, action), 0)
        const lost = await refusal(() => lossPlugin.rpc(action.commit, { planId: lostPlanId }))
        assert.equal(lost.code, "UNAVAILABLE", action.id)
        assert.match(lost.message, /was dispatched, but its outcome could not be confirmed/)
        assert.match(lost.message, /Telegram did not confirm the change, so its outcome is uncertain/)
        assert.equal(/try again/i.test(lost.message), false)
        assert.equal(await destinationEffects(lossPlugin, action), 1, `${action.id} one effect after lost response`)
      } finally {
        await lossPlugin.dispose()
      }
      await withPlugin(fake, { journalPath, access: "all" }, async (plugin) => {
        const replay = await refusal(() => plugin.rpc(action.commit, { planId: lostPlanId }))
        assert.equal(replay.code, "PLAN_USED", action.id)
        assert.equal(await destinationEffects(plugin, action), 1, `${action.id} readback stays at one effect`)
      })
      assert.equal(writeCalls(fake, action.write), 1, `${action.id} lost response is not retried`)
    })

    // A definite refusal before the provider changes anything leaves no effect, even after replay.
    await withJournalDir(async (journalPath) => {
      const fake = failureFake(action)
      let planId = ""
      await withPlugin(fake, { journalPath, access: "all" }, async (plugin) => {
        const preview = answerOf(await plugin.call(action.plan, { account: "work", ...action.planInput }))
        planId = String(preview["planId"])
        const refused = await refusal(() => plugin.rpc(action.commit, { planId }))
        assert.equal(refused.code, "RATE_LIMITED", action.id)
        assert.equal(await destinationEffects(plugin, action), 0, `${action.id} refusal leaves no effect`)
      })
      await withPlugin(fake, { journalPath, access: "all" }, async (plugin) => {
        const replay = await refusal(() => plugin.rpc(action.commit, { planId }))
        assert.equal(replay.code, "PLAN_USED", action.id)
        assert.equal(await destinationEffects(plugin, action), 0, `${action.id} refused plan stays without effect`)
      })
      assert.equal(writeCalls(fake, action.write), 1, `${action.id} refusal made one attempt`)
    })
  }
})

interface CursorCase {
  readonly method: "events_list" | "direct_list" | "mentions_list" | "saved_list"
  readonly input: Readonly<Record<string, unknown>>
  readonly first: string
  readonly afterInsertion: readonly string[]
  readonly fake: FakeTelegram
  readonly arrive: FakeArrival
}

function message(chatId: string, id: number, text: string, mentioned = false): TelegramMessage {
  return {
    chatId,
    id,
    date: T0,
    out: false,
    from: { id: "2000101", name: "Kai Example", username: "kaiexample" },
    text,
    mentioned,
    files: [],
  }
}

function ownSavedMessage(id: number, text: string): TelegramMessage {
  return {
    ...message(WORK_USER.id, id, text),
    out: true,
    from: { id: WORK_USER.id, name: WORK_USER.name },
  }
}

function chatOf(id: string, kind: TelegramChat["kind"], title: string, username?: string): TelegramChat {
  return {
    id,
    kind,
    title,
    ...(username === undefined ? {} : { username }),
    unread: 0,
    mentions: 0,
    lastMessageAt: T0,
  }
}

function cursorCases(): readonly CursorCase[] {
  const chatA = "2002101"
  const chatB = "2002102"
  const groupA = "-1000000800000001"
  const groupB = "-1000000800000002"
  const directData: FakeAccountData = {
    ...WORK,
    chats: [
      chatOf(chatA, "user", "Alpha Person"),
      chatOf(chatB, "user", "Beta Person"),
      chatOf(WORK_USER.id, "self", "Saved Messages"),
    ],
    messages: {
      [chatA]: [message(chatA, 1, "A one", true), message(chatA, 2, "A two", true)],
      [chatB]: [message(chatB, 1, "B one", true), message(chatB, 2, "B two", true)],
      [WORK_USER.id]: [
        ownSavedMessage(1, "Saved one"),
        ownSavedMessage(2, "Saved two"),
        ownSavedMessage(3, "Saved three"),
      ],
    },
  }
  const groupsData: FakeAccountData = {
    ...WORK,
    chats: [
      chatOf(groupA, "supergroup", "Sweep Alpha", "sweep_alpha"),
      chatOf(groupB, "supergroup", "Sweep Beta", "sweep_beta"),
    ],
    messages: {
      [groupA]: [message(groupA, 1, "G one"), message(groupA, 2, "G two")],
      [groupB]: [message(groupB, 1, "H one"), message(groupB, 2, "H two")],
    },
  }
  const mentionSuper = "-1000000800000001"
  const mentionGroup = "-4000901"
  const mentionsData: FakeAccountData = {
    ...WORK,
    chats: [
      chatOf(mentionSuper, "supergroup", "Mention Super", "mention_super"),
      chatOf(mentionGroup, "group", "Mention Group"),
    ],
    messages: {
      [mentionSuper]: [
        message(mentionSuper, 1, "Super mention one", true),
        message(mentionSuper, 2, "Super mention two", true),
      ],
      [mentionGroup]: [
        message(mentionGroup, 1, "Group mention one", true),
        message(mentionGroup, 2, "Group mention two", true),
      ],
    },
  }
  const foldersData: FakeAccountData = {
    ...groupsData,
    folders: [{ id: 1, title: "Sweep Folder" }],
    folderChats: { 1: [groupA, groupB] },
  }
  return [
    {
      method: "events_list",
      input: { scope: { chats: [groupA, groupB] } },
      first: `${groupA}:1`,
      afterInsertion: [`${groupA}:2`, `${groupA}:3`, `${groupB}:1`, `${groupB}:2`],
      fake: fakeTelegram({ data: { work: groupsData } }),
      arrive: { chatId: groupA, id: 3, date: T0, text: "G arriving" },
    },
    {
      method: "events_list",
      input: {},
      first: `${groupB}:1`,
      afterInsertion: [`${groupB}:2`, `${groupA}:1`, `${groupA}:2`, `${groupA}:3`],
      fake: fakeTelegram({ data: { work: groupsData } }),
      arrive: { chatId: groupA, id: 3, date: T0, text: "Default arriving" },
    },
    {
      method: "events_list",
      input: { scope: { folders: ["1"] } },
      first: `${groupB}:1`,
      afterInsertion: [`${groupB}:2`, `${groupA}:1`, `${groupA}:2`, `${groupA}:3`],
      fake: fakeTelegram({ data: { work: foldersData } }),
      arrive: { chatId: groupA, id: 3, date: T0, text: "Folder arriving" },
    },
    {
      method: "direct_list",
      input: {},
      first: `${chatA}:1`,
      afterInsertion: [`${chatA}:2`, `${chatA}:3`, `${chatB}:1`, `${chatB}:2`],
      fake: fakeTelegram({ data: { work: directData } }),
      arrive: { chatId: chatA, id: 3, date: T0, text: "A arriving" },
    },
    {
      method: "mentions_list",
      input: {},
      first: `${mentionSuper}:1`,
      afterInsertion: [`${mentionSuper}:2`, `${mentionSuper}:3`, `${mentionGroup}:1`, `${mentionGroup}:2`],
      fake: fakeTelegram({ data: { work: mentionsData } }),
      arrive: { chatId: mentionSuper, id: 3, date: T0, text: "Super mention arriving", mentioned: true },
    },
    {
      method: "saved_list",
      input: {},
      first: `${WORK_USER.id}:1`,
      afterInsertion: [`${WORK_USER.id}:2`, `${WORK_USER.id}:3`, `${WORK_USER.id}:4`],
      fake: fakeTelegram({ data: { work: directData } }),
      arrive: { chatId: WORK_USER.id, id: 4, date: T0, out: true, from: WORK_USER, text: "Saved arriving" },
    },
  ]
}

test("feed cursors resume across overlapping pages, new arrivals and restarts without moving the selection", async () => {
  for (const cursorCase of cursorCases()) {
    const { fake, method } = cursorCase
    let cursor = ""
    let first = ""
    await withPlugin(fake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const page = answerOf(
        await plugin.call(method, { account: "work", ...cursorCase.input, since: SINCE, limit: 1 }),
      )
      const events = page["events"] as ReadonlyArray<Record<string, unknown>>
      assert.equal(events.length, 1, `${method} first page has one event`)
      first = String(events[0]?.["external_id"])
      assert.equal(first, cursorCase.first, method)
      assert.equal(String(page["account"]), "work", method)
      cursor = String(page["cursor"])
      assert.ok(cursor.length > 0, method)
      assert.equal(page["more"], true, method)
    })

    fake.arrive("work", cursorCase.arrive)
    const seen = [first]
    let more = true
    let pages = 0
    let lastCursor = cursor
    while (more && pages < 20) {
      pages += 1
      const result = await withPlugin(fake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
        return answerOf(await plugin.call(method, { account: "work", ...cursorCase.input, cursor: lastCursor, limit: 1 }))
      })
      const events = result["events"] as ReadonlyArray<Record<string, unknown>>
      for (const event of events) {
        const id = String(event["external_id"])
        assert.equal(seen.includes(id), false, `${method} repeated ${id} across pages`)
        const parts = id.split(":")
        assert.equal(event["account"], "work", method)
        const ids = answerOf(event["ids"])
        assert.equal(String(ids["chatId"]), parts[0], `${method} keeps the chat for ${id}`)
        assert.equal(String(ids["messageId"]), parts[1], `${method} keeps the message for ${id}`)
        seen.push(id)
      }
      lastCursor = String(result["cursor"])
      more = result["more"] === true
    }
    assert.equal(more, false, `${method} drains within the page cap`)
    assert.deepEqual(seen, [cursorCase.first, ...cursorCase.afterInsertion], method)

    await withPlugin(fake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const refused = await refusal(() =>
        plugin.call(method, { account: "personal", ...cursorCase.input, cursor: lastCursor, limit: 1 }),
      )
      assert.equal(refused.code, "CURSOR_INVALID", `${method} refuses the cursor on another alias`)
    })

    const drained = await withPlugin(fake, { access: "all", now: () => FIXED_NOW }, async (plugin) =>
      answerOf(await plugin.call(method, { account: "work", ...cursorCase.input, cursor: lastCursor, limit: 1 })),
    )
    assert.deepEqual(drained["events"], [], `${method} final cursor stays drained on the same owner after restart`)
    assert.equal(drained["more"], false, method)
    const drainedCursor = String(drained["cursor"])
    const finalArrival = {
      ...cursorCase.arrive,
      id: (cursorCase.arrive.id ?? 0) + 20,
      date: Math.floor(FIXED_NOW / 1000) - 10,
      text: "Final cursor arrival",
      ...(method === "mentions_list" ? { mentioned: true } : {}),
    }
    fake.arrive("work", finalArrival)
    const continued = await withPlugin(fake, { access: "all", now: () => FIXED_NOW }, async (plugin) =>
      answerOf(await plugin.call(method, { account: "work", ...cursorCase.input, cursor: drainedCursor, limit: 5 })),
    )
    assert.deepEqual(
      (continued["events"] as ReadonlyArray<Record<string, unknown>>).map((event) => String(event["external_id"])),
      [`${finalArrival.chatId}:${finalArrival.id}`],
      `${method} final cursor continues with a new arrival on the same owner after restart`,
    )
    assert.equal(continued["more"], false, method)
  }
})

const SWAP_OWNER: TelegramUser = { id: "9990001", name: "Replacement Person", username: "replacement_person" }
const SWAP_GROUP = "-1000000800000001"
const SWAP_PRIVATE = "2100199"
const SWAP_SINCE = "2026-12-01T10:00:00Z"

function swapFeedMessage(
  chatId: string,
  id: number,
  date: number,
  from: TelegramSender,
  text: string,
  extra: { readonly out?: boolean; readonly mentioned?: boolean } = {},
): TelegramMessage {
  return {
    chatId,
    id,
    date,
    out: extra.out ?? false,
    from,
    text,
    mentioned: extra.mentioned ?? false,
    files: [],
  }
}

function swapAccountData(user: TelegramUser, ids: { readonly group: number; readonly direct: number; readonly saved: number }, date: number, text: string): FakeAccountData {
  const peer: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
  const self: TelegramSender = {
    id: user.id,
    name: user.name,
    ...(user.username === undefined ? {} : { username: user.username }),
  }
  const privateChat = user.id === WORK_USER.id ? "2100101" : SWAP_PRIVATE
  return {
    user,
    chats: [
      { id: SWAP_GROUP, kind: "supergroup", title: `${text} Group`, username: "swap_group", unread: 0, mentions: 0 },
      { id: privateChat, kind: "user", title: `${text} Peer`, unread: 0, mentions: 0 },
      { id: user.id, kind: "self", title: "Saved Messages", unread: 0, mentions: 0 },
    ],
    messages: {
      [SWAP_GROUP]: [
        swapFeedMessage(SWAP_GROUP, ids.group, date, peer, `${text} group`),
        swapFeedMessage(SWAP_GROUP, ids.group + 1, date, peer, `${text} mention`, { mentioned: true }),
      ],
      [privateChat]: [swapFeedMessage(privateChat, ids.direct, date, peer, `${text} direct`)],
      [user.id]: [swapFeedMessage(user.id, ids.saved, date, self, `${text} saved`, { out: true })],
    },
    folders: [{ id: 1, title: "Swap Folder" }],
    folderChats: { 1: [SWAP_GROUP] },
  }
}

test("registered feed cursors refuse an alias whose Telegram owner changed, even with a valid replacement chat", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Old")
  const newData = swapAccountData(SWAP_OWNER, { group: 20, direct: 20, saved: 20 }, T0 + 10, "Replacement")
  const methods: ReadonlyArray<{
    readonly method: "events_list" | "direct_list" | "mentions_list" | "saved_list"
    readonly input: Readonly<Record<string, unknown>>
    readonly binding: Readonly<Record<string, unknown>>
  }> = [
    {
      method: "events_list",
      input: { scope: { chats: [SWAP_GROUP] } },
      binding: { plugin: "telegram", source: "chats", account: "work", scope: { chats: [SWAP_GROUP] } },
    },
    {
      method: "events_list",
      input: {},
      binding: { plugin: "telegram", source: "chats", account: "work" },
    },
    {
      method: "events_list",
      input: { scope: { folders: ["1"] } },
      binding: { plugin: "telegram", source: "chats", account: "work", scope: { folders: ["1"] } },
    },
    {
      method: "direct_list",
      input: {},
      binding: { plugin: "telegram", source: "direct", account: "work" },
    },
    {
      method: "mentions_list",
      input: {},
      binding: { plugin: "telegram", source: "mentions", account: "work" },
    },
    {
      method: "saved_list",
      input: {},
      binding: { plugin: "telegram", source: "saved", account: "work" },
    },
  ]
  for (const entry of methods) {
    const { method, input, binding } = entry
    const oldFake = fakeTelegram({ data: { work: oldData } })
    let oldCursor = ""
    await withPlugin(oldFake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const page = answerOf(await plugin.call(method, { account: "work", ...input, since: SWAP_SINCE, limit: 1 }))
      const events = page["events"] as ReadonlyArray<Record<string, unknown>>
      assert.equal(events.length, 1, `${method} first owner page has one event`)
      assert.deepEqual(page["owner"], { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name }, method)
      oldCursor = String(page["cursor"])
      assert.ok(oldCursor.length > 0, method)
      const decoded = decodeBoundCursor(binding as never, oldCursor)
      assert.equal(decoded.ok, true, `${method} cursor decodes with its binding`)
      if (decoded.ok) {
        assert.match(String(decoded.state["o"]), /^[0-9a-f]{16}$/, `${method} cursor carries an owner digest`)
        const rawState = JSON.stringify(decoded.state)
        assert.equal(rawState.includes(WORK_USER.id), false, `${method} decoded cursor hides the raw old owner id`)
        assert.equal(rawState.includes(SWAP_OWNER.id), false, `${method} decoded cursor hides a raw owner id`)
        if (method === "saved_list") {
          assert.equal(Object.hasOwn(decoded.state, "c"), false, "saved_list cursor has no redundant chat id")
          assert.deepEqual(Object.keys(decoded.state).sort(), ["i", "o", "t"])
        }
      }
    })

    const newFake = fakeTelegram({ data: { work: newData } })
    await withPlugin(newFake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const refused = await refusal(() =>
        plugin.call(method, { account: "work", ...input, cursor: oldCursor, limit: 1 }),
      )
      assert.equal(refused.code, "CURSOR_INVALID", method)
      assert.equal(refused.message.includes(WORK_USER.id), false, `${method} refusal hides the old owner id`)
      assert.equal(refused.message.includes(SWAP_OWNER.id), false, `${method} refusal hides the new owner id`)
      assert.ok(
        newFake.calls.every((entry) => entry.method === "user" || entry.method === "watch"),
        `${method} rejects before any event read or other effect: ${newFake.calls.map((entry) => entry.method).join(",")}`,
      )
      assert.equal(plugin.emitted.some((event) => event.event === "changed"), false, `${method} emits no changed event`)
    })
  }
})

interface LocalFeedClient {
  readonly client: LibraryClient
  readonly calls: readonly string[]
  emit(): void
}

function localFeedClient(options: {
  readonly user: TelegramUser
  readonly groupId: string
  readonly privateId: string
  readonly prefix: string
  readonly onGetMe?: () => void
  readonly onDispatch?: (method: string) => void
  readonly selfChat?: boolean
  readonly historyError?: (peer: unknown) => Error | undefined
}): LocalFeedClient {
  const calls: string[] = []
  const listeners = new Set<(message: unknown) => void>()
  const note = (method: string): void => {
    calls.push(method)
    options.onDispatch?.(method)
  }
  const ownerPeer = {
    type: "user",
    id: Number(options.user.id),
    firstName: options.user.name.split(" ")[0] ?? options.user.name,
    lastName: options.user.name.split(" ").slice(1).join(" ") || null,
    username: options.user.username ?? null,
    isSelf: options.selfChat === true,
    isBot: false,
  }
  const groupPeer = {
    type: "chat",
    id: Number(options.groupId),
    chatType: "supergroup",
    title: `${options.prefix} Group`,
    username: "swap_group",
    membersCount: 2,
    isForum: false,
    isCreator: false,
    isAdmin: false,
    isBanned: false,
    permissions: null,
    defaultPermissions: null,
    adminRights: null,
  }
  const privatePeer = {
    type: "user",
    id: Number(options.privateId),
    firstName: "Peer",
    lastName: "Example",
    username: "peer_example",
    isSelf: false,
    isBot: false,
  }
  const message = (
    id: number,
    date: number,
    chat: Record<string, unknown>,
    sender: Record<string, unknown>,
    text: string,
    extra: { readonly mentioned?: boolean; readonly out?: boolean } = {},
  ): Record<string, unknown> => ({
    id,
    date: new Date(date * 1000),
    editDate: null,
    isOutgoing: extra.out === true,
    sender,
    chat,
    text,
    replyToMessage: null,
    replies: null,
    isMention: extra.mentioned === true,
    media: null,
  })
  const date = T0 + 10
  const groupMessage = message(20, date, groupPeer, privatePeer, `${options.prefix} group`)
  const groupMention = message(21, date, groupPeer, privatePeer, `${options.prefix} mention`, { mentioned: true })
  const privateMessage = message(20, date, privatePeer, privatePeer, `${options.prefix} direct`)
  const savedMessage = message(20, date, ownerPeer, ownerPeer, `${options.prefix} saved`, { out: true })
  const dialogFor = (peer: Record<string, unknown>, lastMessage: Record<string, unknown>) => ({
    peer,
    unreadCount: 0,
    unreadMentionsCount: 0,
    lastMessage,
    isArchived: false,
    isMuted: false,
  })
  const groupDialog = dialogFor(groupPeer, groupMention)
  const privateDialog = dialogFor(privatePeer, privateMessage)
  const folder = { _: "dialogFilter", id: 1, title: { text: "Swap Folder" } }
  const watchMessage = message(30, T0 + 20, privatePeer, privatePeer, `${options.prefix} watched`, { mentioned: true })
  const client = {
    onNewMessage: {
      add(listener: (message: unknown) => void) {
        listeners.add(listener)
      },
      remove(listener: (message: unknown) => void) {
        listeners.delete(listener)
      },
    },
    async getMe() {
      note("getMe")
      options.onGetMe?.()
      return ownerPeer
    },
    async resolvePeer() {
      note("resolvePeer")
      return {}
    },
    async findDialogs(input: unknown) {
      note("findDialogs")
      if (options.selfChat === true && input === ownerPeer.id) return [dialogFor(ownerPeer, savedMessage)]
      return input === groupPeer.id ? [groupDialog] : input === privatePeer.id ? [privateDialog] : []
    },
    iterDialogs(params: unknown) {
      note("iterDialogs")
      const held = params as { readonly pinned?: string; readonly folder?: unknown }
      const dialogs =
        held.pinned === "only" ? [] : held.folder !== undefined ? [groupDialog] : [groupDialog, privateDialog]
      return (async function* () {
        for (const dialog of dialogs) yield dialog
      })()
    },
    async getHistory(peer: unknown) {
      note("getHistory")
      const failed = options.historyError?.(peer)
      if (failed !== undefined) throw failed
      if (peer === groupPeer.id) return [groupMessage, groupMention]
      if (peer === privatePeer.id) return [privateMessage]
      if (peer === ownerPeer.id) return [savedMessage]
      return []
    },
    async searchMessages(params: unknown) {
      note("searchMessages")
      const held = params as { readonly chatId?: unknown }
      return Object.assign(held.chatId === groupPeer.id ? [groupMention] : [], { total: 1 })
    },
    async getFolders() {
      note("getFolders")
      return { filters: [folder] }
    },
    async startUpdatesLoop() {
      note("startUpdatesLoop")
    },
    async stopUpdatesLoop() {
      note("stopUpdatesLoop")
    },
    async destroy() {},
  }
  return {
    client: client as unknown as LibraryClient,
    calls,
    emit() {
      for (const listener of [...listeners]) listener(watchMessage)
    },
  }
}

test("in-flight account-session swap refuses all six feed routes before any replacement read", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Old")
  const methods: ReadonlyArray<{
    readonly method: "events_list" | "direct_list" | "mentions_list" | "saved_list"
    readonly input: Readonly<Record<string, unknown>>
  }> = [
    { method: "events_list", input: { scope: { chats: [SWAP_GROUP] } } },
    { method: "events_list", input: {} },
    { method: "events_list", input: { scope: { folders: ["1"] } } },
    { method: "direct_list", input: {} },
    { method: "mentions_list", input: {} },
    { method: "saved_list", input: {} },
  ]
  for (const { method, input } of methods) {
    const oldFake = fakeTelegram({ data: { work: oldData } })
    const oldPage = answerOf(
      await run(runtimeFor(undefined, { provider: oldFake, now: () => FIXED_NOW }), method, {
        account: "work",
        ...input,
        since: SWAP_SINCE,
        limit: 1,
      }, "work"),
    )
    const cursor = String(oldPage["cursor"])

    const registration = { id: 1, hash: "0".repeat(32) }
    let stored: { readonly session: string; readonly registration: typeof registration } = {
      session: "swap-session-old",
      registration,
    }
    const oldClient = localFeedClient({
      user: WORK_USER,
      groupId: SWAP_GROUP,
      privateId: "2100101",
      prefix: "Old",
      onGetMe: () => {
        stored = { session: "swap-session-new", registration }
      },
    })
    const newClient = localFeedClient({
      user: SWAP_OWNER,
      groupId: SWAP_GROUP,
      privateId: SWAP_PRIVATE,
      prefix: "Replacement",
    })
    const opened: string[] = []
    const connections = createConnections({
      sessions: async () => stored,
      open: async (_registration, session) => {
        opened.push(session ?? "missing")
        return session === "swap-session-old" ? oldClient.client : newClient.client
      },
    })
    const nudges = createNudges()
    try {
      const adapter = createAdapter(connections)
      const refused = await refusal(() =>
        run(runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW }), method, {
          account: "work",
          ...input,
          cursor,
          limit: 1,
        }, "work", { ok: true, agents: [] }, { nudges }),
      )
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(refused.code, "ACCOUNT_MISMATCH", method)
      assert.deepEqual(oldClient.calls, ["getMe"], `${method} reads nothing from the old session after the swap`)
      assert.deepEqual(newClient.calls, [], `${method} reads nothing from the replacement session`)
      assert.deepEqual(opened, ["swap-session-old"], `${method} opens no replacement session or watch`)
    } finally {
      nudges.dispose()
      await connections.dispose()
    }
  }
})

test("session swap during the final awaited dispatch refuses all six routes and starts no replacement watch", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Old")
  const methods: ReadonlyArray<{
    readonly method: "events_list" | "direct_list" | "mentions_list" | "saved_list"
    readonly input: Readonly<Record<string, unknown>>
    readonly swapOn: string
  }> = [
    { method: "events_list", input: { scope: { chats: [SWAP_GROUP] } }, swapOn: "getHistory" },
    { method: "events_list", input: {}, swapOn: "getHistory" },
    { method: "events_list", input: { scope: { folders: ["1"] } }, swapOn: "getHistory" },
    { method: "direct_list", input: {}, swapOn: "getHistory" },
    { method: "mentions_list", input: {}, swapOn: "searchMessages" },
    { method: "saved_list", input: {}, swapOn: "getHistory" },
  ]
  for (const { method, input, swapOn } of methods) {
    const oldFake = fakeTelegram({ data: { work: oldData } })
    const oldPage = answerOf(
      await run(runtimeFor(undefined, { provider: oldFake, now: () => FIXED_NOW }), method, {
        account: "work",
        ...input,
        since: SWAP_SINCE,
        limit: 1,
      }, "work"),
    )
    const cursor = String(oldPage["cursor"])

    const registration = { id: 1, hash: "0".repeat(32) }
    let stored: { readonly session: string; readonly registration: typeof registration } = {
      session: "swap-session-old",
      registration,
    }
    const oldClient = localFeedClient({
      user: WORK_USER,
      groupId: SWAP_GROUP,
      privateId: "2100101",
      prefix: "Old",
      onDispatch: (called) => {
        if (called === swapOn) stored = { session: "swap-session-new", registration }
      },
    })
    const newClient = localFeedClient({
      user: SWAP_OWNER,
      groupId: SWAP_GROUP,
      privateId: SWAP_PRIVATE,
      prefix: "Replacement",
    })
    const opened: string[] = []
    const connections = createConnections({
      sessions: async () => stored,
      open: async (_registration, session) => {
        opened.push(session ?? "missing")
        return session === "swap-session-old" ? oldClient.client : newClient.client
      },
    })
    const nudges = createNudges()
    try {
      const adapter = createAdapter(connections)
      const refused = await refusal(() =>
        run(runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW }), method, {
          account: "work",
          ...input,
          cursor,
          limit: 1,
        }, "work", { ok: true, agents: [] }, { nudges }),
      )
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(refused.code, "ACCOUNT_MISMATCH", method)
      assert.equal(oldClient.calls.includes(swapOn), true, `${method} dispatched the old read before the post-check`)
      assert.deepEqual(newClient.calls, [], `${method} reads nothing from the replacement session`)
      assert.deepEqual(opened, ["swap-session-old"], `${method} opens no replacement session or watch`)
    } finally {
      nudges.dispose()
      await connections.dispose()
    }
  }
})

test("established watches stay pinned, fail closed before cursor validation and never watch a replacement", async () => {
  const registration = { id: 1, hash: "0".repeat(32) }
  let stored: { readonly session: string; readonly registration: typeof registration } | undefined = {
    session: "session-old",
    registration,
  }
  let openedCount = 0
  const oldClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "Old",
  })
  const replacementClient = localFeedClient({
    user: SWAP_OWNER,
    groupId: SWAP_GROUP,
    privateId: SWAP_PRIVATE,
    prefix: "Replacement",
  })
  const connections = createConnections({
    sessions: async () => stored,
    open: async (_registration, session) => {
      openedCount += 1
      return session === "session-old" ? oldClient.client : replacementClient.client
    },
  })
  const adapter = createAdapter(connections)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    const first = answerOf(
      await run(runtime, "direct_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(oldClient.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    oldClient.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(2000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 3, "the established watch emits its three changed routes")
    const baseline = emitted.length

    stored = { session: "session-new", registration }
    const refused = await refusal(() =>
      run(runtime, "direct_list", { account: "work", cursor: String(first["cursor"]), limit: 1 }, "work", {
        ok: true,
        agents: [],
      }, { nudges }),
    )
    assert.equal(refused.code, "CURSOR_INVALID")
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(oldClient.calls.includes("stopUpdatesLoop"), true, "the old updates loop stops")
    assert.equal(replacementClient.calls.includes("startUpdatesLoop"), false, "no replacement updates loop starts")
    assert.equal(replacementClient.calls.includes("getMe"), true)
    replacementClient.emit()
    oldClient.emit()
    timing.tick(3000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, baseline, "a failed cursor validation emits no replacement change")
    assert.equal(openedCount, 2)
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("an unreadable session fails closed an established watch without ending the account and recovers", async () => {
  const registration = { id: 1, hash: "0".repeat(32) }
  const oldSession = { session: "session-old", registration }
  let unreadable = false
  let openedCount = 0
  let ended = 0
  const firstClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "First",
  })
  const recoveredClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "Recovered",
  })
  const connections = createConnections({
    sessions: async () => {
      if (unreadable) throw new Error("session store unreadable")
      return oldSession
    },
    ended: () => {
      ended += 1
    },
    open: async () => {
      openedCount += 1
      return openedCount === 1 ? firstClient.client : recoveredClient.client
    },
  })
  const adapter = createAdapter(connections)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    await run(runtime, "direct_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(firstClient.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    const baseline = emitted.length

    unreadable = true
    const refused = await refusal(() =>
      run(runtime, "direct_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    assert.equal(refused.code, "UNAVAILABLE")
    assert.equal(ended, 0)
    assert.equal(firstClient.calls.includes("stopUpdatesLoop"), true)
    firstClient.emit()
    timing.tick(3000)
    assert.equal(emitted.length, baseline, "an unreadable session emits no changed event")

    unreadable = false
    const recovered = answerOf(
      await run(runtime, "direct_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    assert.equal((recovered["events"] as readonly unknown[]).length, 1)
    assert.equal(ended, 0)
    assert.equal(openedCount, 2)
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("a failed owner-bound saved cursor on a fresh runtime starts no watch and emits no changed event", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Old")
  const oldFake = fakeTelegram({ data: { work: oldData } })
  const oldPage = answerOf(
    await run(runtimeFor(undefined, { provider: oldFake, now: () => FIXED_NOW }), "saved_list", {
      account: "work",
      since: SWAP_SINCE,
      limit: 1,
    }, "work"),
  )
  const cursor = String(oldPage["cursor"])
  const registration = { id: 1, hash: "0".repeat(32) }
  const replacement = localFeedClient({
    user: SWAP_OWNER,
    groupId: SWAP_GROUP,
    privateId: SWAP_PRIVATE,
    prefix: "Replacement",
  })
  const connections = createConnections({
    sessions: async () => ({ session: "session-replacement", registration }),
    open: async () => replacement.client,
  })
  const adapter = createAdapter(connections)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    const refused = await refusal(() =>
      run(runtime, "saved_list", { account: "work", cursor, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    assert.equal(refused.code, "CURSOR_INVALID")
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(replacement.calls.includes("startUpdatesLoop"), false, "a failed read starts no watch")
    replacement.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(3000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 0, "a failed read emits no changed event from the replacement")
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("queued changed timers drop after replacement and failed validation while a fresh success starts a valid watch", async () => {
  const registration = { id: 1, hash: "0".repeat(32) }
  let stored: { readonly session: string; readonly registration: typeof registration } = {
    session: "session-old",
    registration,
  }
  let opens = 0
  const oldClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "Old",
  })
  const replacement = localFeedClient({
    user: SWAP_OWNER,
    groupId: SWAP_GROUP,
    privateId: SWAP_PRIVATE,
    prefix: "Replacement",
  })
  const connections = createConnections({
    sessions: async () => stored,
    open: async () => {
      opens += 1
      return opens === 1 ? oldClient.client : replacement.client
    },
  })
  const adapter = createAdapter(connections)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    const first = answerOf(
      await run(runtime, "saved_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(oldClient.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    oldClient.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))

    stored = { session: "session-new", registration }
    const refused = await refusal(() =>
      run(runtime, "saved_list", { account: "work", cursor: String(first["cursor"]), limit: 1 }, "work", {
        ok: true,
        agents: [],
      }, { nudges }),
    )
    assert.equal(refused.code, "CURSOR_INVALID")
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(replacement.calls.includes("startUpdatesLoop"), false)
    timing.tick(3000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 0, "queued timers emit nothing after the replacement refuses the cursor")

    await run(runtime, "saved_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(replacement.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    replacement.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(2000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 3, "a later successful read starts a valid watch for the replacement owner")
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("a queued changed timer rechecks current ownership when it fires and drops after a stored session change", async () => {
  const registration = { id: 1, hash: "0".repeat(32) }
  let stored = { session: "session-old", registration }
  const oldClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "Old",
  })
  const connections = createConnections({
    sessions: async () => stored,
    open: async () => oldClient.client,
  })
  const adapter = createAdapter(connections)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    await run(runtime, "saved_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges })
    await new Promise<void>((resolve) => setImmediate(resolve))
    oldClient.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(timing.pending(), 3)

    stored = { session: "session-new", registration }
    timing.tick(2000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 0)
    assert.equal(timing.pending(), 0)
    assert.equal(oldClient.calls.includes("stopUpdatesLoop"), true)
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("a successful bound read keeps its guarded port for watch startup after the session changes", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Old")
  const oldFake = fakeTelegram({ data: { work: oldData } })
  const oldPage = answerOf(
    await run(runtimeFor(undefined, { provider: oldFake, now: () => FIXED_NOW }), "saved_list", {
      account: "work",
      since: SWAP_SINCE,
      limit: 1,
    }, "work"),
  )
  const cursor = String(oldPage["cursor"])
  const registration = { id: 1, hash: "0".repeat(32) }
  let stored: { readonly session: string; readonly registration: typeof registration } = {
    session: "session-a",
    registration,
  }
  let swapped = false
  const opened: string[] = []
  const oldClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "A",
  })
  const replacement = localFeedClient({
    user: SWAP_OWNER,
    groupId: SWAP_GROUP,
    privateId: SWAP_PRIVATE,
    prefix: "B",
  })
  const connections = createConnections({
    sessions: async () => stored,
    open: async (_registration, session) => {
      opened.push(session ?? "missing")
      return session === "session-a" ? oldClient.client : replacement.client
    },
  })
  const raced: Connections = {
    ...connections,
    async bind(alias, signal, action) {
      const result = await connections.bind(alias, signal, action)
      if (!swapped) {
        swapped = true
        stored = { session: "session-b", registration }
      }
      return result
    },
  }
  const adapter = createAdapter(raced)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    const first = answerOf(
      await run(runtime, "saved_list", { account: "work", cursor, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    assert.equal(swapped, true)
    assert.equal((first["events"] as readonly unknown[]).length, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(opened, ["session-a"], "the successful read never opens the replacement for its watch")
    assert.equal(oldClient.calls.includes("getHistory"), true)
    assert.equal(oldClient.calls.includes("startUpdatesLoop"), false)
    assert.deepEqual(replacement.calls, [], "no replacement request or watch starts after the swap")
    oldClient.emit()
    replacement.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(3000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 0)

    const fresh = answerOf(
      await run(runtime, "saved_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    assert.equal((fresh["events"] as readonly unknown[]).length, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.deepEqual(opened, ["session-a", "session-b"])
    assert.equal(replacement.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    replacement.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(2000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 3, "a fresh successful replacement read starts a valid watch")
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("messages while the stored session is unreadable emit nothing and a later fresh read starts a valid watch", async () => {
  const registration = { id: 1, hash: "0".repeat(32) }
  let unreadable = false
  let opens = 0
  let ended = 0
  const firstClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "First",
  })
  const recoveredClient = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "Recovered",
  })
  const connections = createConnections({
    sessions: async () => {
      if (unreadable) throw new Error("local store offline")
      return { session: "session-old", registration }
    },
    ended: () => {
      ended += 1
    },
    open: async () => {
      opens += 1
      return opens === 1 ? firstClient.client : recoveredClient.client
    },
  })
  const adapter = createAdapter(connections)
  const timing = manualTiming()
  const nudges = createNudges(timing.timing)
  const { bus, emitted } = recordingBus()
  nudges.bindBus(bus)
  const runtime = runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW })
  try {
    await run(runtime, "saved_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges })
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(firstClient.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    firstClient.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(timing.pending(), 3, "a valid note queues its three changed timers")

    unreadable = true
    firstClient.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(3000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 0, "a note and queued timers while unreadable emit nothing")
    assert.equal(timing.pending(), 0)
    assert.equal(firstClient.calls.includes("stopUpdatesLoop"), true)
    assert.equal(ended, 0)

    unreadable = false
    const recovered = answerOf(
      await run(runtime, "saved_list", { account: "work", since: SWAP_SINCE, limit: 1 }, "work", { ok: true, agents: [] }, { nudges }),
    )
    assert.equal((recovered["events"] as readonly unknown[]).length, 1)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(recoveredClient.calls.filter((call) => call === "startUpdatesLoop").length, 1)
    recoveredClient.emit()
    await new Promise<void>((resolve) => setImmediate(resolve))
    timing.tick(2000)
    await new Promise<void>((resolve) => setImmediate(resolve))
    assert.equal(emitted.length, 3, "the fresh successful read starts a valid watch")
    assert.equal(ended, 0)
  } finally {
    nudges.dispose()
    await connections.dispose()
  }
})

test("events_list self chat history peer-not-found refuses safely in chat-only and mixed scopes", async () => {
  const registration = { id: 1, hash: "0".repeat(32) }
  const client = localFeedClient({
    user: WORK_USER,
    groupId: SWAP_GROUP,
    privateId: "2100101",
    prefix: "Self",
    selfChat: true,
    historyError: (peer) =>
      peer === Number(WORK_USER.id) ? new MtPeerNotFoundError("missing fixture history") : undefined,
  })
  const connections = createConnections({
    sessions: async () => ({ session: "self-session", registration }),
    open: async () => client.client,
  })
  const adapter = createAdapter(connections)
  const runtime = runtimeFor(
    { accounts: { work: {} } },
    {
      provider: adapter,
      now: () => FIXED_NOW,
      eventsChats: [WORK_USER.id],
      eventsFolders: ["1"],
    },
  )
  try {
    for (const scope of [{ chats: [WORK_USER.id] }, { chats: [WORK_USER.id], folders: ["1"] }]) {
      const beforeHistory = client.calls.filter((call) => call === "getHistory").length
      const refused = await refusal(() =>
        run(runtime, "events_list", { account: "work", scope, since: SWAP_SINCE, limit: 1 }, "work", {
          ok: true,
          agents: [],
        }),
      )
      assert.equal(refused.code, "INPUT_INVALID", JSON.stringify(scope))
      assert.match(refused.message, /Saved Messages chat could not be read/, JSON.stringify(scope))
      assert.equal(refused.message.includes(WORK_USER.id), false, JSON.stringify(scope))
      assert.ok(
        client.calls.filter((call) => call === "getHistory").length > beforeHistory,
        `${JSON.stringify(scope)} reads history`,
      )
    }
  } finally {
    await connections.dispose()
  }
})

test("session swap during an intermediate await refuses before the next client method on all six routes", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Old")
  const methods: ReadonlyArray<{
    readonly method: "events_list" | "direct_list" | "mentions_list" | "saved_list"
    readonly input: Readonly<Record<string, unknown>>
    readonly swapOn: string
    readonly nextCall: string
  }> = [
    { method: "events_list", input: { scope: { chats: [SWAP_GROUP] } }, swapOn: "resolvePeer", nextCall: "getHistory" },
    { method: "events_list", input: {}, swapOn: "resolvePeer", nextCall: "getHistory" },
    { method: "events_list", input: { scope: { folders: ["1"] } }, swapOn: "resolvePeer", nextCall: "getHistory" },
    { method: "direct_list", input: {}, swapOn: "resolvePeer", nextCall: "getHistory" },
    { method: "mentions_list", input: {}, swapOn: "iterDialogs", nextCall: "searchMessages" },
    { method: "saved_list", input: {}, swapOn: "resolvePeer", nextCall: "getHistory" },
  ]
  for (const { method, input, swapOn, nextCall } of methods) {
    const oldFake = fakeTelegram({ data: { work: oldData } })
    const oldPage = answerOf(
      await run(runtimeFor(undefined, { provider: oldFake, now: () => FIXED_NOW }), method, {
        account: "work",
        ...input,
        since: SWAP_SINCE,
        limit: 1,
      }, "work"),
    )
    const cursor = String(oldPage["cursor"])
    const registration = { id: 1, hash: "0".repeat(32) }
    let stored: { readonly session: string; readonly registration: typeof registration } = {
      session: "swap-session-old",
      registration,
    }
    const oldClient = localFeedClient({
      user: WORK_USER,
      groupId: SWAP_GROUP,
      privateId: "2100101",
      prefix: "Old",
      onDispatch: (called) => {
        if (called === swapOn) stored = { session: "swap-session-new", registration }
      },
    })
    const newClient = localFeedClient({
      user: SWAP_OWNER,
      groupId: SWAP_GROUP,
      privateId: SWAP_PRIVATE,
      prefix: "Replacement",
    })
    const opened: string[] = []
    const connections = createConnections({
      sessions: async () => stored,
      open: async (_registration, session) => {
        opened.push(session ?? "missing")
        return session === "swap-session-old" ? oldClient.client : newClient.client
      },
    })
    const nudges = createNudges()
    try {
      const adapter = createAdapter(connections)
      const refused = await refusal(() =>
        run(runtimeFor(undefined, { provider: adapter, now: () => FIXED_NOW }), method, {
          account: "work",
          ...input,
          cursor,
          limit: 1,
        }, "work", { ok: true, agents: [] }, { nudges }),
      )
      await new Promise<void>((resolve) => setImmediate(resolve))
      assert.equal(refused.code, "ACCOUNT_MISMATCH", method)
      assert.equal(oldClient.calls.includes(swapOn), true, `${method} reached ${swapOn}`)
      assert.equal(oldClient.calls.includes(nextCall), false, `${method} did not dispatch ${nextCall} on the old client`)
      assert.deepEqual(newClient.calls, [], `${method} made no replacement request`)
      assert.deepEqual(opened, ["swap-session-old"], `${method} opened no replacement session`)
    } finally {
      nudges.dispose()
      await connections.dispose()
    }
  }
})

test("registered feed cursors refuse source substitution and unbound legacy cursors without provider calls", async () => {
  const oldData = swapAccountData(WORK_USER, { group: 1, direct: 1, saved: 1 }, T0, "Legacy")
  const legacy: ReadonlyArray<{
    readonly method: "events_list" | "direct_list" | "mentions_list" | "saved_list"
    readonly source: string
    readonly input: Readonly<Record<string, unknown>>
    readonly state: Readonly<Record<string, unknown>>
    readonly scope?: Readonly<Record<string, string | readonly string[]>>
  }> = [
    {
      method: "events_list",
      source: "chats",
      input: { scope: { chats: [SWAP_GROUP] } },
      scope: { chats: [SWAP_GROUP] },
      state: { t: T0, c: { [SWAP_GROUP]: 1 } },
    },
    {
      method: "direct_list",
      source: "direct",
      input: {},
      state: { t: T0, c: "2100101", i: 1 },
    },
    {
      method: "mentions_list",
      source: "mentions",
      input: {},
      state: { t: T0, c: SWAP_GROUP, i: 2 },
    },
    {
      method: "saved_list",
      source: "saved",
      input: {},
      state: { t: T0, c: WORK_USER.id, i: 1 },
    },
  ]
  for (const entry of legacy) {
    const cursor = encodeBoundCursor(
      { plugin: "telegram", source: entry.source, account: "work", ...(entry.scope === undefined ? {} : { scope: entry.scope }) },
      entry.state,
    )
    const freshFake = fakeTelegram({ data: { work: oldData } })
    await withPlugin(freshFake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const refused = await refusal(() =>
        plugin.call(entry.method, { account: "work", ...entry.input, cursor, limit: 1 }),
      )
      assert.equal(refused.code, "CURSOR_INVALID", entry.method)
      assert.match(refused.message, /owner binding/i, entry.method)
      assert.equal(refused.message.includes(WORK_USER.id), false, entry.method)
      assert.deepEqual(freshFake.calls, [], `${entry.method} legacy cursor makes no provider call`)
      assert.equal(plugin.emitted.some((event) => event.event === "changed"), false, entry.method)
    })
  }

  const sourceFake = fakeTelegram({ data: { work: oldData } })
  let eventsCursor = ""
  await withPlugin(sourceFake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
    const page = answerOf(
      await plugin.call("events_list", { account: "work", scope: { chats: [SWAP_GROUP] }, since: SWAP_SINCE, limit: 1 }),
    )
    eventsCursor = String(page["cursor"])
  })
  for (const method of ["direct_list", "mentions_list", "saved_list"] as const) {
    const freshFake = fakeTelegram({ data: { work: oldData } })
    await withPlugin(freshFake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const refused = await refusal(() =>
        plugin.call(method, { account: "work", cursor: eventsCursor, limit: 1 }),
      )
      assert.equal(refused.code, "CURSOR_INVALID", method)
      assert.deepEqual(freshFake.calls, [], `${method} source substitution makes no provider call`)
      assert.equal(plugin.emitted.some((event) => event.event === "changed"), false, method)
    })
  }
})
