/**
 * The Telegram provider the plugin runs with: `createTelegram`.
 *
 * It wires the per-alias connections, the real plain-data port and the real sign-in, with one dispose for both. A
 * missing session refuses with NEEDS_SIGN_IN naming the alias's integration: `telegram` for `default`, `telegram-<alias>`
 * for every other alias. This file names no Telegram library.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { cutText } from "../cut.ts"
import { RefusalError } from "../errors.ts"
import type { SharedRegistrationSource } from "../registration.ts"
import { createAdapter } from "./adapter.ts"
import type { ClientOpener } from "./client.ts"
import { createConnections } from "./connections.ts"
import type { TelegramPort } from "./port.ts"
import type { StoredSession, TelegramSignIn } from "./sign-in.ts"
import { createRealSignIn } from "./sign-in-real.ts"

/** The options that wire the real Telegram port and sign-in. */
interface TelegramOptions {
  readonly sessions: (alias: string) => Promise<StoredSession | undefined>
  readonly shared?: SharedRegistrationSource
  readonly ended?: (alias: string) => void | Promise<void>
  readonly open?: ClientOpener
}

/** What the real provider returns: the plain-data port, the sign-in port and one dispose for both. */
interface TelegramProvider {
  readonly port: TelegramPort
  readonly signIn: TelegramSignIn
  dispose(): Promise<void>
}

interface RefusalSpec {
  readonly code: ConstructorParameters<typeof RefusalError>[0]
  readonly what: string
  readonly next: string
  readonly retryAfterSec?: number
}

function refusal(spec: RefusalSpec): RefusalError {
  return new RefusalError(
    spec.code,
    spec.what,
    spec.next,
    spec.retryAfterSec === undefined ? {} : { retryAfterSec: spec.retryAfterSec },
  )
}

/** The refusal for an alias that has no session, on the integration the person signs in to. */
export function needsSignIn(alias: string): RefusalError {
  const integration = accountName("telegram", alias)
  return refusal({
    code: "NEEDS_SIGN_IN",
    what: `the account "${alias}" has no Telegram sign-in (${integration})`,
    next: `Sign in to ${integration} from OpenCode's sign-in screen.`,
  })
}

/** The refusal for a chat id the account cannot see, in the contract's one form. */
export function noChat(chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `no chat has the id ${cutText(chat, 60)}`,
    next: "Run chats_list and pass a chat id from it.",
  })
}

/** The refusal for a user id the account cannot see, in the contract's one form. */
export function noUser(user: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `no person has the id ${cutText(user, 60)}`,
    next: "Run chat_read and pass a sender id from a message.",
  })
}

/** The refusal for a page offset the port did not issue, in the contract's one form. */
export function badOffset(): RefusalError {
  return refusal({
    code: "CURSOR_INVALID",
    what: "the cursor does not name a page of this read",
    next: "Read again without a cursor.",
  })
}

/** The refusal for a read whose page cap ran out before its window ended. */
export function tooWide(read: "history" | "mentions", chat?: string): RefusalError {
  const what =
    read === "history" && chat !== undefined
      ? `the history read for the chat ${cutText(chat, 60)} was too wide to finish`
      : `the ${read} read was too wide to finish`
  const next =
    read === "mentions"
      ? "Use a later since, then read again."
      : "Narrow the time window or the sender filter, then read again."
  return refusal({ code: "TOO_LARGE", what, next })
}

/** The refusal for a history read whose page cap ran out before its limit was met. */
export function historyTooWide(chat: string): RefusalError {
  return tooWide("history", chat)
}

/** The refusal for a mentions read whose chat or page cap ran out before its window ended. */
export function mentionsTooWide(): RefusalError {
  return tooWide("mentions")
}

