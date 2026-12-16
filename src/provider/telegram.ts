/**
 * The Telegram port the plugin runs with: `createTelegram`.
 *
 * The plugin has no sign-in yet; a later change adds it with the real adapter. Until then no account has a session, so
 * every port method refuses every alias with NEEDS_SIGN_IN and names the alias's integration: `telegram` for `default`,
 * `telegram-<alias>` for every other alias. This file names no Telegram library.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { cutText } from "../cut.ts"
import { RefusalError, failure } from "../errors.ts"
import type { TelegramChat, TelegramFolder, TelegramMessage, TelegramNote, TelegramPoll, TelegramPort, TelegramScheduled, TelegramUser } from "./port.ts"
import type { TelegramSignIn } from "./sign-in.ts"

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

/** The refusal for a page offset the port did not issue, in the contract's one form. */
export function badOffset(): RefusalError {
  return refusal({
    code: "CURSOR_INVALID",
    what: "the cursor does not name a page of this read",
    next: "Read again without a cursor.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user write in, in the contract's one form. */
export function cannotWrite(chat: string): RefusalError {
  return refusal({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account write in the chat ${cutText(chat, 60)}`,
    next: "Ask the person where to send it instead.",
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
    next: "Enter the newest code Telegram sent. Do not guess: Telegram limits wrong tries.",
  })
}

/** True for the wrong-code refusal, read from its code and what sentence rather than its message text. */
export function isWrongCode(error: unknown): boolean {
  return error instanceof SourceError && error.code === "INPUT_INVALID" && error.what === WRONG_CODE_WHAT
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
    next: "Start the sign-in again and enter it carefully. Do not guess: Telegram limits wrong tries.",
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

/** The refusal for an account whose shared Telegram registration this deployment no longer sets. */
export function noRegistration(alias: string): RefusalError {
  const integration = accountName("telegram", alias)
  return refusal({
    code: "NEEDS_SIGN_IN",
    what: `the account "${alias}" was signed in with a shared Telegram registration that this deployment no longer sets (${integration})`,
    next: `Sign in to ${integration} again from OpenCode's sign-in screen.`,
  })
}

/** The sign-in port this build has. The real adapter arrives in a later change. */
export function createSignIn(): TelegramSignIn {
  return {
    async begin(): Promise<never> {
      throw failure("UNAVAILABLE", "this build cannot reach Telegram yet", "Wait for the next change of this plugin.")
    },
    async signOut(): Promise<void> {
      throw failure("UNAVAILABLE", "this build cannot reach Telegram yet", "Wait for the next change of this plugin.")
    },
  }
}

/** The Telegram port the plugin runs with. No account has a session until a later change adds sign-in. */
export function createTelegram(): TelegramPort {
  return {
    async user(alias: string): Promise<TelegramUser> {
      throw needsSignIn(alias)
    },
    async chats(alias: string): Promise<{ readonly chats: readonly TelegramChat[]; readonly next?: string }> {
      throw needsSignIn(alias)
    },
    async chat(alias: string): Promise<TelegramChat | undefined> {
      throw needsSignIn(alias)
    },
    async history(alias: string): Promise<readonly TelegramMessage[]> {
      throw needsSignIn(alias)
    },
    async newer(alias: string): Promise<readonly TelegramMessage[]> {
      throw needsSignIn(alias)
    },
    async message(alias: string): Promise<TelegramMessage | undefined> {
      throw needsSignIn(alias)
    },
    async download(alias: string): Promise<Uint8Array> {
      throw needsSignIn(alias)
    },
    async search(alias: string): Promise<{ readonly messages: readonly TelegramMessage[]; readonly next?: string }> {
      throw needsSignIn(alias)
    },
    async thread(alias: string): Promise<readonly TelegramMessage[]> {
      throw needsSignIn(alias)
    },
    async mentions(alias: string): Promise<{ readonly messages: readonly TelegramMessage[]; readonly next?: string }> {
      throw needsSignIn(alias)
    },
    async folders(alias: string): Promise<readonly TelegramFolder[]> {
      throw needsSignIn(alias)
    },
    async folderChats(alias: string): Promise<readonly TelegramChat[] | undefined> {
      throw needsSignIn(alias)
    },
    async watch(alias: string, _listener: (note: TelegramNote) => void): Promise<() => void> {
      throw needsSignIn(alias)
    },
    async send(alias: string): Promise<{ readonly id: number; readonly date: number }> {
      throw needsSignIn(alias)
    },
    async sendFiles(alias: string): Promise<{ readonly ids: readonly number[]; readonly date: number }> {
      throw needsSignIn(alias)
    },
    async edit(alias: string): Promise<{ readonly date: number }> {
      throw needsSignIn(alias)
    },
    async remove(alias: string): Promise<void> {
      throw needsSignIn(alias)
    },
    async markRead(alias: string): Promise<void> {
      throw needsSignIn(alias)
    },
    async saveDraft(alias: string): Promise<void> {
      throw needsSignIn(alias)
    },
    async react(alias: string): Promise<void> {
      throw needsSignIn(alias)
    },
    async schedule(alias: string): Promise<{ readonly id: number; readonly sendAt: number }> {
      throw needsSignIn(alias)
    },
    async scheduled(alias: string): Promise<readonly TelegramScheduled[]> {
      throw needsSignIn(alias)
    },
    async cancelScheduled(alias: string): Promise<void> {
      throw needsSignIn(alias)
    },
    async createPoll(alias: string): Promise<{ readonly id: number; readonly date: number }> {
      throw needsSignIn(alias)
    },
    async poll(alias: string): Promise<TelegramPoll | undefined> {
      throw needsSignIn(alias)
    },
    async invite(alias: string): Promise<void> {
      throw needsSignIn(alias)
    },
  }
}
