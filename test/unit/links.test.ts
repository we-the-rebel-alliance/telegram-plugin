import assert from "node:assert/strict"
import { test } from "node:test"
import { messageLink } from "../../src/handlers/links.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { ChatKind, TelegramChat } from "../../src/provider/port.ts"

function chatOf(id: string, kind: ChatKind, username?: string): TelegramChat {
  return {
    id,
    kind,
    title: "Synthetic chat",
    unread: 0,
    mentions: 0,
    ...(username === undefined ? {} : { username }),
  }
}

const LINK_OR_NOTHING = /^(?:https:\/\/t\.me\/(?:[A-Za-z][A-Za-z0-9_]{3,31}(?:\/\d+)?|c\/\d+\/\d+)|tg:\/\/user\?id=\d+)$/
const ALLOWED_HTTPS = /^https:\/\/t\.me\/(?:[A-Za-z][A-Za-z0-9_]{3,31}(?:\/\d+)?|c\/\d+\/\d+)$/
const ALLOWED_USER = /^tg:\/\/user\?id=\d+$/

const CASES: ReadonlyArray<{
  readonly name: string
  readonly message: { readonly chatId: string; readonly id: number }
  readonly chat?: TelegramChat
  readonly expected: string | null
}> = [
  {
    name: "public supergroup with username",
    message: { chatId: "-1001234567890", id: 42 },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: "https://t.me/alpha_design/42",
  },
  {
    name: "private supergroup without username",
    message: { chatId: "-1001234567890", id: 42 },
    chat: chatOf("-1001234567890", "supergroup"),
    expected: "https://t.me/c/1234567890/42",
  },
  {
    name: "public channel",
    message: { chatId: "-1000000600000001", id: 7 },
    chat: chatOf("-1000000600000001", "channel", "release_notes"),
    expected: "https://t.me/release_notes/7",
  },
  {
    name: "private channel",
    message: { chatId: "-1000000600000002", id: 8 },
    chat: chatOf("-1000000600000002", "channel"),
    expected: "https://t.me/c/999000600000002/8",
  },
  {
    name: "user with username",
    message: { chatId: "2000101", id: 10 },
    chat: chatOf("2000101", "user", "kaiexample"),
    expected: "https://t.me/kaiexample",
  },
  {
    name: "user without username",
    message: { chatId: "2000109", id: 10 },
    chat: chatOf("2000109", "user"),
    expected: "tg://user?id=2000109",
  },
  {
    name: "bot with username",
    message: { chatId: "3000202", id: 3 },
    chat: chatOf("3000202", "bot", "reminder_example_bot"),
    expected: "https://t.me/reminder_example_bot",
  },
  {
    name: "bot without username",
    message: { chatId: "3000209", id: 3 },
    chat: chatOf("3000209", "bot"),
    expected: "tg://user?id=3000209",
  },
  {
    name: "Saved Messages without username",
    message: { chatId: "1000001", id: 1 },
    chat: chatOf("1000001", "self"),
    expected: null,
  },
  {
    name: "Saved Messages with username",
    message: { chatId: "1000001", id: 1 },
    chat: chatOf("1000001", "self", "saved_example"),
    expected: null,
  },
  {
    name: "basic group without username",
    message: { chatId: "-4000303", id: 4 },
    chat: chatOf("-4000303", "group"),
    expected: null,
  },
  {
    name: "basic group with username",
    message: { chatId: "-4000303", id: 4 },
    chat: chatOf("-4000303", "group", "project_alpha"),
    expected: null,
  },
  {
    name: "no chat given for a supergroup id",
    message: { chatId: "-1001234567890", id: 42 },
    expected: "https://t.me/c/1234567890/42",
  },
  {
    name: "no chat given for a basic group id",
    message: { chatId: "-4000303", id: 4 },
    expected: null,
  },
  {
    name: "no chat given for a private chat id",
    message: { chatId: "2000101", id: 10 },
    expected: "tg://user?id=2000101",
  },
  {
    name: "differing chat id is ignored for a private chat",
    message: { chatId: "2000101", id: 10 },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: "tg://user?id=2000101",
  },
  {
    name: "differing chat id is ignored for a supergroup",
    message: { chatId: "-1001234567890", id: 42 },
    chat: chatOf("2000101", "user", "kaiexample"),
    expected: "https://t.me/c/1234567890/42",
  },
  {
    name: "service chat without chat",
    message: { chatId: SERVICE_CHAT_ID, id: 11 },
    expected: null,
  },
  {
    name: "service chat with chat",
    message: { chatId: SERVICE_CHAT_ID, id: 11 },
    chat: chatOf(SERVICE_CHAT_ID, "user", "service_notices"),
    expected: null,
  },
  {
    name: "username starting with plus",
    message: { chatId: "2000111", id: 1 },
    chat: chatOf("2000111", "user", "+plusname"),
    expected: "tg://user?id=2000111",
  },
  {
    name: "numeric username",
    message: { chatId: "2000112", id: 1 },
    chat: chatOf("2000112", "user", "12345"),
    expected: "tg://user?id=2000112",
  },
  {
    name: "username with a slash",
    message: { chatId: "-1001234567891", id: 1 },
    chat: chatOf("-1001234567891", "supergroup", "bad/name"),
    expected: "https://t.me/c/1234567891/1",
  },
  {
    name: "username with a query mark",
    message: { chatId: "-1001234567892", id: 1 },
    chat: chatOf("-1001234567892", "supergroup", "bad?name"),
    expected: "https://t.me/c/1234567892/1",
  },
  {
    name: "username with a hash",
    message: { chatId: "-1001234567893", id: 1 },
    chat: chatOf("-1001234567893", "supergroup", "bad#name"),
    expected: "https://t.me/c/1234567893/1",
  },
  {
    name: "username with a space",
    message: { chatId: "-1001234567894", id: 1 },
    chat: chatOf("-1001234567894", "supergroup", "bad name"),
    expected: "https://t.me/c/1234567894/1",
  },
  {
    name: "username with a dot",
    message: { chatId: "-1001234567895", id: 1 },
    chat: chatOf("-1001234567895", "supergroup", "bad.name"),
    expected: "https://t.me/c/1234567895/1",
  },
  {
    name: "username too short",
    message: { chatId: "-1001234567896", id: 1 },
    chat: chatOf("-1001234567896", "supergroup", "abc"),
    expected: "https://t.me/c/1234567896/1",
  },
  {
    name: "username too long",
    message: { chatId: "-1001234567897", id: 1 },
    chat: chatOf("-1001234567897", "supergroup", "a".repeat(33)),
    expected: "https://t.me/c/1234567897/1",
  },
  {
    name: "supergroup kind with a basic group id",
    message: { chatId: "-4000303", id: 4 },
    chat: chatOf("-4000303", "supergroup"),
    expected: null,
  },
  {
    name: "channel kind with a positive id",
    message: { chatId: "2000101", id: 4 },
    chat: chatOf("2000101", "channel"),
    expected: null,
  },
  {
    name: "bad chat id text",
    message: { chatId: "not-a-chat", id: 4 },
    expected: null,
  },
  {
    name: "chat id with a plus sign",
    message: { chatId: "+2000101", id: 4 },
    expected: null,
  },
  {
    name: "chat id with a space",
    message: { chatId: " 2000101", id: 4 },
    expected: null,
  },
  {
    name: "chat id too long",
    message: { chatId: "123456789012345678901", id: 4 },
    expected: null,
  },
  {
    name: "zero chat id",
    message: { chatId: "0", id: 4 },
    expected: null,
  },
  {
    name: "negative zero chat id",
    message: { chatId: "-0", id: 4 },
    expected: null,
  },
  {
    name: "chat id with leading zeros",
    message: { chatId: "0777000", id: 42 },
    expected: null,
  },
  {
    name: "short chat id with leading zeros",
    message: { chatId: "007", id: 4 },
    expected: null,
  },
  {
    name: "message id zero",
    message: { chatId: "-1001234567890", id: 0 },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: null,
  },
  {
    name: "negative message id",
    message: { chatId: "-1001234567890", id: -1 },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: null,
  },
  {
    name: "fractional message id",
    message: { chatId: "-1001234567890", id: 1.5 },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: null,
  },
  {
    name: "not a number message id",
    message: { chatId: "-1001234567890", id: Number.NaN },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: null,
  },
  {
    name: "infinite message id",
    message: { chatId: "-1001234567890", id: Number.POSITIVE_INFINITY },
    chat: chatOf("-1001234567890", "supergroup", "alpha_design"),
    expected: null,
  },
]