/** The refusal for a chat Telegram does not let the signed-in user write in, in the contract's one form. */
export function cannotWrite(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account write in the chat ${cutText(chat, 60)}`,
    next: "Ask the person where to send it instead.",
  })
}

/** The refusal for a chat whose messages Telegram does not allow forwarding, in the contract's one form. */
export function cannotForward(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not allow forwarding messages from the chat ${cutText(chat, 60)}`,
    next: "Tell the person; the chat restricts forwarding.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user pin or unpin messages in, in the contract's one form. */
export function cannotPin(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account pin or unpin messages in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; an administrator of the chat can pin or unpin messages.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user send a file in, in the contract's one form. */
export function cannotSendFiles(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account send a file in the chat ${cutText(chat, 60)}`,
    next: "Send the text alone, or tell the person.",
  })
}

/** The refusal for files Telegram does not accept in a chat, in the contract's one form. */
export function badFiles(chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `Telegram does not accept those files in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; nothing was sent.",
  })
}

/** The refusal for a message a chat does not have, in the contract's one form. */
export function noMessage(chat: string, id: number): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `the chat ${cutText(chat, 60)} has no message ${id}`,
    next: "Read the chat with chat_read and pass a message id from it.",
  })
}

/** The refusal for a message that carries no file at a position, in the contract's one form. */
export function noFile(chat: string, id: number, index: number): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `the message ${id} in the chat ${cutText(chat, 60)} has no file ${index}`,
    next: "Read the message and pass the position of one of its files, counted from 0.",
  })
}

/** The refusal for a file larger than the fetch limit, in the contract's one form. */
export function fileTooLarge(limit: number): RefusalError {
  return refusal({
    code: "TOO_LARGE",
    what: `the file is larger than ${limit} bytes`,
    next: "Tell the person; they can open it in Telegram themselves.",
  })
}

/** The refusal for a message Telegram does not let the signed-in user change, in the contract's one form. */
export function cannotChange(chat: string, id: number): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account change the message ${id} in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; they can change it in Telegram themselves.",
  })
}

/** The refusal for a scheduled message a chat's schedule queue does not have, in the contract's one form. */
export function noScheduled(chat: string, id: number): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `the chat ${cutText(chat, 60)} has no scheduled message ${id}`,
    next: "Run scheduled_list for the chat and pass a scheduled id from it.",
  })
}

/** The refusal for a time Telegram does not accept for a scheduled message, in the contract's one form. */
export function badScheduleTime(chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `Telegram does not accept that time for a scheduled message in the chat ${cutText(chat, 60)}`,
    next: "Pass a nearer time, then plan it again.",
  })
}

/** The refusal for a chat whose schedule queue is full, in the contract's one form. */
export function scheduleFull(chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `the chat ${cutText(chat, 60)} already holds as many scheduled messages as Telegram allows`,
    next: "Cancel a scheduled message there, or ask the person.",
  })
}

/** The refusal for a scheduled message Telegram does not let the signed-in user cancel, in the contract's one form. */
export function cannotCancel(chat: string, id: number): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account cancel the scheduled message ${id} in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; they can cancel it in Telegram themselves.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user send a poll in, in the contract's one form. */
export function cannotPoll(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account send a poll in the chat ${cutText(chat, 60)}`,
    next: "Tell the person, or pick a group that allows polls.",
  })
}

/** The refusal for a question or options Telegram does not accept for a poll, in the contract's one form. */
export function badPoll(chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `Telegram does not accept that question or those options for a poll in the chat ${cutText(chat, 60)}`,
    next: "Shorten the question, pass 2 to 10 different options, then plan it again.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user add members to, in the contract's one form. */
export function cannotInvite(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account add members to the chat ${cutText(chat, 60)}`,
    next: "Tell the person; an administrator of the group can invite, or give this account the right to.",
  })
}

/** The refusal for a user whose privacy settings do not let this account add them, in the contract's one form. */
export function cannotBeInvited(user: string, chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `the privacy settings of the user ${cutText(user, 60)} do not let this account add them to the chat ${cutText(chat, 60)}`,
    next: "Tell the person; they can send that user an invite link themselves in Telegram.",
  })
}

