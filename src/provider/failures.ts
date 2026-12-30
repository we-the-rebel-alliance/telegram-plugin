/**
 * Turning library and network errors into this plugin's own refusals.
 *
 * Every port operation and every sign-in call passes its caught error through `failureOf`, so no library message,
 * property or stack ever reaches a caller. The order is deliberate: one of our refusals passes through; a stopped call
 * is reported as stopped; a wait becomes the contract's wait refusal; an ended session is a sign-in refusal; then the
 * known Telegram answers map to the plugin's refusals; an unknown Telegram answer names only its checked RPC name; and
 * anything else is the connection failure.
 */
import {
  MtArgumentError,
  MtMessageNotFoundError,
  MtPeerNotFoundError,
  MtSecurityError,
  MtTimeoutError,
  MtUnsupportedError,
  TransportError,
} from "@mtcute/core"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure, uncertainOutcome } from "../errors.ts"
import {
  alreadyMember,
  attemptExpired,
  badFiles,
  badPhone,
  badPoll,
  badReaction,
  badRegistration,
  badScheduleTime,
  cannotBeInvited,
  cannotCancel,
  cannotChange,
  cannotForward,
  cannotInvite,
  cannotPin,
  cannotPoll,
  cannotSendFiles,
  cannotWrite,
  codeExpired,
  fileTooLarge,
  needsSignIn,
  noChat,
  noFile,
  noMessage,
  noScheduled,
  noTelegramAccount,
  noUser,
  passwordNeeded,
  phoneRefused,
  scheduleFull,
  signInWait,
  unsupportedStep,
  wrongCode,
  wrongPassword,
  mustWait,
} from "./telegram.ts"

/** The operation that caught an error, so its answer can name the refusal's own helper. */
export type FailureOperation =
  | "chat"
  | "history"
  | "newer"
  | "message"
  | "download"
  | "search"
  | "thread"
  | "mentions"
  | "send"
  | "sendFiles"
  | "edit"
  | "remove"
  | "markRead"
  | "saveDraft"
  | "react"
  | "schedule"
  | "scheduled"
  | "cancelScheduled"
  | "createPoll"
  | "closePoll"
  | "poll"
  | "invite"
  | "forward"
  | "pin"
  | "unpin"
  | "archive"
  | "watch"
  | "folders"
  | "folderChats"
  | "chats"
  | "user"

/** The non-idempotent port operations whose outcome is uncertain after a transport or unknown failure. */
const WRITE_OPERATIONS: ReadonlySet<FailureOperation> = new Set([
  "send",
  "sendFiles",
  "edit",
  "remove",
  "markRead",
  "saveDraft",
  "react",
  "schedule",
  "cancelScheduled",
  "createPoll",
  "closePoll",
  "invite",
  "forward",
  "pin",
  "unpin",
  "archive",
])

function isWriteOperation(context: FailureContext): boolean {
  return context.op !== undefined && WRITE_OPERATIONS.has(context.op)
}

/** Everything a port or sign-in refusal needs to choose the right helper. */
export interface FailureContext {
  readonly signal?: AbortSignal
  readonly signIn?: boolean
  readonly alias?: string
  readonly registrationKind?: "own" | "shared"
  readonly op?: FailureOperation
  readonly chat?: string
  readonly id?: number
  readonly index?: number
  readonly emoji?: string
  readonly user?: string
  readonly maxBytes?: number
}

function isSignal(value: unknown): value is AbortSignal {
  return (
    typeof value === "object" &&
    value !== null &&
    "aborted" in value &&
    typeof (value as { readonly aborted?: unknown }).aborted === "boolean" &&
    typeof (value as { readonly addEventListener?: unknown }).addEventListener === "function"
  )
}

