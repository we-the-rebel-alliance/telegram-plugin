import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { SERVICE_CHAT_ID, withLoginCodeGuard } from "../../src/provider/guard.ts"
import type { TelegramMessage, TelegramPort, TelegramScheduled } from "../../src/provider/port.ts"
import { noChat, noMessage, noUser } from "../../src/provider/telegram.ts"
import { fakeTelegram, PERSONAL, PERSONAL_USER, SERVICE_TEXT, SHARED_WORD } from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

const ALIAS = "personal"

function serviceChat() {
  const found = PERSONAL.chats.find((chat) => chat.id === SERVICE_CHAT_ID)
  assert.ok(found !== undefined)
  return found
}

function serviceMessage(): TelegramMessage {
  const found = PERSONAL.messages[SERVICE_CHAT_ID]?.[0]
  assert.ok(found !== undefined)
  return found
}

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

test("without the guard the fake answers the service chat in every read", async () => {
  const fake = fakeTelegram()
  const chats = await fake.chats(ALIAS, { limit: 100 })
  assert.ok(chats.chats.some((chat) => chat.id === SERVICE_CHAT_ID))
  assert.equal((await fake.chat(ALIAS, { id: SERVICE_CHAT_ID }))?.id, SERVICE_CHAT_ID)
  assert.equal((await fake.chat(ALIAS, { username: serviceChat().username as string }))?.id, SERVICE_CHAT_ID)
  assert.equal((await fake.history(ALIAS, { chat: SERVICE_CHAT_ID, limit: 10 })).length, 1)
  assert.equal((await fake.message(ALIAS, { chat: SERVICE_CHAT_ID, id: serviceMessage().id }))?.text, SERVICE_TEXT)
  const search = await fake.search(ALIAS, { query: SHARED_WORD, limit: 100 })
  assert.ok(search.messages.some((message) => message.chatId === SERVICE_CHAT_ID))
  const mentions = await fake.mentions(ALIAS, { since: 0, limit: 100 })
  assert.ok(mentions.messages.some((message) => message.chatId === SERVICE_CHAT_ID && message.text === SERVICE_TEXT))
})

test("the guard drops the service chat from every page of chats and keeps the cursor", async () => {
  const raw = fakeTelegram()
  const rawIds: string[] = []
  let rawCursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await raw.chats(ALIAS, { limit: 2, ...(rawCursor === undefined ? {} : { offset: rawCursor }) })
    rawIds.push(...answer.chats.map((chat) => chat.id))
    rawCursor = answer.next
    if (rawCursor === undefined) break
  }
  assert.ok(rawIds.includes(SERVICE_CHAT_ID))

  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  assert.equal(withLoginCodeGuard(guarded), guarded)
  const guardedIds: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < 20; page += 1) {
    const answer = await guarded.chats(ALIAS, { limit: 2, ...(cursor === undefined ? {} : { offset: cursor }) })
    assert.equal(answer.chats.some((chat) => chat.id === SERVICE_CHAT_ID), false, `page ${page}`)
    guardedIds.push(...answer.chats.map((chat) => chat.id))
    cursor = answer.next
    if (cursor === undefined) break
  }
  assert.deepEqual(guardedIds, rawIds.filter((id) => id !== SERVICE_CHAT_ID))
})

test("the guard passes user and folders through", async () => {
  const fake = fakeTelegram()
  const guarded = withLoginCodeGuard(fake)
  assert.deepEqual(await guarded.user(ALIAS), PERSONAL_USER)
  assert.deepEqual(await guarded.folders(ALIAS), PERSONAL.folders)
  assert.deepEqual(
    fake.calls.map((call) => call.method),
    ["user", "folders"],
  )
  assert.ok(fake.calls.every((call) => call.alias === ALIAS))
})

