import assert from "node:assert/strict"
import { test } from "node:test"
import { MtArgumentError, MtMessageNotFoundError, MtPeerNotFoundError, MtTimeoutError, MtUnsupportedError, TransportError } from "@mtcute/core"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure, RefusalError } from "../../src/errors.ts"
import { failureOf, isMessageNotFound, isPeerNotFound, isSessionGone, rpcNameOf } from "../../src/provider/failures.ts"
import {
  alreadyMember,
  badFiles,
  badPhone,
  badPoll,
  badReaction,
  badRegistration,
  badScheduleTime,
  cannotBeInvited,
  cannotCancel,
  cannotChange,
  cannotInvite,
  cannotPoll,
  cannotSendFiles,
  cannotWrite,
  codeExpired,
  fileTooLarge,
  mustWait,
  needsSignIn,
  noChat,
  noFile,
  noMessage,
  noScheduled,
  noTelegramAccount,
  noUser,
  passwordNeeded,
  phoneNumberInvalid,
  phoneRefused,
  scheduleFull,
  signInWait,
  unsupportedStep,
  wrongCode,
  wrongPassword,
} from "../../src/provider/telegram.ts"

function rpc(name: string, code = 400, extra: Readonly<Record<string, unknown>> = {}): Error {
  return Object.assign(new Error("library-private-message"), { code, text: name, ...extra })
}

function assertSame(error: unknown, expected: SourceError): void {
  assert.ok(error instanceof RefusalError, `expected a RefusalError, got ${String(error)}`)
  assert.equal(error.code, expected.code)
  assert.equal(error.what, expected.what)
  assert.equal(error.next, expected.next)
  assert.equal(error.retryAfterSec, expected.retryAfterSec)
  assert.equal(error.message, expected.message)
}

test("failureOf passes a plugin refusal through unchanged and stops an aborted call", () => {
  const refusal = badPhone()
  assert.equal(failureOf(refusal), refusal)
  assert.equal(failureOf(refusal, new AbortController().signal), refusal)
  const controller = new AbortController()
  controller.abort()
  const stopped = failureOf(new Error("secret"), { signal: controller.signal })
  assert.ok(stopped instanceof RefusalError)
  assert.equal(stopped.code, "UNAVAILABLE")
  assert.equal(stopped.what, "the call was stopped")
  assert.equal(failureOf(new Error("secret"), controller.signal).what, "the call was stopped")
  const abortError = Object.assign(new Error("secret"), { name: "AbortError" })
  assert.equal(failureOf(abortError).what, "the call was stopped")
})

test("failureOf reports waits with their seconds and never retries", () => {
  assertSame(failureOf(rpc("FLOOD_WAIT_%d", 420, { seconds: 30 })), mustWait(30))
  assertSame(failureOf(rpc("FLOOD_WAIT_%d", 420, { seconds: 30 }), { signIn: true }), signInWait(30))
  assertSame(failureOf(rpc("FLOOD_WAIT_42", 420)), mustWait(42))
  assertSame(failureOf(rpc("SLOWMODE_WAIT_%d", 400, { seconds: 9 })), mustWait(9))
  assertSame(failureOf(rpc("FLOOD_PREMIUM_WAIT_%d", 420, { seconds: 4 })), mustWait(4))
  assertSame(failureOf(rpc("PHONE_NUMBER_FLOOD")), signInWait(86400))
  assertSame(failureOf(rpc("PHONE_PASSWORD_FLOOD")), signInWait(86400))
  assertSame(failureOf(rpc("FLOOD_WAIT_%d", 420)), mustWait(86400))
  assertSame(failureOf(rpc("FLOOD_WAIT_%d", 420), { signIn: true }), signInWait(86400))
})