function contextOf(context: AbortSignal | FailureContext | undefined, signInFlag: boolean | undefined): FailureContext {
  if (isSignal(context)) return { signal: context, ...(signInFlag === undefined ? {} : { signIn: signInFlag }) }
  const base = context ?? {}
  return signInFlag === undefined ? base : { ...base, signIn: signInFlag }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function textOf(error: unknown): string | undefined {
  if (!isObject(error)) return undefined
  const text = error["text"]
  if (typeof text === "string" && text !== "") return text
  const message = error["message"]
  if (typeof message !== "string" || message === "") return undefined
  const api = /^Telegram API error \d+: ([A-Z][A-Z0-9_%]{2,})$/.exec(message)
  if (api !== null) return api[1]
  if (/^[A-Z][A-Z0-9_%]{2,}$/.test(message)) return message
  return undefined
}

/** The RPC name of a library error, when its error answer carries one. */
export function rpcNameOf(error: unknown): string | undefined {
  return textOf(error)
}

function codeOf(error: unknown): number | undefined {
  if (!isObject(error)) return undefined
  const code = error["code"]
  if (typeof code === "number" && Number.isFinite(code)) return code
  const errorCode = error["errorCode"]
  if (typeof errorCode === "number" && Number.isFinite(errorCode)) return errorCode
  return undefined
}

function secondsOf(error: unknown, name: string): number | undefined {
  if (isObject(error)) {
    for (const key of ["seconds", "duration"]) {
      const value = error[key]
      if (typeof value === "number" && Number.isFinite(value)) return value
    }
  }
  const match = /(?:FLOOD_WAIT|SLOWMODE_WAIT|FLOOD_PREMIUM_WAIT|FLOOD_TEST_PHONE_WAIT|2FA_CONFIRM_WAIT)_(\d+)$/.exec(
    name,
  )
  if (match !== null) return Number(match[1])
  return undefined
}

const WAIT_NAMES = new Set([
  "FLOOD_WAIT_%d",
  "SLOWMODE_WAIT_%d",
  "FLOOD_PREMIUM_WAIT_%d",
  "FLOOD_TEST_PHONE_WAIT_%d",
  "2FA_CONFIRM_WAIT_%d",
])

function isWaitName(name: string): boolean {
  if (WAIT_NAMES.has(name)) return true
  return /^(?:FLOOD_WAIT|SLOWMODE_WAIT|FLOOD_PREMIUM_WAIT|FLOOD_TEST_PHONE_WAIT|2FA_CONFIRM_WAIT)_\d+$/.test(name)
}

const SESSION_GONE_NAMES = new Set([
  "AUTH_KEY_UNREGISTERED",
  "AUTH_KEY_INVALID",
  "AUTH_KEY_DUPLICATED",
  "AUTH_KEY_PERM_EMPTY",
  "SESSION_REVOKED",
  "SESSION_EXPIRED",
  "USER_DEACTIVATED",
  "USER_DEACTIVATED_BAN",
])

/** True when Telegram answered that the account's saved session is gone and the person must sign in again. */
export function isSessionGone(error: unknown): boolean {
  if (error instanceof SourceError) return error.code === "NEEDS_SIGN_IN"
  const name = rpcNameOf(error)
  return name !== undefined && SESSION_GONE_NAMES.has(name)
}

const PEER_NAMES = new Set([
  "PEER_ID_INVALID",
  "CHAT_ID_INVALID",
  "CHANNEL_INVALID",
  "CHANNEL_PRIVATE",
  "CHAT_FORBIDDEN",
  "CHANNEL_FORBIDDEN",
  "USERNAME_NOT_OCCUPIED",
  "USERNAME_INVALID",
  "USER_ID_INVALID",
  "USER_INVALID",
])

/** True when Telegram answered that the peer or username does not name a chat this account can see. */
export function isPeerNotFound(error: unknown): boolean {
  if (error instanceof MtPeerNotFoundError) return true
  const name = rpcNameOf(error)
  return name !== undefined && PEER_NAMES.has(name)
}

const MESSAGE_NAMES = new Set(["MESSAGE_ID_INVALID", "MSG_ID_INVALID", "MESSAGE_NOT_FOUND"])

/** True when Telegram answered that a chat has no such message. */
export function isMessageNotFound(error: unknown): boolean {
  if (error instanceof MtMessageNotFoundError) return true
  const name = rpcNameOf(error)
  return name !== undefined && MESSAGE_NAMES.has(name)
}

function isAbortError(error: unknown): boolean {
  if (!isObject(error)) return false
  return error["name"] === "AbortError" || error["code"] === "ABORT_ERR"
}

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ENETDOWN",
  "ENETRESET",
  "ECONNABORTED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
])