test("the guard drops the service chat from a folder's chats and passes an unknown folder through", async () => {
  const raw = fakeTelegram()
  const rawFolder = await raw.folderChats(ALIAS, { folder: 2 })
  assert.ok(rawFolder !== undefined)
  assert.ok(rawFolder.some((chat) => chat.id === SERVICE_CHAT_ID))

  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  const guardedFolder = await guarded.folderChats(ALIAS, { folder: 2 })
  assert.ok(guardedFolder !== undefined)
  assert.equal(guardedFolder.some((chat) => chat.id === SERVICE_CHAT_ID), false)
  assert.deepEqual(
    guardedFolder.map((chat) => chat.id),
    rawFolder.filter((chat) => chat.id !== SERVICE_CHAT_ID).map((chat) => chat.id),
  )
  assert.equal(await guarded.folderChats(ALIAS, { folder: 99 }), undefined)
  assert.ok(inner.calls.some((call) => call.method === "folderChats" && call.alias === ALIAS))
})

test("the guard reads on when a full newer page drops service messages", async () => {
  const clean = PERSONAL.messages["2000101"]?.[0]
  assert.ok(clean !== undefined)
  const kai = { id: "2000101", name: "Kai Example" }
  const service = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const make = (count: number): TelegramMessage[] =>
    Array.from({ length: count }, (_, index) => ({
      ...clean,
      chatId: "2000101",
      id: index + 1,
      from: index === 1 ? service : kai,
    }))
  {
    const messages = make(4)
    const calls: Array<{ readonly limit: number; readonly afterId?: number }> = []
    const base = fakeTelegram()
    const port: TelegramPort = {
      ...base,
      async newer(_alias, input) {
        calls.push({ limit: input.limit, ...(input.afterId === undefined ? {} : { afterId: input.afterId }) })
        return messages.filter((entry) => input.afterId === undefined || entry.id > input.afterId).slice(0, input.limit)
      },
    }
    const guarded = withLoginCodeGuard(port)
    const result = await guarded.newer(ALIAS, { chat: "2000101", limit: 2 })
    assert.deepEqual(
      result.map((entry) => entry.id),
      [1, 3],
    )
    assert.deepEqual(calls, [{ limit: 2 }, { limit: 1, afterId: 2 }])
  }
  {
    const messages = make(2)
    const calls: Array<{ readonly limit: number; readonly afterId?: number }> = []
    const base = fakeTelegram()
    const port: TelegramPort = {
      ...base,
      async newer(_alias, input) {
        calls.push({ limit: input.limit, ...(input.afterId === undefined ? {} : { afterId: input.afterId }) })
        return messages.filter((entry) => input.afterId === undefined || entry.id > input.afterId).slice(0, input.limit)
      },
    }
    const guarded = withLoginCodeGuard(port)
    const result = await guarded.newer(ALIAS, { chat: "2000101", limit: 3 })
    assert.deepEqual(
      result.map((entry) => entry.id),
      [1],
    )
    assert.deepEqual(calls, [{ limit: 3 }])
  }
})

