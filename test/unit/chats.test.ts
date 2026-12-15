import assert from "node:assert/strict"
import { test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { resolveChat } from "../../src/handlers/chats.ts"
import { SERVICE_CHAT_ID, withLoginCodeGuard } from "../../src/provider/guard.ts"
import type { TelegramChat, TelegramPort } from "../../src/provider/port.ts"
import { fakeTelegram, PERSONAL, SERVICE_TEXT } from "../support/fake.ts"

const ALIAS = "personal"

function byTitle(title: string): TelegramChat {
  const found = PERSONAL.chats.find((chat) => chat.title === title)
  assert.ok(found !== undefined, `no chat titled ${title}`)
  return found
}

function guarded(): TelegramPort {
  return withLoginCodeGuard(fakeTelegram())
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

test("resolveChat maps me in any case to Saved Messages", async () => {
  const saved = PERSONAL.chats.find((chat) => chat.kind === "self")
  assert.ok(saved !== undefined)
  for (const reference of ["me", "ME", "  Me  "]) {
    const chat = await resolveChat(guarded(), ALIAS, reference)
    assert.deepEqual(chat, saved, reference)
  }
})

test("resolveChat reads a numeric chat id directly", async () => {
  const alpha = byTitle("Project Alpha")
  assert.deepEqual(await resolveChat(guarded(), ALIAS, alpha.id), alpha)
  assert.deepEqual(await resolveChat(guarded(), ALIAS, `  ${alpha.id} `), alpha)
})

test("resolveChat refuses an unknown chat id with INPUT_INVALID", async () => {
  const error = await refusalOf(() => resolveChat(guarded(), ALIAS, "999999999"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, "no chat has the id 999999999")
  assert.equal(error.next, "Run chats_list and pass a chat id from it.")
})

test("resolveChat reads an @username in another case", async () => {
  const kai = byTitle("Kai Example")
  assert.deepEqual(await resolveChat(guarded(), ALIAS, "@KaiExample"), kai)
  assert.deepEqual(await resolveChat(guarded(), ALIAS, "@kaiexample"), kai)
})

test("resolveChat refuses a malformed username without calling the port", async () => {
  for (const reference of ["@", "@bad-name", `@${"a".repeat(33)}`, "@bad name"]) {
    const fake = fakeTelegram()
    const error = await refusalOf(() => resolveChat(withLoginCodeGuard(fake), ALIAS, reference))
    assert.equal(error.code, "INPUT_INVALID", reference)
    assert.match(error.message, /^INPUT_INVALID: .+\. Next step: .+\.$/, reference)
    assert.deepEqual(fake.calls, [], reference)
  }
})

test("resolveChat matches a title without case", async () => {
  assert.deepEqual(await resolveChat(guarded(), ALIAS, "kai example"), byTitle("Kai Example"))
})

test("resolveChat matches a title that differs only by Unicode normal form", async () => {
  const nfd = "Cafe\u0301 Example"
  const nfc = "Caf\u00e9 Example"
  const titled = (title: string): TelegramChat => ({ id: "2000998", kind: "user", title, unread: 0, mentions: 0 })
  const nfdChat = titled(nfd)
  const nfcChat = titled(nfc)
  const portWith = (chat: TelegramChat): TelegramPort => ({
    ...fakeTelegram(),
    async chats() {
      return { chats: [chat] }
    },
  })
  assert.deepEqual(await resolveChat(portWith(nfdChat), ALIAS, nfc), nfdChat)
  assert.deepEqual(await resolveChat(portWith(nfcChat), ALIAS, nfd), nfcChat)
})

test("resolveChat prefers an exact title over a partial match", async () => {
  assert.deepEqual(await resolveChat(guarded(), ALIAS, "project alpha"), byTitle("Project Alpha"))
})

test("resolveChat matches one unique part of a title", async () => {
  assert.deepEqual(await resolveChat(guarded(), ALIAS, "Alpha Design"), byTitle("Project Alpha Design"))
  assert.deepEqual(await resolveChat(guarded(), ALIAS, "Forum"), byTitle("Design Forum"))
})

test("resolveChat refuses an ambiguous part with the candidates and their ids", async () => {
  const error = await refusalOf(() => resolveChat(guarded(), ALIAS, "Project"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.match(error.what, /2 chats/)
  assert.ok(error.what.includes('"Project Alpha" (-4000303)'), error.what)
  assert.ok(error.what.includes('"Project Alpha Design" (-1000000500000001)'), error.what)
  assert.equal(error.next, "Pass one of these chat ids instead of the title.")
})

test("resolveChat refuses two equal titles as ambiguous with the candidates", async () => {
  const error = await refusalOf(() => resolveChat(guarded(), ALIAS, "Sam Example"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.match(error.what, /2 chats/)
  assert.ok(error.what.includes('"Sam Example" (2000102)'), error.what)
  assert.ok(error.what.includes('"Sam Example" (2000103)'), error.what)
  assert.equal(error.next, "Pass one of these chat ids instead of the title.")
})

test("resolveChat keeps the first chat of each id across pages", async () => {
  const repeated: TelegramChat = { id: "2000997", kind: "user", title: "Repeated Title", unread: 0, mentions: 0 }
  const offsets: string[] = []
  const port: TelegramPort = {
    ...fakeTelegram(),
    async chats(_alias, input) {
      offsets.push(input.offset ?? "first")
      if (input.offset === undefined) return { chats: [repeated], next: "second" }
      return { chats: [repeated] }
    },
  }
  assert.deepEqual(await resolveChat(port, ALIAS, "Repeated Title"), repeated)
  assert.deepEqual(offsets, ["first", "second"])
})

test("resolveChat stops the title scan after 5 pages of 100", async () => {
  const chats: TelegramChat[] = Array.from({ length: 600 }, (_, index) => ({
    id: String(4000 + index),
    kind: "group",
    title: index === 500 ? "Hidden On Page Six" : `Chat ${index + 1}`,
    unread: 0,
    mentions: 0,
  }))
  let calls = 0
  const port: TelegramPort = {
    ...fakeTelegram(),
    async chats(_alias, input) {
      calls += 1
      const start = input.offset === undefined ? 0 : Number(input.offset)
      const slice = chats.slice(start, start + input.limit)
      const next = start + slice.length < chats.length ? String(start + slice.length) : undefined
      return { chats: slice, ...(next === undefined ? {} : { next }) }
    },
  }
  const error = await refusalOf(() => resolveChat(port, ALIAS, "Hidden On Page Six"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, 'no chat matches "Hidden On Page Six" among the newest 500 chats')
  assert.equal(calls, 5)
})

test("resolveChat refuses a title that matches nothing and names the newest count", async () => {
  const count = PERSONAL.chats.filter((chat) => chat.id !== SERVICE_CHAT_ID).length
  const error = await refusalOf(() => resolveChat(guarded(), ALIAS, "Nothing Like This"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, `no chat matches "Nothing Like This" among the newest ${count} chats`)
  assert.equal(error.next, "Run chats_list and pass a chat id or @username from it.")
})

test("resolveChat refuses an empty reference", async () => {
  for (const reference of ["", "   "]) {
    const fake = fakeTelegram()
    const error = await refusalOf(() => resolveChat(withLoginCodeGuard(fake), ALIAS, reference))
    assert.equal(error.code, "INPUT_INVALID", JSON.stringify(reference))
    assert.deepEqual(fake.calls, [])
  }
})

test("a numeric reference never matches a title", async () => {
  let chatsCalled = false
  const port: TelegramPort = {
    ...fakeTelegram(),
    async chat() {
      return undefined
    },
    async chats() {
      chatsCalled = true
      return { chats: [{ id: "2000999", kind: "user", title: "12345", unread: 0, mentions: 0 }] }
    },
  }
  const error = await refusalOf(() => resolveChat(port, ALIAS, "12345"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.equal(error.what, "no chat has the id 12345")
  assert.equal(chatsCalled, false, "a numeric reference must never read the chat list")
})

test("an ambiguous title lists at most 8 candidates and the full count", async () => {
  const titles = ["Team Alpha", "Team Beta", "Team Gamma", "Team Delta", "Team Epsilon", "Team Zeta", "Team Eta", "Team Theta", "Team Iota", "Team Kappa", "Team Lambda", "Team Mu"]
  const chats: TelegramChat[] = titles.map((title, index) => ({
    id: `3000${index + 1}`,
    kind: "group",
    title,
    unread: 0,
    mentions: 0,
  }))
  const port: TelegramPort = {
    ...fakeTelegram(),
    async chats() {
      return { chats }
    },
  }
  const error = await refusalOf(() => resolveChat(port, ALIAS, "Team"))
  assert.equal(error.code, "INPUT_INVALID")
  assert.match(error.what, /matches 12 chats/)
  for (let index = 0; index < 8; index += 1) {
    assert.ok(error.what.includes(`${JSON.stringify(titles[index])} (${chats[index]?.id})`), titles[index])
  }
  for (let index = 8; index < titles.length; index += 1) {
    assert.equal(error.what.includes(JSON.stringify(titles[index] as string)), false, titles[index])
  }
  assert.equal(error.next, "Pass one of these chat ids instead of the title.")
})

test("the service chat matches nothing by id, username or title through the guard", async () => {
  const service = PERSONAL.chats.find((chat) => chat.id === SERVICE_CHAT_ID)
  assert.ok(service !== undefined)
  assert.ok(service.username !== undefined)
  const byId = await refusalOf(() => resolveChat(guarded(), ALIAS, SERVICE_CHAT_ID))
  assert.equal(byId.code, "INPUT_INVALID")
  assert.equal(byId.what, `no chat has the id ${SERVICE_CHAT_ID}`)
  const byUsername = await refusalOf(() => resolveChat(guarded(), ALIAS, `@${service.username}`))
  assert.equal(byUsername.code, "INPUT_INVALID")
  assert.equal(byUsername.message.includes(SERVICE_CHAT_ID), false)
  assert.equal(byUsername.message.includes(SERVICE_TEXT), false)
  const byTitle = await refusalOf(() => resolveChat(guarded(), ALIAS, service.title))
  assert.equal(byTitle.code, "INPUT_INVALID")
  assert.match(byTitle.what, /^no chat matches /)
  assert.equal(byTitle.message.includes(SERVICE_CHAT_ID), false)
  assert.equal(byTitle.message.includes(SERVICE_TEXT), false)
})