function isConnectionFailure(error: unknown): boolean {
  if (!isObject(error)) return true
  if (error instanceof TypeError) return true
  const code = error["code"]
  if (typeof code === "string" && NETWORK_CODES.has(code)) return true
  if (error instanceof TransportError || error instanceof MtTimeoutError || error instanceof MtSecurityError) return true
  if (rpcNameOf(error) === undefined && codeOf(error) === undefined) return true
  return false
}

/** The refusal for an error that is not a Telegram answer and not a stopped call. */
export function connectionFailure(): SourceError {
  return failure(
    "UNAVAILABLE",
    "Telegram could not be reached",
    "Check this device's network connection, then try again.",
  )
}

function schemaFailure(): SourceError {
  return failure(
    "SCHEMA_VIOLATION",
    "this plugin sent Telegram something it would not take",
    "Try again, then tell the person if it repeats.",
  )
}

function unsupportedFailure(): SourceError {
  return failure(
    "UNAVAILABLE",
    "Telegram answered in a way this plugin does not support",
    "Try again, then tell the person if it repeats.",
  )
}

function stoppedFailure(): SourceError {
  return failure("UNAVAILABLE", "the call was stopped", "Try again if you still need it.")
}

function sessionGoneFailure(context: FailureContext): SourceError {
  if (context.alias !== undefined) return needsSignIn(context.alias)
  return failure("NEEDS_SIGN_IN", "the Telegram session has ended", "Sign in again from OpenCode's sign-in screen.")
}

function noChatFailure(context: FailureContext, user = false): SourceError {
  if (user) {
    if (context.user !== undefined) return noUser(context.user)
    return failure("INPUT_INVALID", "the person cannot be read", "Run chat_read and pass a sender id from a message.")
  }
  if (context.chat !== undefined) return noChat(context.chat)
  return failure("INPUT_INVALID", "the chat cannot be read", "Run chats_list and pass a chat id from it.")
}

function messageFailure(context: FailureContext): SourceError {
  if (context.chat !== undefined && context.id !== undefined) return noMessage(context.chat, context.id)
  return failure("INPUT_INVALID", "the chat has no such message", "Run chat_read and pass a message id from it.")
}

function writeFailure(context: FailureContext, sendFiles = false): SourceError {
  const chat = context.chat
  if (chat === undefined) {
    return failure("PERMISSION_DENIED", "Telegram does not let this account write there", "Ask the person where to send it instead.")
  }
  return sendFiles ? cannotSendFiles(chat) : cannotWrite(chat)
}

function changeFailure(context: FailureContext): SourceError {
  if (context.chat !== undefined && context.id !== undefined) return cannotChange(context.chat, context.id)
  return failure(
    "PERMISSION_DENIED",
    "Telegram does not let this account change that message",
    "Tell the person; they can change it in Telegram themselves.",
  )
}