test("the guard drops hidden and pre-since visible messages from the start of a since read", async () => {
  const clean = PERSONAL.messages["2000101"]?.[0]
  assert.ok(clean !== undefined)
  const kai = { id: "2000101", name: "Kai Example" }
  const service = { id: SERVICE_CHAT_ID, name: "Service Notices" }
  const messages: TelegramMessage[] = [
    { ...clean, chatId: "2000101", id: 1, date: 100, from: service, text: "Hidden first" },
    { ...clean, chatId: "2000101", id: 2, date: 90, from: kai, text: "Older visible" },
    { ...clean, chatId: "2000101", id: 3, date: 110, from: kai, text: "Newer visible" },
    { ...clean, chatId: "2000101", id: 4, date: 80, from: kai, text: "Older after the start" },
  ]
  const calls: Array<{ readonly limit: number; readonly since?: number; readonly afterId?: number }> = []
  const base = fakeTelegram()
  const port: TelegramPort = {
    ...base,
    async newer(_alias, input) {
      calls.push({
        limit: input.limit,
        ...(input.since === undefined ? {} : { since: input.since }),
        ...(input.afterId === undefined ? {} : { afterId: input.afterId }),
      })
      const ordered = [...messages].sort((left, right) => left.id - right.id)
      let kept: readonly TelegramMessage[]
      if (input.afterId !== undefined) {
        const afterId = input.afterId
        kept = ordered.filter((entry) => entry.id > afterId)
      } else if (input.since !== undefined) {
        const since = input.since
        const start = ordered.findIndex((entry) => entry.date >= since)
        kept = start === -1 ? [] : ordered.slice(start)
      } else {
        kept = ordered
      }
      return kept.slice(0, Math.max(0, input.limit))
    },
  }
  const guarded = withLoginCodeGuard(port)
  const result = await guarded.newer(ALIAS, { chat: "2000101", limit: 2, since: 95 })
  assert.deepEqual(
    result.map((entry) => entry.id),
    [3, 4],
  )
  assert.deepEqual(calls, [
    { limit: 2, since: 95 },
    { limit: 2, afterId: 2 },
  ])
})

test("the guard drops service chat and service sender notes before the listener", async () => {
  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  const seen: Array<{ readonly chatId: string; readonly fromId?: string; readonly mentioned: boolean }> = []
  const stop = await guarded.watch(ALIAS, (note) => seen.push(note))
  try {
    inner.arrive(ALIAS, {
      chatId: SERVICE_CHAT_ID,
      text: SERVICE_TEXT,
      from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
      mentioned: true,
    })
    inner.arrive(ALIAS, {
      chatId: "2000101",
      text: "A service sender elsewhere",
      from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
      mentioned: true,
    })
    inner.arrive(ALIAS, {
      chatId: "2000101",
      text: "A fine message",
      from: { id: "2000101", name: "Kai Example" },
      mentioned: false,
    })
    assert.deepEqual(seen, [{ chatId: "2000101", fromId: "2000101", mentioned: false }])
  } finally {
    stop()
  }
})

test("the guard drops a non-canonical chat note before the listener", async () => {
  const raw = fakeTelegram()
  let wrapped: ((note: { readonly chatId: string; readonly fromId?: string; readonly mentioned: boolean }) => void) | undefined
  const port: TelegramPort = {
    ...raw,
    async watch(_alias, listener) {
      wrapped = listener
      return () => undefined
    },
  }
  const guarded = withLoginCodeGuard(port)
  const seen: Array<{ readonly chatId: string; readonly fromId?: string; readonly mentioned: boolean }> = []
  await guarded.watch(ALIAS, (note) => seen.push(note))
  assert.ok(wrapped !== undefined)
  for (const chatId of ["0777000", "0", "-0", "-02000101", "+2000101", " 2000101", "2000101 "]) {
    wrapped({ chatId, mentioned: false })
  }
  wrapped({ chatId: "2000101", fromId: "777000", mentioned: true })
  wrapped({ chatId: "2000101", fromId: "2000101", mentioned: true })
  assert.deepEqual(seen, [{ chatId: "2000101", fromId: "2000101", mentioned: true }])
})

test("the guard answers undefined for the service chat by id and by username", async () => {
  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  const before = inner.calls.length
  assert.equal(await guarded.chat(ALIAS, { id: SERVICE_CHAT_ID }), undefined)
  assert.equal(inner.calls.length, before, "the id short-circuits before the inner port")
  assert.equal(await guarded.chat(ALIAS, { username: serviceChat().username as string }), undefined)
  assert.ok(inner.calls.length > before, "the username is resolved before the drop")
})

