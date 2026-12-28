/**
 * Privacy filtering for `events_list`, truthful `file_read` copy, message previews (`changes[0]` and link cards),
 * and option validation.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { manifest } from "../../src/manifest.ts"
import { PAGE_ENVELOPE_RESERVE, fitPageItems, messageEvent, screenedText, screenMessageEvents } from "../../src/handlers/events.ts"
import { fileReadHandler } from "../../src/handlers/file-read.ts"
import { messageOf } from "../../src/handlers/messages.ts"
import { LINK_PREVIEW_LINE, eventsOptionsOf, hasLink, isPublicOrChannel, messageChangeLines } from "../../src/handlers/shared.ts"
import type { TelegramChat, TelegramMessage, TelegramPort } from "../../src/provider/port.ts"
import { fakeTelegram, PERSONAL, PERSONAL_USER } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

const NOW = Date.parse("2026-11-21T09:00:00Z")
const SINCE = "2026-11-18T00:00:00Z"

const PRIVATE_USER: TelegramChat = {
  id: "5001",
  kind: "user",
  title: "Private Person",
  username: "public_handle_still_private_dm",
  unread: 0,
  mentions: 0,
}
const PRIVATE_GROUP: TelegramChat = {
  id: "-5002",
  kind: "supergroup",
  title: "Secret Team",
  unread: 0,
  mentions: 0,
  members: 5,
}
const PUBLIC_GROUP: TelegramChat = {
  id: "-5003",
  kind: "supergroup",
  title: "Public Forum",
  username: "public_forum",
  unread: 0,
  mentions: 0,
  members: 50,
}
const BROADCAST_CHANNEL: TelegramChat = {
  id: "-1000000500000004",
  kind: "channel",
  title: "Announcements",
  unread: 0,
  mentions: 0,
  members: 100,
}

function makeMsg(chatId: string, id: number, text: string): TelegramMessage {
  return {
    chatId,
    id,
    date: Math.floor(Date.parse("2026-11-19T10:00:00Z") / 1000),
    out: false,
    from: { id: "9001", name: "Sender" },
    text,
    mentioned: false,
    files: [],
  }
}

function makeFixturePort() {
  const newerCalls: string[] = []
  const base = fakeTelegram({
    data: {
      personal: {
        ...PERSONAL,
        chats: [PRIVATE_USER, PRIVATE_GROUP, PUBLIC_GROUP, BROADCAST_CHANNEL],
        folders: [
          { id: 1, title: "Mixed" },
          { id: 2, title: "Allowed" },
        ],
        messages: {
          [PRIVATE_USER.id]: [makeMsg(PRIVATE_USER.id, 1, "private dm secret")],
          [PRIVATE_GROUP.id]: [makeMsg(PRIVATE_GROUP.id, 1, "private group secret")],
          [PUBLIC_GROUP.id]: [makeMsg(PUBLIC_GROUP.id, 1, "public group hello")],
          [BROADCAST_CHANNEL.id]: [makeMsg(BROADCAST_CHANNEL.id, 1, "channel broadcast hello")],
        },
      },
    },
  })
  const port: TelegramPort = {
    ...base,
    async folderChats(_alias, request) {
      if (request.folder === 1) return [PRIVATE_USER, PRIVATE_GROUP, PUBLIC_GROUP, BROADCAST_CHANNEL]
      if (request.folder === 2) return [PRIVATE_USER, PRIVATE_GROUP]
      return undefined
    },
    async newer(alias, request, signal) {
      newerCalls.push(request.chat)
      return base.newer(alias, request, signal)
    },
  }
  return { port, newerCalls }
}

test("eventsOptionsOf validates eventsChats, eventsFolders, and eventsExcludeChats strictly", () => {
  assert.deepEqual(eventsOptionsOf({}), { eventsChats: [], eventsFolders: [], eventsExcludeChats: [] })
  assert.deepEqual(eventsOptionsOf({ eventsChats: [" 123 "], eventsFolders: ["1"], eventsExcludeChats: [" -100456 "] }), {
    eventsChats: ["123"],
    eventsFolders: ["1"],
    eventsExcludeChats: ["-100456"],
  })
  assert.throws(() => eventsOptionsOf({ eventsChats: "123" }), /OPTIONS_INVALID/)
  assert.throws(() => eventsOptionsOf({ eventsChats: [""] }), /OPTIONS_INVALID/)
  assert.throws(() => eventsOptionsOf({ eventsFolders: [1] }), /OPTIONS_INVALID/)
  assert.throws(() => eventsOptionsOf({ eventsExcludeChats: "123" }), /OPTIONS_INVALID/)
  assert.throws(() => eventsOptionsOf({ eventsExcludeChats: ["   "] }), /OPTIONS_INVALID/)
})

test("isPublicOrChannel allows channels and groups with usernames, never DMs or private groups", () => {
  assert.equal(isPublicOrChannel(PRIVATE_USER), false)
  assert.equal(isPublicOrChannel({ ...PRIVATE_USER, kind: "bot" }), false)
  assert.equal(isPublicOrChannel({ ...PRIVATE_USER, kind: "self" }), false)
  assert.equal(isPublicOrChannel(PRIVATE_GROUP), false)
  assert.equal(isPublicOrChannel(PUBLIC_GROUP), true)
  assert.equal(isPublicOrChannel(BROADCAST_CHANNEL), true)
})

test("events_list leaves out private chats and private groups by default and names direct_list in refused", async () => {
  const { port, newerCalls } = makeFixturePort()
  const runtime = runtimeFor(undefined, { provider: port, now: () => NOW })

  // Explicit scope.chats without eventsChats reads only public group and channel.
  const chatPage = (await run(
    runtime,
    "events_list",
    { scope: { chats: [PRIVATE_USER.id, PRIVATE_GROUP.id, PUBLIC_GROUP.id, BROADCAST_CHANNEL.id] }, since: SINCE, limit: 100 },
    "personal",
  )) as { readonly events: readonly { readonly text?: string }[]; readonly refused?: readonly { readonly external_id: string; readonly reason: string; readonly detail?: string }[] }
  assert.deepEqual(newerCalls.sort(), [BROADCAST_CHANNEL.id, PUBLIC_GROUP.id].sort())
  assert.deepEqual(
    chatPage.events.map((event) => event.text).sort(),
    ["channel broadcast hello", "public group hello"],
  )
  assert.ok(chatPage.refused?.some((entry) => entry.external_id === "private-chats" && entry.reason === "owner" && /2 private chats or groups left out; use direct_list/.test(entry.detail ?? "")))

  // Folder scope without eventsFolders reads only public group and channel.
  newerCalls.length = 0
  const folderPage = (await run(
    runtime,
    "events_list",
    { scope: { folders: ["1"] }, since: SINCE, limit: 100 },
    "personal",
  )) as { readonly events: readonly { readonly text?: string }[]; readonly refused?: readonly { readonly external_id: string; readonly reason: string; readonly detail?: string }[] }
  assert.deepEqual(newerCalls.sort(), [BROADCAST_CHANNEL.id, PUBLIC_GROUP.id].sort())
  assert.deepEqual(
    folderPage.events.map((event) => event.text).sort(),
    ["channel broadcast hello", "public group hello"],
  )
  assert.ok(folderPage.refused?.some((entry) => entry.external_id === "private-chats" && entry.reason === "owner" && /2 private chats or groups left out; use direct_list/.test(entry.detail ?? "")))
})

test("events_list reads private chats and groups named in eventsChats or eventsFolders", async () => {
  const { port } = makeFixturePort()
  const chatRuntime = runtimeFor(undefined, { provider: port, now: () => NOW, eventsChats: [`personal/${PRIVATE_USER.id}`] })
  const chatPage = (await run(
    chatRuntime,
    "events_list",
    { scope: { chats: [PRIVATE_USER.id, PRIVATE_GROUP.id] }, since: SINCE, limit: 100 },
    "personal",
  )) as { readonly events: readonly { readonly text?: string }[]; readonly refused?: readonly { readonly external_id: string; readonly detail?: string }[] }
  assert.deepEqual(chatPage.events.map((event) => event.text), ["private dm secret"])
  assert.ok(chatPage.refused?.some((entry) => entry.external_id === "private-chats" && /1 private chat or group left out; use direct_list/.test(entry.detail ?? "")))

  const folderRuntime = runtimeFor(undefined, { provider: port, now: () => NOW, eventsFolders: ["personal/2"] })
  const folderPage = (await run(
    folderRuntime,
    "events_list",
    { scope: { folders: ["2"] }, since: SINCE, limit: 100 },
    "personal",
  )) as { readonly events: readonly { readonly text?: string }[]; readonly refused?: readonly unknown[] }
  assert.deepEqual(
    folderPage.events.map((event) => event.text).sort(),
    ["private dm secret", "private group secret"],
  )
  assert.equal(folderPage.refused, undefined)
})

test("message previews split long text into up to 4 changes entries of at most 500 chars and warn on links", async () => {
  assert.equal(hasLink("no link here"), false)
  assert.equal(hasLink("see https://example.test/page"), true)
  const longLines = messageChangeLines("Send to Team (group, 4 members)", "x".repeat(3000))
  assert.equal(longLines.length, 4)
  for (const line of longLines) {
    assert.ok(line.length >= 1 && line.length <= 500, `line length ${line.length} exceeds 500`)
  }
  assert.ok(longLines[0]?.startsWith("Send to Team (group, 4 members) (3000 chars): "))
  assert.match(longLines[3] ?? "", /… and \d+ more characters$/)

  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const preview = (await run(
    runtime,
    "plan_send",
    { to: "-4000303", text: "Check https://example.test/spec" },
    "personal",
  )) as { readonly changes: readonly string[] }
  assert.ok(preview.changes[0]?.startsWith("Send to Project Alpha (group, 3 members) ("))
  assert.ok(preview.changes[0]?.includes("https://example.test/spec"))
  assert.ok(preview.changes.includes(LINK_PREVIEW_LINE))
  assert.equal(PERSONAL_USER.id, "1000001")
})

test("file_read description says it asks before fetching, and pure reads run without asking", () => {
  const description = fileReadHandler(runtimeFor(undefined, { provider: fakeTelegram() })).description
  assert.match(description, /Asks before fetching/)
  assert.doesNotMatch(description, /Denied until a rule allows it/)
  assert.equal(manifest.methods.events_list?.effect, undefined)
  for (const name of ["chat_read", "search", "thread_read", "scheduled_list", "poll_read", "direct_list", "mentions_list"] as const) {
    assert.equal(manifest.methods[name]?.effect, undefined, name)
  }
  assert.equal(manifest.methods.file_read?.effect, "ask")
  assert.equal(manifest.methods.commit_invite?.class, "share")
  assert.equal(manifest.actions.find((action) => action.id === "telegram.react")?.appliesTo?.events?.[0]?.promptField, "emoji")
})

test("a folder or chat named for one account opens nothing in another, and an id alone needs a single account", async () => {
  const { port, newerCalls } = makeFixturePort()
  for (const options of [{ eventsFolders: ["work/2"] }, { eventsFolders: ["2"] }, { eventsChats: [PRIVATE_USER.id, `work/${PRIVATE_USER.id}`] }]) {
    const runtime = runtimeFor(undefined, { provider: port, now: () => NOW, ...options })
    const page = (await run(runtime, "events_list", { scope: { folders: ["2"] }, since: SINCE }, "personal")) as { readonly events: readonly unknown[] }
    assert.deepEqual(page.events, [])
  }
  assert.deepEqual(newerCalls, [])
  const single = runtimeFor({ accounts: { personal: {} } }, { provider: port, now: () => NOW, eventsFolders: ["2"] })
  const page = (await run(single, "events_list", { scope: { folders: ["2"] }, since: SINCE }, "personal")) as { readonly events: readonly unknown[] }
  assert.equal(page.events.length, 2)
})

test("a channel's direct messages are private for events_list", () => {
  assert.equal(isPublicOrChannel({ ...BROADCAST_CHANNEL, restricted: true }), false)
})

test("secret screening catches raw, NUL-split, and past-4096 secrets and fitPageItems enforces strict byte budgets", () => {
  const token = ["ghp", "A".repeat(36)].join("_")
  const split = `${"x".repeat(4200)} ${token.slice(0, 6)}\u0000${token.slice(6)}`
  assert.match(screenedText(token), /^\[redacted: possible /)
  assert.match(screenedText(split), /^\[redacted: possible /)
  assert.equal(screenedText("ordinary hello"), "ordinary hello")

  const msg: TelegramMessage = {
    id: 42,
    chatId: BROADCAST_CHANNEL.id,
    date: Math.floor(NOW / 1000) - 60,
    out: false,
    text: split,
    files: [],
    mentioned: false,
  }
  assert.match(String(messageOf(msg)["text"]), /^\[redacted: possible /)

  const ev = messageEvent("chats", "personal", msg, true, BROADCAST_CHANNEL)
  const screened = screenMessageEvents([{ message: msg, event: ev }])
  assert.equal(screened.events.length, 0)
  assert.equal(screened.refused.length, 1)

  // Short (<= 4096) message with NUL word boundary must still be caught on raw text before makeEvent strips NULs.
  const awsBoundary = `${["AKIA", "1234567890ABCDEF"].join("")}\u0000x`
  const awsMsg: TelegramMessage = { ...msg, id: 46, text: awsBoundary }
  const awsEv = messageEvent("chats", "personal", awsMsg, true, BROADCAST_CHANNEL)
  const awsScreened = screenMessageEvents([{ message: awsMsg, event: awsEv }])
  assert.equal(awsScreened.events.length, 0)
  assert.equal(awsScreened.refused.length, 1)

  // Refused entries are capped at EVENT_LIMITS.refused (500) including extraRefused.
  const manyRefused = Array.from({ length: 505 }, (_, i) => {
    const m: TelegramMessage = { ...msg, id: 1000 + i, text: token }
    const e = messageEvent("chats", "personal", m, true, BROADCAST_CHANNEL)
    return { message: m, event: e }
  })
  const manyScreened = screenMessageEvents(manyRefused)
  const cappedRefused = fitPageItems(manyRefused, manyScreened.refusedById, 500, 65536, "events_list", [
    { external_id: "private-chats", reason: "owner", detail: "1 left out" },
  ])
  assert.equal(cappedRefused.refused.length, 499)
  assert.equal(cappedRefused.consumed, 499)

  const bigMsg: TelegramMessage = { ...msg, id: 43, text: "y".repeat(4000) }
  const bigEv = messageEvent("chats", "personal", bigMsg, true, BROADCAST_CHANNEL)
  assert.throws(
    () => fitPageItems([{ event: bigEv }], new Map(), 10, 200, "events_list"),
    (error: unknown) => error instanceof SourceError && error.code === "TOO_LARGE",
  )

  const smallMsg: TelegramMessage = { ...msg, id: 44, text: "hi" }
  const smallEv = messageEvent("chats", "personal", smallMsg, true, BROADCAST_CHANNEL)
  const extraRefused = [{ external_id: "pad:1", reason: "secret" as const, detail: "d".repeat(500) }]
  const smallBytes = Buffer.byteLength(JSON.stringify({ events: [smallEv], refused: [] }), "utf8")
  assert.throws(
    () => fitPageItems([{ event: smallEv }], new Map(), 10, smallBytes + 50, "events_list", extraRefused, Number.POSITIVE_INFINITY, 0),
    (error: unknown) => error instanceof SourceError && error.code === "TOO_LARGE",
  )

  // Trailing refused item is not consumed once events.length reaches limit.
  const secretMsg: TelegramMessage = { ...msg, id: 45, text: token }
  const secretEv = messageEvent("chats", "personal", secretMsg, true, BROADCAST_CHANNEL)
  const screenedPair = screenMessageEvents([
    { message: smallMsg, event: smallEv },
    { message: secretMsg, event: secretEv },
  ])
  const capped = fitPageItems(
    [{ event: smallEv }, { event: secretEv }],
    screenedPair.refusedById,
    1,
    65536,
    "events_list",
  )
  assert.equal(capped.events.length, 1)
  assert.equal(capped.refused.length, 0)
  assert.equal(capped.consumed, 1)

  // Default envelope headroom leaves space for eventsListResult wrapper fields under 65536 bytes.
  assert.throws(
    () => fitPageItems([{ event: smallEv }], new Map(), 1, smallBytes + PAGE_ENVELOPE_RESERVE - 10, "events_list"),
    (error: unknown) => error instanceof SourceError && error.code === "TOO_LARGE",
  )
})

test("poll_read, scheduled_list, and full events_list pages redact secrets and stay under 65536 bytes", async () => {
  const token = ["ghp", "B".repeat(36)].join("_")
  const split = `${token.slice(0, 6)}\u0000${token.slice(6)}`
  const port = fakeTelegram()
  const baseScheduled = port.scheduled
  port.scheduled = async (account, input, signal) => {
    if (input.chat === BROADCAST_CHANNEL.id) {
      return [{ id: 99, chatId: BROADCAST_CHANNEL.id, sendAt: Math.floor(NOW / 1000) + 600, out: true, text: split, files: [] }]
    }
    return baseScheduled(account, input, signal)
  }
  const basePoll = port.poll
  port.poll = async (account, input, signal) => {
    if (input.chat === BROADCAST_CHANNEL.id) {
      return {
        question: split,
        options: [{ text: token, voters: 1 }],
        totalVoters: 1,
        closed: false,
        multiple: false,
        anonymous: true,
        quiz: false,
      }
    }
    return basePoll(account, input, signal)
  }
  const baseChat = port.chat
  port.chat = async (account, target, signal) =>
    "id" in target && target.id === BROADCAST_CHANNEL.id ? BROADCAST_CHANNEL : baseChat(account, target, signal)
  const baseChats = port.chats
  port.chats = async (account, input, signal) => {
    const listed = await baseChats(account, input, signal)
    return {
      ...listed,
      chats: [BROADCAST_CHANNEL, ...listed.chats],
    }
  }
  const baseMessage = port.message
  port.message = async (account, input, signal) => {
    if (input.chat === BROADCAST_CHANNEL.id) {
      return { id: input.id, chatId: BROADCAST_CHANNEL.id, date: Math.floor(NOW / 1000) - 60, out: false, text: "", files: [], mentioned: false }
    }
    return baseMessage(account, input, signal)
  }
  const baseNewer = port.newer
  port.newer = async (account, input, signal) => {
    if (input.chat === BROADCAST_CHANNEL.id) {
      return Array.from({ length: 40 }, (_, index) => ({
        id: index + 1,
        chatId: BROADCAST_CHANNEL.id,
        date: Math.floor(NOW / 1000) - 1000 + index,
        out: false,
        text: `Message ${index} ${"a".repeat(2500)}`,
        files: [],
        mentioned: false,
      }))
    }
    return baseNewer(account, input, signal)
  }
  const runtime = runtimeFor(undefined, { provider: port, now: () => NOW })
  const schedOut = (await run(runtime, "scheduled_list", { chat: BROADCAST_CHANNEL.id }, "personal")) as {
    readonly scheduled: readonly { readonly text?: string }[]
  }
  assert.match(String(schedOut.scheduled.at(-1)?.text), /^\[redacted: possible /)
  const pollOut = (await run(runtime, "poll_read", { chat: BROADCAST_CHANNEL.id, message: 1 }, "personal")) as {
    readonly question: string
    readonly options: readonly { readonly text: string }[]
  }
  assert.match(pollOut.question, /^\[redacted: possible /)
  assert.match(pollOut.options[0]?.text ?? "", /^\[redacted: possible /)

  const page = await run(runtime, "events_list", { scope: { chats: [BROADCAST_CHANNEL.id] }, since: SINCE, limit: 40 }, "personal")
  const totalBytes = Buffer.byteLength(JSON.stringify(page), "utf8")
  assert.ok(totalBytes <= 65536, `full events_list page exceeded 65536 bytes: ${totalBytes}`)
})

test("events_list without a scope reads unarchived, unmuted non-direct chats including private groups", async () => {
  const activeTime = Math.floor(Date.parse("2026-11-19T10:00:00Z") / 1000)
  const chats: TelegramChat[] = [
    { ...PRIVATE_USER, lastMessageAt: activeTime },
    { id: "5009", kind: "bot", title: "Helper Bot", unread: 0, mentions: 0, lastMessageAt: activeTime },
    { id: "1000001", kind: "self", title: "Saved Messages", unread: 0, mentions: 0, lastMessageAt: activeTime },
    { ...BROADCAST_CHANNEL, id: "-1000000500000010", title: "Channel DM", restricted: true, lastMessageAt: activeTime },
    { ...PRIVATE_GROUP, lastMessageAt: activeTime },
    { id: "-5004", kind: "group", title: "Family Group", unread: 0, mentions: 0, lastMessageAt: activeTime },
    { ...PUBLIC_GROUP, lastMessageAt: activeTime },
    { ...BROADCAST_CHANNEL, lastMessageAt: activeTime },
    { id: "-5005", kind: "supergroup", title: "Archived Group", archived: true, unread: 0, mentions: 0, lastMessageAt: activeTime },
    { id: "-5006", kind: "supergroup", title: "Muted Group", muted: true, unread: 0, mentions: 0, lastMessageAt: activeTime },
    { id: "-5007", kind: "supergroup", title: "Excluded Group", unread: 0, mentions: 0, lastMessageAt: activeTime },
    { id: "-5008", kind: "supergroup", title: "Empty Group", unread: 0, mentions: 0 },
  ]
  const messages: Record<string, readonly TelegramMessage[]> = Object.fromEntries(
    chats.map((chat) => [chat.id, chat.id === "-5008" ? [] : [makeMsg(chat.id, 1, `msg:${chat.title}`)]]),
  )
  const newerCalls: string[] = []
  const base = fakeTelegram({ data: { personal: { ...PERSONAL, chats, messages } } })
  const port: TelegramPort = {
    ...base,
    async newer(alias, request, signal) {
      newerCalls.push(request.chat)
      return base.newer(alias, request, signal)
    },
  }
  const runtime = runtimeFor(undefined, { provider: port, now: () => NOW, eventsExcludeChats: ["personal/-5007"] })
  const page = (await run(runtime, "events_list", { since: SINCE, limit: 100 }, "personal")) as {
    readonly events: readonly { readonly text?: string }[]
    readonly cursor: string
    readonly more: boolean
  }
  assert.deepEqual(
    page.events.map((event) => event.text).sort(),
    ["msg:Announcements", "msg:Family Group", "msg:Public Forum", "msg:Secret Team"],
  )
  assert.deepEqual(newerCalls.sort(), [BROADCAST_CHANNEL.id, PRIVATE_GROUP.id, PUBLIC_GROUP.id, "-5004"].sort())

  // Cursor continues in a fresh runtime with zero duplicates.
  const fresh = runtimeFor(undefined, { provider: port, now: () => NOW, eventsExcludeChats: ["personal/-5007"] })
  const page2 = (await run(fresh, "events_list", { cursor: page.cursor, limit: 100 }, "personal")) as {
    readonly events: readonly unknown[]
    readonly more: boolean
  }
  assert.deepEqual(page2.events, [])
  assert.equal(page2.more, false)

  // Changing eventsExcludeChats invalidates the previous default-scope cursor.
  const changed = runtimeFor(undefined, { provider: port, now: () => NOW, eventsExcludeChats: [] })
  await assert.rejects(
    () => run(changed, "events_list", { cursor: page.cursor, limit: 100 }, "personal"),
    (error: unknown) => error instanceof SourceError && error.code === "CURSOR_INVALID",
  )

  // Single-account bare id exclusion works too.
  const single = runtimeFor({ accounts: { personal: {} } }, { provider: port, now: () => NOW, eventsExcludeChats: ["-5007"] })
  const singlePage = (await run(single, "events_list", { since: SINCE, limit: 100 }, "personal")) as {
    readonly events: readonly { readonly text?: string }[]
  }
  assert.equal(singlePage.events.some((event) => event.text === "msg:Excluded Group"), false)
  assert.equal(singlePage.events.length, 4)
})

test("events_list without a scope caps at the 50 newest active eligible chats even when dialogs are unsorted", async () => {
  const baseTime = Math.floor(Date.parse("2026-11-19T10:00:00Z") / 1000)
  // 55 private/public groups returned oldest-first (simulating pinned older dialogs ahead of newer ones).
  const chats: TelegramChat[] = Array.from({ length: 55 }, (_, i) => ({
    id: String(-6000 - i),
    kind: "supergroup" as const,
    title: `Group ${i}`,
    unread: 0,
    mentions: 0,
    lastMessageAt: baseTime + i,
  }))
  const messages: Record<string, readonly TelegramMessage[]> = Object.fromEntries(
    chats.map((chat, i) => [chat.id, [{ ...makeMsg(chat.id, 1, `g${i}`), date: baseTime + i }]]),
  )
  const newerCalls: string[] = []
  const base = fakeTelegram({ data: { personal: { ...PERSONAL, chats, messages } } })
  const port: TelegramPort = {
    ...base,
    async newer(alias, request, signal) {
      newerCalls.push(request.chat)
      return base.newer(alias, request, signal)
    },
  }
  const runtime = runtimeFor(undefined, { provider: port, now: () => NOW })
  const page = (await run(runtime, "events_list", { since: SINCE, limit: 100 }, "personal")) as {
    readonly events: readonly { readonly text?: string }[]
  }
  assert.equal(newerCalls.length, 50)
  assert.equal(page.events.length, 50)
  // Oldest 5 groups (0..4) are excluded; newest 50 (5..54) are read.
  const texts = new Set(page.events.map((event) => event.text))
  for (let i = 0; i < 5; i += 1) assert.equal(texts.has(`g${i}`), false)
  for (let i = 5; i < 55; i += 1) assert.equal(texts.has(`g${i}`), true)
})