function linkFor(entry: (typeof CASES)[number]): string | null {
  return messageLink(entry.message, entry.chat)
}

test("messageLink builds public and private supergroup and channel message links", () => {
  for (const name of ["public supergroup with username", "private supergroup without username", "public channel", "private channel"]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), entry.expected, name)
  }
})

test("messageLink builds username links for users and bots and falls back to the user form", () => {
  for (const name of ["user with username", "user without username", "bot with username", "bot without username"]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), entry.expected, name)
  }
})

test("messageLink gives Saved Messages and basic groups no link", () => {
  for (const name of [
    "Saved Messages without username",
    "Saved Messages with username",
    "basic group without username",
    "basic group with username",
  ]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), null, name)
  }
})

test("messageLink derives the form from the id when no chat is given", () => {
  for (const name of [
    "no chat given for a supergroup id",
    "no chat given for a basic group id",
    "no chat given for a private chat id",
  ]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), entry.expected, name)
  }
})

test("messageLink ignores a chat whose id differs from the message", () => {
  for (const name of ["differing chat id is ignored for a private chat", "differing chat id is ignored for a supergroup"]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), entry.expected, name)
  }
})

test("messageLink is null for the service chat with and without a chat", () => {
  for (const name of ["service chat without chat", "service chat with chat"]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), null, name)
  }
})