test("the guard refuses a non-canonical chat id on send without calling the inner port", async () => {
  for (const chat of ["0777000", "0", "-0", "-0777000", "+2000101", " 2000101", "2000101 ", "2000101\n"]) {
    const inner = fakeTelegram()
    const guarded = withLoginCodeGuard(inner)
    const error = await refusalOf(() => guarded.send(ALIAS, { chat, text: "Hello" }))
    const expected = noChat(chat)
    assert.equal(error.code, "INPUT_INVALID", JSON.stringify(chat))
    assert.equal(error.what, expected.what, JSON.stringify(chat))
    assert.equal(error.next, expected.next, JSON.stringify(chat))
    assert.deepEqual(inner.calls, [], `${JSON.stringify(chat)} must not reach the inner port`)
    const filesError = await refusalOf(() =>
      guarded.sendFiles(ALIAS, { chat, caption: "Hello", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] }),
    )
    assert.equal(filesError.code, "INPUT_INVALID", JSON.stringify(chat))
    assert.equal(filesError.what, expected.what, JSON.stringify(chat))
    assert.equal(filesError.next, expected.next, JSON.stringify(chat))
    assert.deepEqual(inner.calls, [], `sendFiles ${JSON.stringify(chat)} must not reach the inner port`)
  }
})

test("the guard refuses a non-canonical chat id on edit, remove, markRead, saveDraft, react, schedule, scheduled, cancelScheduled, createPoll and invite without calling the inner port", async () => {
  for (const chat of ["0777000", "0", "-0", "-0777000", "+2000101", " 2000101", "2000101 ", "2000101\n"]) {
    for (const [name, action] of [
      ["edit", (port: TelegramPort) => port.edit(ALIAS, { chat, id: 1, text: "Hello" })],
      ["sendFiles", (port: TelegramPort) => port.sendFiles(ALIAS, { chat, caption: "Hello", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] })],
      ["remove", (port: TelegramPort) => port.remove(ALIAS, { chat, id: 1 })],
      ["markRead", (port: TelegramPort) => port.markRead(ALIAS, { chat, maxId: 1 })],
      ["saveDraft", (port: TelegramPort) => port.saveDraft(ALIAS, { chat, text: "Hello" })],
      ["react", (port: TelegramPort) => port.react(ALIAS, { chat, id: 1, emoji: "👍" })],
      ["download", (port: TelegramPort) => port.download(ALIAS, { chat, id: 1, index: 0, maxBytes: 1024 })],
      ["schedule", (port: TelegramPort) => port.schedule(ALIAS, { chat, text: "Hello", sendAt: 1_800_000_000 })],
      ["scheduled", (port: TelegramPort) => port.scheduled(ALIAS, { chat })],
      ["cancelScheduled", (port: TelegramPort) => port.cancelScheduled(ALIAS, { chat, id: 1 })],
      ["createPoll", (port: TelegramPort) => port.createPoll(ALIAS, { chat, question: "Which day?", options: ["A", "B"], multiple: false, anonymous: true })],
      ["invite", (port: TelegramPort) => port.invite(ALIAS, { chat, user: "2000101" })],
    ] as const) {
      const inner = fakeTelegram()
      const guarded = withLoginCodeGuard(inner)
      const error = await refusalOf(() => action(guarded))
      const expected = noChat(chat)
      assert.equal(error.code, "INPUT_INVALID", `${name} ${JSON.stringify(chat)}`)
      assert.equal(error.what, expected.what, `${name} ${JSON.stringify(chat)}`)
      assert.equal(error.next, expected.next, `${name} ${JSON.stringify(chat)}`)
      assert.deepEqual(inner.calls, [], `${name} ${JSON.stringify(chat)} must not reach the inner port`)
    }
  }
})

