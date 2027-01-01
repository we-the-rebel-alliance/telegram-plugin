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
import { encodeBoundCursor } from "@we-the-rebel-alliance/plugin-contract/cursor"
import type { TelegramChat, TelegramMessage, TelegramPort, TelegramSender, TelegramUser } from "../../src/provider/port.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { fakeTelegram, WORK, WORK_USER, type FakeAccountData, type FakeArrival, type FakeTelegram } from "../support/fake.ts"
import { runtimeFor } from "../support/handlers.ts"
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

test("four feed cursors resume across overlapping pages, new arrivals and restarts without moving the selection", async () => {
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
    const finalArrival = {
      ...cursorCase.arrive,
      id: (cursorCase.arrive.id ?? 0) + 20,
      date: T0 + 5,
      text: "Final cursor arrival",
      ...(method === "mentions_list" ? { mentioned: true } : {}),
    }
    fake.arrive("work", finalArrival)
    const continued = await withPlugin(fake, { access: "all", now: () => FIXED_NOW }, async (plugin) =>
      answerOf(await plugin.call(method, { account: "work", ...cursorCase.input, cursor: lastCursor, limit: 5 })),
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
    let oldCursor = ""
    await withPlugin(oldFake, { access: "all", now: () => FIXED_NOW }, async (plugin) => {
      const page = answerOf(await plugin.call(method, { account: "work", ...input, since: SWAP_SINCE, limit: 1 }))
      const events = page["events"] as ReadonlyArray<Record<string, unknown>>
      assert.equal(events.length, 1, `${method} first owner page has one event`)
      assert.deepEqual(page["owner"], { id: `telegram:${WORK_USER.id}`, label: WORK_USER.name }, method)
      oldCursor = String(page["cursor"])
      assert.ok(oldCursor.length > 0, method)
      assert.equal(oldCursor.includes(WORK_USER.id), false, `${method} cursor hides the raw owner id`)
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