test("messageLink uses no username that fails the username rule", () => {
  for (const name of [
    "username starting with plus",
    "numeric username",
    "username with a slash",
    "username with a query mark",
    "username with a hash",
    "username with a space",
    "username with a dot",
    "username too short",
    "username too long",
  ]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), entry.expected, name)
  }
})

test("messageLink refuses a supergroup or channel kind whose id is not below the supergroup floor", () => {
  for (const name of ["supergroup kind with a basic group id", "channel kind with a positive id"]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), null, name)
  }
})

test("messageLink is null for a bad chat id or a bad message id", () => {
  for (const name of [
    "bad chat id text",
    "chat id with a plus sign",
    "chat id with a space",
    "chat id too long",
    "zero chat id",
    "negative zero chat id",
    "chat id with leading zeros",
    "short chat id with leading zeros",
    "message id zero",
    "negative message id",
    "fractional message id",
    "not a number message id",
    "infinite message id",
  ]) {
    const entry = CASES.find((candidate) => candidate.name === name)
    assert.ok(entry !== undefined, name)
    assert.equal(linkFor(entry), null, name)
  }
})

test("every messageLink result is null or a documented link form and never a phone link", () => {
  for (const entry of CASES) {
    const link = linkFor(entry)
    assert.equal(link, entry.expected, entry.name)
    if (link === null) continue
    assert.match(link, LINK_OR_NOTHING, entry.name)
    assert.ok(ALLOWED_HTTPS.test(link) || ALLOWED_USER.test(link), entry.name)
    assert.equal(link.includes("+"), false, entry.name)
    assert.equal(link.toLowerCase().includes("phone"), false, entry.name)
  }
})