test("the guard refuses the service user and a non-canonical user id on invite without calling the inner port", async () => {
  for (const user of [SERVICE_CHAT_ID, "0777000", "0", "-2000101", "+2000101", " 2000101", "2000101 ", "2000101\n"]) {
    const inner = fakeTelegram()
    const guarded = withLoginCodeGuard(inner)
    const error = await refusalOf(() => guarded.invite(ALIAS, { chat: "-4000303", user }))
    const expected = noUser(user)
    assert.equal(error.code, "INPUT_INVALID", JSON.stringify(user))
    assert.equal(error.what, expected.what, JSON.stringify(user))
    assert.equal(error.next, expected.next, JSON.stringify(user))
    assert.deepEqual(inner.calls, [], `invite ${JSON.stringify(user)} must not reach the inner port`)
  }
  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  await guarded.poll(ALIAS, { chat: "2000101", id: 1 })
  assert.ok(inner.calls.some((call) => call.method === "poll"), "a canonical poll read reaches the inner port")
})

test("the guard refuses the service chat id exactly as it refuses an unknown chat, without calling the inner port", async () => {
  const actions: ReadonlyArray<readonly [string, (port: TelegramPort) => Promise<unknown>]> = [
    ["history", (port) => port.history(ALIAS, { chat: SERVICE_CHAT_ID, limit: 1 })],
    ["newer", (port) => port.newer(ALIAS, { chat: SERVICE_CHAT_ID, limit: 1 })],
    ["message", (port) => port.message(ALIAS, { chat: SERVICE_CHAT_ID, id: serviceMessage().id })],
    ["thread", (port) => port.thread(ALIAS, { chat: SERVICE_CHAT_ID, rootId: serviceMessage().id, limit: 1 })],
    ["search", (port) => port.search(ALIAS, { query: SHARED_WORD, chat: SERVICE_CHAT_ID, limit: 1 })],
    ["send", (port) => port.send(ALIAS, { chat: SERVICE_CHAT_ID, text: "Hello" })],
    ["sendFiles", (port) => port.sendFiles(ALIAS, { chat: SERVICE_CHAT_ID, caption: "Hello", files: [{ name: "a.txt", bytes: new Uint8Array([1]) }] })],
    ["edit", (port) => port.edit(ALIAS, { chat: SERVICE_CHAT_ID, id: 1, text: "Hello" })],
    ["remove", (port) => port.remove(ALIAS, { chat: SERVICE_CHAT_ID, id: 1 })],
    ["markRead", (port) => port.markRead(ALIAS, { chat: SERVICE_CHAT_ID, maxId: 1 })],
    ["saveDraft", (port) => port.saveDraft(ALIAS, { chat: SERVICE_CHAT_ID, text: "Hello" })],
    ["react", (port) => port.react(ALIAS, { chat: SERVICE_CHAT_ID, id: 1, emoji: "👍" })],
    ["download", (port) => port.download(ALIAS, { chat: SERVICE_CHAT_ID, id: serviceMessage().id, index: 0, maxBytes: 1024 })],
    ["schedule", (port) => port.schedule(ALIAS, { chat: SERVICE_CHAT_ID, text: "Hello", sendAt: 1_800_000_000 })],
    ["scheduled", (port) => port.scheduled(ALIAS, { chat: SERVICE_CHAT_ID })],
    ["cancelScheduled", (port) => port.cancelScheduled(ALIAS, { chat: SERVICE_CHAT_ID, id: 1 })],
    ["createPoll", (port) => port.createPoll(ALIAS, { chat: SERVICE_CHAT_ID, question: "Which day?", options: ["A", "B"], multiple: false, anonymous: true })],
    ["poll", (port) => port.poll(ALIAS, { chat: SERVICE_CHAT_ID, id: serviceMessage().id })],
    ["invite", (port) => port.invite(ALIAS, { chat: SERVICE_CHAT_ID, user: "2000101" })],
  ]
  const expected = noChat(SERVICE_CHAT_ID)
  for (const [name, action] of actions) {
    const inner = fakeTelegram()
    const guarded = withLoginCodeGuard(inner)
    const error = await refusalOf(() => action(guarded))
    assert.equal(error.code, "INPUT_INVALID", name)
    assert.equal(error.what, expected.what, name)
    assert.equal(error.next, expected.next, name)
    assert.equal(error.message, expected.message, name)
    assert.deepEqual(inner.calls, [], `${name} must not reach the inner port`)
  }
  const unknown = await refusalOf(() => fakeTelegram().history(ALIAS, { chat: "4040404", limit: 1 }))
  assert.equal(unknown.code, expected.code)
  assert.equal(unknown.next, expected.next)
  assert.match(unknown.message, /^INPUT_INVALID: no chat has the id 4040404\. Next step: Run chats_list and pass a chat id from it\.$/)
})