const SIGN_IN_NAMES: Readonly<Record<string, (context: FailureContext) => SourceError>> = {
  PHONE_NUMBER_INVALID: () => badPhone(),
  PHONE_NUMBER_BANNED: () => phoneRefused(),
  PHONE_NUMBER_APP_SIGNUP_FORBIDDEN: () => phoneRefused(),
  PHONE_NUMBER_UNOCCUPIED: () => noTelegramAccount(),
  PHONE_NUMBER_NOT_OCCUPIED: () => noTelegramAccount(),
  PHONE_NOT_OCCUPIED: () => noTelegramAccount(),
  PHONE_CODE_INVALID: () => wrongCode(),
  PHONE_CODE_EMPTY: () => wrongCode(),
  PHONE_CODE_HASH_EMPTY: () => wrongCode(),
  PHONE_CODE_EXPIRED: () => codeExpired(),
  PHONE_HASH_EXPIRED: () => codeExpired(),
  SESSION_PASSWORD_NEEDED: () => passwordNeeded(),
  PASSWORD_MISSING: () => passwordNeeded(),
  PASSWORD_HASH_INVALID: () => wrongPassword(),
  SRP_ID_INVALID: () => wrongPassword(),
  SRP_PASSWORD_CHANGED: () => wrongPassword(),
  API_ID_INVALID: (context) => badRegistration(context.registrationKind ?? "own"),
  API_ID_PUBLISHED_FLOOD: (context) => badRegistration(context.registrationKind ?? "own"),
  CONNECTION_API_ID_INVALID: (context) => badRegistration(context.registrationKind ?? "own"),
  AUTH_RESTART: () => attemptExpired(),
  "AUTH_RESTART_%d": () => attemptExpired(),
  UPDATE_APP_TO_LOGIN: () => unsupportedStep(),
  SEND_CODE_UNAVAILABLE: () => unsupportedStep(),
}

const POLL_INVALID_NAMES = new Set([
  "POLL_ANSWERS_INVALID",
  "POLL_ANSWER_INVALID",
  "POLL_OPTION_DUPLICATE",
  "POLL_QUESTION_INVALID",
  "POLL_OPTION_INVALID",
  "POLL_INVALID",
])

const FILE_INVALID_NAMES = new Set([
  "MEDIA_INVALID",
  "MEDIA_EMPTY",
  "MEDIA_CAPTION_TOO_LONG",
  "MULTI_MEDIA_TOO_LONG",
  "FILE_PARTS_INVALID",
  "FILE_PART_EMPTY",
  "FILE_PART_TOO_BIG",
  "FILE_PART_INVALID",
  "FILE_PART_SIZE_INVALID",
])

const REACTION_INVALID_NAMES = new Set([
  "REACTION_INVALID",
  "REACTION_EMPTY",
  "REACTIONS_TOO_MANY",
  "PREMIUM_ACCOUNT_REQUIRED",
  "REACTION_NOT_ALLOWED",
])

const WRITE_FORBIDDEN_NAMES = new Set([
  "CHAT_WRITE_FORBIDDEN",
  "CHAT_RESTRICTED",
  "USER_BANNED_IN_CHANNEL",
  "CHAT_ADMIN_REQUIRED",
  "USER_IS_BLOCKED",
  "CHAT_SEND_MEDIA_FORBIDDEN",
  "CHAT_SEND_DOCS_FORBIDDEN",
  "TOPIC_CLOSED",
  "TOPIC_DELETED",
])

const SCHEDULE_TIME_NAMES = new Set([
  "SCHEDULE_DATE_TOO_LATE",
  "SCHEDULE_DATE_INVALID",
  "SCHEDULE_DATE_TOO_EARLY",
  "SCHEDULE_DATE_TOO_SOON",
])

const INVITE_PRIVACY_NAMES = new Set([
  "USER_PRIVACY_RESTRICTED",
  "USER_NOT_MUTUAL_CONTACT",
  "USER_KICKED",
  "USER_BANNED",
])