test("failureOf turns an ended session into NEEDS_SIGN_IN naming the alias", () => {
  assert.equal(isSessionGone(rpc("SOMETHING_ELSE", 401)), false)
  assert.equal(isSessionGone(rpc("SOMETHING_ELSE", 406)), false)
  assert.equal(isSessionGone(rpc("SESSION_PASSWORD_NEEDED", 401)), false)
  const unknown = failureOf(rpc("SOMETHING_ELSE", 401), { alias: "work" })
  assert.equal(unknown.code, "UNAVAILABLE")
  assert.equal(failureOf(rpc("SOMETHING_ELSE", 406), { alias: "work" }).code, "UNAVAILABLE")
  for (const name of [
    "AUTH_KEY_UNREGISTERED",
    "AUTH_KEY_INVALID",
    "AUTH_KEY_DUPLICATED",
    "AUTH_KEY_PERM_EMPTY",
    "SESSION_REVOKED",
    "SESSION_EXPIRED",
    "USER_DEACTIVATED",
    "USER_DEACTIVATED_BAN",
  ]) {
    assert.equal(isSessionGone(rpc(name)), true, name)
    assertSame(failureOf(rpc(name), { alias: "personal" }), needsSignIn("personal"))
  }
  assert.equal(isSessionGone(rpc("SOMETHING_ELSE", 400)), false)
  for (const [name, code] of [
    ["POLL_MEMBER_RESTRICTED", 406],
    ["POLL_COUNTRY_RESTRICTED", 406],
  ] as const) {
    assert.equal(isSessionGone(rpc(name, code)), false, name)
    assertSame(failureOf(rpc(name, code), { op: "createPoll", chat: "-100" }), cannotPoll("-100"))
  }
})

test("failureOf maps the sign-in answers to their refusals", () => {
  const cases: ReadonlyArray<readonly [string, SourceError]> = [
    ["PHONE_NUMBER_INVALID", badPhone()],
    ["PHONE_NUMBER_BANNED", phoneRefused()],
    ["PHONE_NUMBER_APP_SIGNUP_FORBIDDEN", phoneRefused()],
    ["PHONE_NUMBER_UNOCCUPIED", noTelegramAccount()],
    ["PHONE_NUMBER_NOT_OCCUPIED", noTelegramAccount()],
    ["PHONE_NOT_OCCUPIED", noTelegramAccount()],
    ["PHONE_CODE_INVALID", wrongCode()],
    ["PHONE_CODE_EMPTY", wrongCode()],
    ["PHONE_CODE_HASH_EMPTY", wrongCode()],
    ["PHONE_CODE_EXPIRED", codeExpired()],
    ["PHONE_HASH_EXPIRED", codeExpired()],
    ["SESSION_PASSWORD_NEEDED", passwordNeeded()],
    ["PASSWORD_MISSING", passwordNeeded()],
    ["PASSWORD_HASH_INVALID", wrongPassword()],
    ["SRP_ID_INVALID", wrongPassword()],
    ["SRP_PASSWORD_CHANGED", wrongPassword()],
    ["UPDATE_APP_TO_LOGIN", unsupportedStep()],
    ["SEND_CODE_UNAVAILABLE", unsupportedStep()],
    ["API_ID_INVALID", badRegistration("own")],
  ]
  for (const [name, expected] of cases) {
    assertSame(failureOf(rpc(name), { signIn: true }), expected)
  }
  assertSame(failureOf(rpc("PHONE_NUMBER_INVALID")), badPhone())
  assertSame(failureOf(rpc("API_ID_INVALID"), { signIn: true, registrationKind: "shared" }), badRegistration("shared"))
  assert.equal(phoneNumberInvalid().code, "INPUT_INVALID")
  assert.equal(phoneNumberInvalid().what, "Telegram refused that phone number (PHONE_NUMBER_INVALID)")
  assert.equal(
    phoneNumberInvalid().next,
    "Check that it is the number of the Telegram account. If it is right, wait a few minutes and start the sign-in again.",
  )
  assert.equal(badPhone().what, "that is not a phone number Telegram accepts")
})