/** The refusal for a user who is already a member of the chat, in the contract's one form. */
export function alreadyMember(user: string, chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `the user ${cutText(user, 60)} is already a member of the chat ${cutText(chat, 60)}`,
    next: "Nothing to do; tell the person.",
  })
}

/** The refusal for a reaction Telegram does not accept in a chat, in the contract's one form. */
export function badReaction(emoji: string, chat: string): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: `Telegram does not accept the reaction ${cutText(emoji, 16)} in the chat ${cutText(chat, 60)}`,
    next: "Ask the person for another reaction; a chat's administrators choose which it allows.",
  })
}

/** The refusal for a wait Telegram asked for, in the contract's one form, with the wait in seconds. */
export function mustWait(seconds: number): RefusalError {
  return refusal({
    code: "RATE_LIMITED",
    what: `Telegram asked this account to wait ${seconds} seconds`,
    next: "Wait that long, then plan the message again. Do not retry sooner.",
    retryAfterSec: seconds,
  })
}

/** The refusal after the plugin has begun shutting down. */
export function shuttingDown(): RefusalError {
  return refusal({
    code: "UNAVAILABLE",
    what: "the plugin is shutting down",
    next: "Try again after OpenCode restarts the plugin.",
  })
}

/** The one fixed refusal for a sign-in step that failed for a reason the port did not name. */
export function signInUnavailable(): RefusalError {
  return refusal({
    code: "UNAVAILABLE",
    what: "the sign-in could not be completed",
    next: "Try the sign-in again, and tell the person if it repeats.",
  })
}

const WRONG_CODE_WHAT = "Telegram did not accept that login code"

/** The refusal for a login code Telegram did not accept, in the contract's one form. */
export function wrongCode(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: WRONG_CODE_WHAT,
    next: "Start the sign-in again and enter the new code Telegram sends. Do not guess: Telegram limits wrong tries.",
  })
}

/** True for the wrong-code refusal, read from its code and what sentence rather than its message text. */
export function isWrongCode(error: unknown): boolean {
  return error instanceof RefusalError && error.code === "INPUT_INVALID" && error.what === WRONG_CODE_WHAT
}

/** The refusal for a login code that has expired, in the contract's one form. */
export function codeExpired(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "the login code has expired",
    next: "Start the sign-in again to get a new code.",
  })
}

/** The refusal for a sign-in attempt that has ended, in the contract's one form. */
export function attemptExpired(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "this sign-in attempt has ended",
    next: "Start the sign-in again.",
  })
}

/** The refusal for an account with a two-step password when the form held none, in the contract's one form. */
export function passwordNeeded(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "this account has a two-step password, and the form held none",
    next: "Start the sign-in again and enter the two-step password.",
  })
}

/** The refusal for a two-step password with a character that cannot be sent, in the contract's one form. */
export function badPassword(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "the two-step password holds a character that cannot be sent",
    next: "Type it again on one line.",
  })
}

/** The refusal for a two-step password Telegram did not accept, in the contract's one form. */
export function wrongPassword(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "Telegram did not accept the two-step password",
    next: "Start the sign-in again and enter the two-step password carefully, then the new code Telegram sends. Do not guess: Telegram limits wrong tries.",
  })
}

/** The refusal for a phone number that is not one Telegram accepts, in the contract's one form. */
export function badPhone(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "that is not a phone number Telegram accepts",
    next: "Enter the number in international format, with the country code.",
  })
}

/** The refusal for a phone number Telegram answered is invalid, in the contract's one form. */
export function phoneNumberInvalid(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "Telegram refused that phone number (PHONE_NUMBER_INVALID)",
    next: "Check that it is the number of the Telegram account. If it is right, wait a few minutes and start the sign-in again.",
  })
}