function operationFailure(name: string, context: FailureContext): SourceError | undefined {
  const op = context.op
  if (name === "USER_ID_INVALID" || name === "USER_INVALID") return noChatFailure(context, true)
  if (PEER_NAMES.has(name)) return noChatFailure(context)
  if (op === "invite") {
    if (name === "USER_ALREADY_PARTICIPANT") {
      if (context.user !== undefined && context.chat !== undefined) return alreadyMember(context.user, context.chat)
    }
    if (INVITE_PRIVACY_NAMES.has(name)) {
      if (context.user !== undefined && context.chat !== undefined) return cannotBeInvited(context.user, context.chat)
    }
    if (name === "CHAT_ADMIN_REQUIRED" || name === "CHAT_WRITE_FORBIDDEN" || name === "CHAT_RESTRICTED") {
      if (context.chat !== undefined) return cannotInvite(context.chat)
    }
  }
  if (MESSAGE_NAMES.has(name)) {
    if (op === "cancelScheduled") {
      if (context.chat !== undefined && context.id !== undefined) return noScheduled(context.chat, context.id)
    }
    if (op === "poll") return undefined
    return messageFailure(context)
  }
  if (op === "createPoll" && POLL_INVALID_NAMES.has(name)) {
    if (context.chat !== undefined) return badPoll(context.chat)
  }
  if (op === "createPoll" && FILE_INVALID_NAMES.has(name)) {
    if (context.chat !== undefined) return badPoll(context.chat)
  }
  if (op === "sendFiles" && FILE_INVALID_NAMES.has(name)) {
    if (context.chat !== undefined) return badFiles(context.chat)
  }
  if (name === "POLL_MEMBER_RESTRICTED" || name === "POLL_COUNTRY_RESTRICTED" || name === "CHAT_SEND_POLL_FORBIDDEN") {
    if (context.chat !== undefined) return cannotPoll(context.chat)
  }
  if (op === "react" && REACTION_INVALID_NAMES.has(name)) {
    if (context.chat !== undefined) return badReaction(context.emoji ?? "", context.chat)
  }
  if (REACTION_INVALID_NAMES.has(name)) {
    if (context.chat !== undefined) return badReaction(context.emoji ?? "", context.chat)
  }
  if (SCHEDULE_TIME_NAMES.has(name)) {
    if (context.chat !== undefined) return badScheduleTime(context.chat)
  }
  if (name === "SCHEDULE_TOO_MUCH") {
    if (context.chat !== undefined) return scheduleFull(context.chat)
  }
  if (name === "CHAT_FORWARDS_RESTRICTED" || name === "MESSAGE_FORWARD_FORBIDDEN") {
    if (context.chat !== undefined) return cannotForward(context.chat)
  }
  if (name === "PIN_RESTRICTED") {
    if (context.chat !== undefined) return cannotPin(context.chat)
  }
  if (WRITE_FORBIDDEN_NAMES.has(name)) {
    if (op === "sendFiles") return writeFailure(context, true)
    if (op === "edit" || op === "remove" || op === "closePoll") return changeFailure(context)
    if (op === "pin" || op === "unpin") {
      if (context.chat !== undefined) return cannotPin(context.chat)
    }
    if (op === "cancelScheduled") {
      if (context.chat !== undefined && context.id !== undefined) return cannotCancel(context.chat, context.id)
    }
    if (op === "createPoll" && name === "CHAT_SEND_POLL_FORBIDDEN") {
      if (context.chat !== undefined) return cannotPoll(context.chat)
    }
    if (op === "invite") {
      if (context.chat !== undefined) return cannotInvite(context.chat)
    }
    if (op === "react") {
      if (context.chat !== undefined) return badReaction(context.emoji ?? "", context.chat)
    }
    return writeFailure(context)
  }
  if (name === "MESSAGE_AUTHOR_REQUIRED" || name === "MESSAGE_EDIT_TIME_EXPIRED" || name === "MESSAGE_DELETE_FORBIDDEN") {
    if (op === "cancelScheduled") {
      if (context.chat !== undefined && context.id !== undefined) return cannotCancel(context.chat, context.id)
    }
    return changeFailure(context)
  }
  if (op === "download") {
    if (name === "FILE_TOO_BIG" || name === "FILE_TOO_LARGE") {
      if (context.maxBytes !== undefined) return fileTooLarge(context.maxBytes)
    }
    if (
      name === "FILE_REFERENCE_EXPIRED" ||
      name === "FILE_REFERENCE_%d_EXPIRED" ||
      name === "FILE_REFERENCE_%d_INVALID" ||
      name === "FILE_REFERENCE_%d_EMPTY" ||
      name === "LOCATION_INVALID" ||
      name === "OFFSET_INVALID" ||
      name === "LIMIT_INVALID"
    ) {
      if (context.chat !== undefined && context.id !== undefined && context.index !== undefined) {
        return noFile(context.chat, context.id, context.index)
      }
    }
  }
  if (name === "CHAT_ADMIN_REQUIRED" && op === "invite") {
    if (context.chat !== undefined) return cannotInvite(context.chat)
  }
  return undefined
}