test("failureOf maps port answers with their operation context", () => {
  assertSame(failureOf(rpc("PEER_ID_INVALID"), { op: "history", chat: "-100" }), noChat("-100"))
  const unnamed = failureOf(rpc("USERNAME_NOT_OCCUPIED"), { op: "chat" })
  assert.equal(unnamed.code, "INPUT_INVALID")
  assertSame(failureOf(rpc("MESSAGE_ID_INVALID"), { op: "edit", chat: "-100", id: 7 }), noMessage("-100", 7))
  assertSame(failureOf(rpc("CHAT_WRITE_FORBIDDEN"), { op: "send", chat: "-100" }), cannotWrite("-100"))
  assertSame(failureOf(rpc("CHAT_WRITE_FORBIDDEN"), { op: "sendFiles", chat: "-100" }), cannotSendFiles("-100"))
  assertSame(failureOf(rpc("MEDIA_INVALID"), { op: "sendFiles", chat: "-100" }), badFiles("-100"))
  assertSame(failureOf(rpc("MESSAGE_AUTHOR_REQUIRED"), { op: "edit", chat: "-100", id: 7 }), cannotChange("-100", 7))
  assertSame(failureOf(rpc("MESSAGE_DELETE_FORBIDDEN"), { op: "cancelScheduled", chat: "-100", id: 7 }), cannotCancel("-100", 7))
  assertSame(failureOf(rpc("SCHEDULE_DATE_TOO_LATE"), { op: "schedule", chat: "-100" }), badScheduleTime("-100"))
  assertSame(failureOf(rpc("SCHEDULE_TOO_MUCH"), { op: "schedule", chat: "-100" }), scheduleFull("-100"))
  assertSame(failureOf(rpc("POLL_QUESTION_INVALID"), { op: "createPoll", chat: "-100" }), badPoll("-100"))
  assertSame(failureOf(rpc("CHAT_SEND_POLL_FORBIDDEN"), { op: "createPoll", chat: "-100" }), cannotPoll("-100"))
  assertSame(failureOf(rpc("PEER_ID_INVALID"), { op: "invite", chat: "-100", user: "2" }), noChat("-100"))
  assertSame(failureOf(rpc("USER_ID_INVALID"), { op: "invite", chat: "-100", user: "2" }), noUser("2"))
  assertSame(failureOf(rpc("USER_PRIVACY_RESTRICTED"), { op: "invite", chat: "-100", user: "2" }), cannotBeInvited("2", "-100"))
  assertSame(failureOf(rpc("USER_ALREADY_PARTICIPANT"), { op: "invite", chat: "-100", user: "2" }), alreadyMember("2", "-100"))
  assertSame(failureOf(rpc("CHAT_ADMIN_REQUIRED"), { op: "invite", chat: "-100", user: "2" }), cannotInvite("-100"))
  assertSame(failureOf(rpc("REACTION_INVALID"), { op: "react", chat: "-100", id: 7, emoji: "x" }), badReaction("x", "-100"))
  assertSame(failureOf(rpc("FILE_TOO_BIG"), { op: "download", chat: "-100", id: 1, index: 0, maxBytes: 12 }), fileTooLarge(12))
  assertSame(failureOf(rpc("MESSAGE_ID_INVALID"), { op: "download", chat: "-100", id: 1, index: 0 }), noMessage("-100", 1))
  assertSame(failureOf(rpc("LOCATION_INVALID"), { op: "download", chat: "-100", id: 1, index: 1 }), noFile("-100", 1, 1))
  assertSame(failureOf(rpc("MESSAGE_ID_INVALID"), { op: "cancelScheduled", chat: "-100", id: 3 }), noScheduled("-100", 3))
})

test("failureOf names only a checked RPC name and hides the library error", () => {
  const marker = "hidden-marker-value"
  const error = Object.assign(new Error(marker), {
    code: 400,
    text: "SOME_NEW_REFUSAL",
    secret: marker,
  })
  const held = failureOf(error)
  assert.ok(held instanceof RefusalError)
  assert.equal(held.code, "UNAVAILABLE")
  assert.equal(held.what, "Telegram refused the call (SOME_NEW_REFUSAL)")
  const text = `${held.message}\n${String(held.stack ?? "")}\n${JSON.stringify({ ...held })}`
  assert.equal(text.includes(marker), false)
  assert.equal((held as { readonly cause?: unknown }).cause, undefined)
  assert.equal(rpcNameOf(error), "SOME_NEW_REFUSAL")
  assert.equal(failureOf(rpc("not a name!")).what, "Telegram refused the call")
  assert.equal(failureOf(rpc("X".repeat(65))).what, "Telegram refused the call")
})