test("the guard drops every service message from cross-chat search and mentions", async () => {
  const raw = fakeTelegram()
  const rawSearch = await raw.search(ALIAS, { query: SHARED_WORD, limit: 100 })
  assert.ok(rawSearch.messages.some((message) => message.chatId === SERVICE_CHAT_ID))
  const rawMentions = await raw.mentions(ALIAS, { since: 0, limit: 100 })
  assert.ok(rawMentions.messages.some((message) => message.chatId === SERVICE_CHAT_ID))

  const inner = fakeTelegram()
  const guarded = withLoginCodeGuard(inner)
  const searchMessages: TelegramMessage[] = []
  let searchCursor: string | undefined
  for (let page = 0; page < 30; page += 1) {
    const answer = await guarded.search(ALIAS, { query: SHARED_WORD, limit: 1, ...(searchCursor === undefined ? {} : { offset: searchCursor }) })
    assert.equal(answer.messages.some((message) => message.chatId === SERVICE_CHAT_ID || message.from?.id === SERVICE_CHAT_ID), false)
    searchMessages.push(...answer.messages)
    searchCursor = answer.next
    if (searchCursor === undefined) break
  }
  assert.deepEqual(
    searchMessages.map((message) => `${message.chatId}:${message.id}`).sort(),
    rawSearch.messages.filter((message) => message.chatId !== SERVICE_CHAT_ID).map((message) => `${message.chatId}:${message.id}`).sort(),
  )

  const mentionMessages: TelegramMessage[] = []
  let mentionCursor: string | undefined
  for (let page = 0; page < 30; page += 1) {
    const answer = await guarded.mentions(ALIAS, { since: 0, limit: 1, ...(mentionCursor === undefined ? {} : { offset: mentionCursor }) })
    assert.equal(answer.messages.some((message) => message.chatId === SERVICE_CHAT_ID || message.from?.id === SERVICE_CHAT_ID), false)
    mentionMessages.push(...answer.messages)
    mentionCursor = answer.next
    if (mentionCursor === undefined) break
  }
  assert.deepEqual(
    mentionMessages.map((message) => `${message.chatId}:${message.id}`).sort(),
    rawMentions.messages.filter((message) => message.chatId !== SERVICE_CHAT_ID).map((message) => `${message.chatId}:${message.id}`).sort(),
  )
  assert.equal(JSON.stringify(searchMessages).includes(SERVICE_TEXT), false)
  assert.equal(JSON.stringify(mentionMessages).includes(SERVICE_TEXT), false)
})

test("the guard drops a schedule queue entry for the service chat or from the service user", async () => {
  const clean: TelegramScheduled = {
    chatId: "2000101",
    id: 1,
    sendAt: 1_800_000_200,
    out: true,
    from: { id: "2000101", name: "Kai Example" },
    text: "Clean entry.",
    files: [],
  }
  const serviceChatEntry: TelegramScheduled = {
    ...clean,
    chatId: SERVICE_CHAT_ID,
    id: 2,
    text: "Service chat entry.",
  }
  const serviceSenderEntry: TelegramScheduled = {
    ...clean,
    id: 3,
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
    text: "Service sender entry.",
  }
  const base = fakeTelegram()
  const port: TelegramPort = {
    ...base,
    async scheduled() {
      return [clean, serviceChatEntry, serviceSenderEntry]
    },
  }
  const guarded = withLoginCodeGuard(port)
  assert.deepEqual(await guarded.scheduled(ALIAS, { chat: "2000101" }), [clean])

  const runtime = runtimeFor(undefined, { provider: guarded })
  const answer = (await run(runtime, "scheduled_list", { chat: "2000101" }, "personal")) as Record<string, unknown>
  assert.deepEqual(
    (answer["scheduled"] as ReadonlyArray<Record<string, unknown>>).map((entry) => entry["id"]),
    [1],
  )
  assert.equal(JSON.stringify(answer).includes("Service"), false)
})