function waitFailure(name: string, error: unknown, context: FailureContext): SourceError | undefined {
  if (name === "PHONE_NUMBER_FLOOD" || name === "PHONE_PASSWORD_FLOOD") {
    // Telegram gives no wait length for a phone flood, so report one day as a conservative wait.
    return signInWait(86400)
  }
  if (!isWaitName(name)) return undefined
  const seconds = secondsOf(error, name)
  if (seconds === undefined) {
    // A wait without a number cannot be honoured as a shorter wait, so report one day as a conservative wait.
    return context.signIn === true ? signInWait(86400) : mustWait(86400)
  }
  return context.signIn === true ? signInWait(seconds) : mustWait(seconds)
}

/** A Telegram RPC name safe to show, or undefined when it holds anything else. */
export function safeRpcName(name: string): string | undefined {
  return /^[A-Z][A-Z0-9_]{2,63}$/.test(name) ? name : undefined
}

/**
 * Turn one caught error into a plugin refusal. Accepts a signal or a full context as the second argument, and an
 * optional sign-in flag as the third.
 */
export function failureOf(
  error: unknown,
  context?: AbortSignal | FailureContext,
  signInFlag?: boolean,
): SourceError {
  if (error instanceof SourceError) return error
  const held = contextOf(context, signInFlag)
  if (held.signal?.aborted === true || isAbortError(error)) {
    return isWriteOperation(held) ? uncertainOutcome() : stoppedFailure()
  }

  const name = rpcNameOf(error)
  if (name !== undefined) {
    const wait = waitFailure(name, error, held)
    if (wait !== undefined) return wait
  }

  if (held.signIn === true && name !== undefined) {
    const signInRefusal = SIGN_IN_NAMES[name]
    if (signInRefusal !== undefined) return signInRefusal(held)
  }

  if (isSessionGone(error)) return sessionGoneFailure(held)

  if (error instanceof MtPeerNotFoundError) return noChatFailure(held, held.chat === undefined && held.user !== undefined)

  if (name !== undefined) {
    const signInRefusal = SIGN_IN_NAMES[name]
    if (signInRefusal !== undefined) return signInRefusal(held)
    const operation = operationFailure(name, held)
    if (operation !== undefined) return operation
  }

  if (name !== undefined) {
    const safe = safeRpcName(name)
    return failure(
      "UNAVAILABLE",
      safe === undefined ? "Telegram refused the call" : `Telegram refused the call (${safe})`,
      "Try again, then tell the person if it repeats.",
    )
  }
  if (error instanceof MtArgumentError) return schemaFailure()
  if (error instanceof MtUnsupportedError) return held.signIn === true ? noTelegramAccount() : unsupportedFailure()
  if (isConnectionFailure(error)) return isWriteOperation(held) ? uncertainOutcome() : connectionFailure()
  if (isWriteOperation(held)) return uncertainOutcome()
  return failure(
    "UNAVAILABLE",
    "Telegram answered an error this plugin cannot read",
    "Try again, then tell the person if it repeats.",
  )
}