test("failureOf maps an ambiguous write failure to a redacted uncertain outcome", () => {
  const marker = "write-private-marker"
  for (const error of [
    Object.assign(new Error(marker), { code: "ECONNRESET" }),
    new TypeError(marker),
    new MtTimeoutError(10),
    new TransportError(42),
  ]) {
    const held = failureOf(error, { op: "send", chat: "-100" })
    assert.equal(held.code, "UNAVAILABLE")
    assert.equal(held.what, "Telegram did not confirm the change, so its outcome is uncertain")
    assert.equal(held.next, "Check the chat in Telegram before planning another attempt. The plugin made one attempt and will not retry it.")
    assert.equal(held.message.includes(marker), false)
    assert.equal(JSON.stringify({ ...held }).includes(marker), false)
  }
  const controller = new AbortController()
  controller.abort()
  assert.equal(
    failureOf(new Error(marker), { op: "sendFiles", signal: controller.signal }).what,
    "Telegram did not confirm the change, so its outcome is uncertain",
  )
  assert.equal(failureOf(new Error(marker), { op: "download" }).what, "Telegram could not be reached")
})

test("failureOf turns network and unknown errors into the reached refusal without leaking text", () => {
  const marker = "connection-private-marker"
  const network = Object.assign(new Error(marker), { code: "ECONNREFUSED", extra: marker })
  const held = failureOf(network)
  assert.ok(held instanceof RefusalError)
  assert.equal(held.code, "UNAVAILABLE")
  assert.equal(held.what, "Telegram could not be reached")
  assert.equal(held.message.includes(marker), false)
  assert.equal(held.message.includes("connection-private-marker"), false)
  assert.equal(JSON.stringify({ ...held }).includes(marker), false)
  assert.equal(failureOf(new TypeError(marker)).what, "Telegram could not be reached")
  assert.equal(failureOf(marker).code, "UNAVAILABLE")
  assert.equal(failureOf(new MtTimeoutError(10)).what, "Telegram could not be reached")
  assert.equal(failureOf(new TransportError(42)).what, "Telegram could not be reached")
  const argument = failureOf(new MtArgumentError(marker))
  assert.equal(argument.code, "SCHEMA_VIOLATION")
  assert.equal(argument.what, "this plugin sent Telegram something it would not take")
  assert.equal(argument.message.includes(marker), false)
  assertSame(failureOf(new MtUnsupportedError(marker), { signIn: true }), noTelegramAccount())
  const peerNotFound = failureOf(new MtPeerNotFoundError(marker))
  assertSame(peerNotFound, failure("INPUT_INVALID", "the chat cannot be read", "Run chats_list and pass a chat id from it."))
  assert.equal(peerNotFound.message.includes(marker), false)
  assertSame(failureOf(new MtPeerNotFoundError(marker), { op: "history", chat: "-100" }), noChat("-100"))
  assertSame(failureOf(new MtPeerNotFoundError(marker), { op: "invite", user: "2" }), noUser("2"))
  assertSame(
    failureOf(rpc("USER_ID_INVALID"), { op: "invite" }),
    failure("INPUT_INVALID", "the person cannot be read", "Run chat_read and pass a sender id from a message."),
  )
  assert.equal(isPeerNotFound(new MtPeerNotFoundError("x")), true)
  assert.equal(isMessageNotFound(new MtMessageNotFoundError(1, 2)), true)
  assert.equal(isPeerNotFound(Object.assign(new Error("x"), { name: "MtPeerNotFoundError" })), false)
  assert.equal(isMessageNotFound(Object.assign(new Error("x"), { name: "MtMessageNotFoundError" })), false)
  assert.equal(isPeerNotFound(rpc("PEER_ID_INVALID")), true)
  assert.equal(isMessageNotFound(rpc("MESSAGE_ID_INVALID")), true)
})