test("the guard refuses download for a hidden service-sender message without calling the inner download", async () => {
  const base = fakeTelegram()
  const clean = PERSONAL.messages["2000101"]?.[0]
  assert.ok(clean !== undefined)
  const hidden: TelegramMessage = {
    ...clean,
    chatId: "2000101",
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
    files: [{ kind: "document", name: "notes.txt" }],
  }
  const port: TelegramPort = {
    ...base,
    async message() {
      return hidden
    },
  }
  const guarded = withLoginCodeGuard(port)
  const error = await refusalOf(() =>
    guarded.download(ALIAS, { chat: "2000101", id: hidden.id, index: 0, maxBytes: 1024 }),
  )
  const expected = noMessage("2000101", hidden.id)
  assert.equal(error.code, expected.code)
  assert.equal(error.what, expected.what)
  assert.equal(error.next, expected.next)
  assert.equal(base.calls.filter((call) => call.method === "download").length, 0)

  const reached: string[] = []
  const visible: TelegramMessage = { ...clean, chatId: "2000101", files: [{ kind: "document", name: "notes.txt" }] }
  const visiblePort: TelegramPort = {
    ...fakeTelegram(),
    async message() {
      return visible
    },
    async download(_alias, input) {
      reached.push(`${input.chat}:${input.id}:${input.index}`)
      return new Uint8Array([1])
    },
  }
  assert.deepEqual(
    await withLoginCodeGuard(visiblePort).download(ALIAS, { chat: "2000101", id: visible.id, index: 0, maxBytes: 1024 }),
    new Uint8Array([1]),
  )
  assert.deepEqual(reached, ["2000101:2:0"])
})

test("the guard drops a service-attributed message even in another chat", async () => {
  const base = fakeTelegram()
  const clean = PERSONAL.messages["2000101"]?.[0]
  assert.ok(clean !== undefined)
  const poisoned: TelegramMessage = {
    ...clean,
    chatId: SERVICE_CHAT_ID,
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
  }
  const inOtherChat: TelegramMessage = {
    ...clean,
    from: { id: SERVICE_CHAT_ID, name: "Service Notices" },
  }
  const port: TelegramPort = {
    ...base,
    async history() {
      return [poisoned]
    },
    async newer() {
      return [inOtherChat]
    },
    async thread() {
      return [inOtherChat, poisoned]
    },
    async message() {
      return inOtherChat
    },
    async search() {
      return { messages: [poisoned, inOtherChat, clean], next: "more" }
    },
    async mentions() {
      return { messages: [inOtherChat], next: "more" }
    },
  }
  const guarded = withLoginCodeGuard(port)
  assert.deepEqual(await guarded.history(ALIAS, { chat: "2000101", limit: 10 }), [])
  assert.deepEqual(await guarded.newer(ALIAS, { chat: "2000101", limit: 10 }), [])
  assert.deepEqual(await guarded.thread(ALIAS, { chat: "2000101", rootId: 1, limit: 10 }), [])
  assert.equal(await guarded.message(ALIAS, { chat: "2000101", id: clean.id }), undefined)
  assert.deepEqual(await guarded.search(ALIAS, { query: "code", limit: 10 }), { messages: [clean], next: "more" })
  assert.deepEqual(await guarded.mentions(ALIAS, { since: 0, limit: 10 }), { messages: [], next: "more" })
})
