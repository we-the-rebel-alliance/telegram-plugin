/**
 * Privacy filtering for `events_list`, truthful `file_read` copy, message previews (`changes[0]` and link cards),
 * and option validation.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { manifest } from "../../src/manifest.ts"
import { fileReadHandler } from "../../src/handlers/file-read.ts"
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

test("eventsOptionsOf validates eventsChats and eventsFolders strictly", () => {
  assert.deepEqual(eventsOptionsOf({}), { eventsChats: [], eventsFolders: [] })
  assert.deepEqual(eventsOptionsOf({ eventsChats: [" 123 "], eventsFolders: ["1"] }), {
    eventsChats: ["123"],
    eventsFolders: ["1"],
  })
  assert.throws(() => eventsOptionsOf({ eventsChats: "123" }), /OPTIONS_INVALID/)
  assert.throws(() => eventsOptionsOf({ eventsChats: [""] }), /OPTIONS_INVALID/)
  assert.throws(() => eventsOptionsOf({ eventsFolders: [1] }), /OPTIONS_INVALID/)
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
  assert.ok(chatPage.refused?.some((entry) => entry.external_id === "private-chats" && entry.reason === "owner" && /2 private chats or groups left out; direct_list/.test(entry.detail ?? "")))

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
  assert.ok(folderPage.refused?.some((entry) => entry.external_id === "private-chats" && entry.reason === "owner" && /2 private chats or groups left out; direct_list/.test(entry.detail ?? "")))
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
  assert.ok(chatPage.refused?.some((entry) => entry.external_id === "private-chats" && /1 private chat or group left out; direct_list/.test(entry.detail ?? "")))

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

test("file_read description says it asks before fetching, and the private reads ask", () => {
  const description = fileReadHandler(runtimeFor(undefined, { provider: fakeTelegram() })).description
  assert.match(description, /Asks before fetching/)
  assert.doesNotMatch(description, /Denied until a rule allows it/)
  assert.equal(manifest.methods.events_list?.effect, undefined)
  for (const name of ["chat_read", "search", "thread_read", "scheduled_list", "poll_read"] as const) {
    assert.equal(manifest.methods[name]?.effect, "ask", name)
  }
  assert.equal(manifest.methods.commit_invite?.class, "share")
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