/** The refusal for a phone number Telegram does not let sign in, in the contract's one form. */
export function phoneRefused(): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: "Telegram does not let that phone number sign in",
    next: "Tell the person; only Telegram can lift this.",
  })
}

/** The refusal for a phone number with no Telegram account, in the contract's one form. */
export function noTelegramAccount(): RefusalError {
  return refusal({
    code: "INPUT_INVALID",
    what: "no Telegram account uses that phone number",
    next: "Create the account in Telegram first; this plugin never creates one.",
  })
}

/** The refusal for a Telegram registration Telegram did not accept, in the contract's one form. */
export function badRegistration(kind: "own" | "shared"): RefusalError {
  if (kind === "shared") {
    return refusal({
      code: "UNAVAILABLE",
      what: "Telegram did not accept the deployment's shared Telegram registration",
      next: "Tell the operator of this deployment; nothing you enter can fix it.",
    })
  }
  return refusal({
    code: "INPUT_INVALID",
    what: "Telegram did not accept that Telegram registration",
    next: "Copy both values again from my.telegram.org, then start the sign-in again.",
  })
}

/** The refusal for a sign-in step Telegram asked for that this plugin does not offer, in the contract's one form. */
export function unsupportedStep(): RefusalError {
  return refusal({
    code: "UNAVAILABLE",
    what: "Telegram asked for a sign-in step this plugin does not offer",
    next: "Sign in on one of Telegram's own clients first, then try again.",
  })
}

/** The refusal for a sign-in wait Telegram asked for, in the contract's one form, with the wait in seconds. */
export function signInWait(seconds: number): RefusalError {
  return refusal({
    code: "RATE_LIMITED",
    what: `Telegram asked this account to wait ${seconds} seconds`,
    next: "Wait that long, then start the sign-in again. Do not retry sooner.",
    retryAfterSec: seconds,
  })
}

/** The refusal for a sign-in without an own registration whose shared registration could not be read. */
export function sharedRegistrationUnavailable(): RefusalError {
  return refusal({
    code: "UNAVAILABLE",
    what: "the deployment's shared Telegram registration could not be read, and this sign-in carried no own Telegram registration",
    next: "Start the sign-in again from OpenCode's sign-in screen. If the form now asks for a Telegram registration, enter your own; if this repeats, tell the person who runs the deployment.",
  })
}

/** The refusal for an account whose shared Telegram registration this deployment no longer sets. */
export function noRegistration(alias: string): RefusalError {
  const integration = accountName("telegram", alias)
  return refusal({
    code: "NEEDS_SIGN_IN",
    what: `the account "${alias}" was signed in with a shared Telegram registration that this deployment no longer sets (${integration})`,
    next: `Sign in to ${integration} again from OpenCode's sign-in screen.`,
  })
}

/** The refusal for an account whose shared Telegram registration could not be read from the deployment. */
export function registrationUnavailable(alias: string): RefusalError {
  return refusal({
    code: "UNAVAILABLE",
    what: `the shared Telegram registration for the account "${alias}" could not be read from the deployment`,
    next: "Try again in a moment. The account stays signed in; do not sign in again.",
  })
}

/** The real Telegram provider: the port, the sign-in port and one dispose for both. */
export function createTelegram(
  options: TelegramOptions = { sessions: async () => undefined },
): TelegramProvider {
  const connections = createConnections(options)
  const port = createAdapter(connections)
  const real = createRealSignIn({
    ...(options.open === undefined ? {} : { open: options.open }),
    dropSession: (session) => connections.closeSession(session),
  })
  let disposal: Promise<void> | undefined
  const dispose = (): Promise<void> => {
    if (disposal !== undefined) return disposal
    disposal = (async () => {
      try {
        await real.dispose()
      } catch {
        // Disposing the sign-in attempts never throws.
      }
      try {
        await connections.dispose()
      } catch {
        // Disposing the connections never throws.
      }
    })()
    return disposal
  }
  return { port, signIn: real.signIn, dispose }
}
