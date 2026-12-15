/**
 * The Telegram port the plugin runs with: `createTelegram`.
 *
 * The plugin has no sign-in yet; a later change adds it with the real adapter. Until then no account has a session, so
 * every port method refuses every alias with NEEDS_SIGN_IN and names the alias's integration: `telegram` for `default`,
 * `telegram-<alias>` for every other alias. This file names no Telegram library and no Telegram address.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { cutText } from "../cut.ts"
import type { TelegramChat, TelegramFolder, TelegramMessage, TelegramNote, TelegramPoll, TelegramPort, TelegramScheduled, TelegramUser } from "./port.ts"

/** The refusal for an alias that has no session, on the integration the person signs in to. */
export function needsSignIn(alias: string): SourceError {
  const integration = accountName("telegram", alias)
  return new SourceError({
    code: "NEEDS_SIGN_IN",
    what: `the account "${alias}" has no Telegram sign-in (${integration})`,
    next: `Wait for a version of this plugin that offers sign-in, then sign in to ${integration} from OpenCode's sign-in screen.`,
  })
}

/** The refusal for a chat id the account cannot see, in the contract's one form. */
export function noChat(chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `no chat has the id ${cutText(chat, 60)}`,
    next: "Run chats_list and pass a chat id from it.",
  })
}

/** The refusal for a page offset the port did not issue, in the contract's one form. */
export function badOffset(): SourceError {
  return new SourceError({
    code: "CURSOR_INVALID",
    what: "the cursor does not name a page of this read",
    next: "Read again without a cursor.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user write in, in the contract's one form. */
export function cannotWrite(chat: string): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account write in the chat ${cutText(chat, 60)}`,
    next: "Ask the person where to send it instead.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user send a file in, in the contract's one form. */
export function cannotSendFiles(chat: string): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account send a file in the chat ${cutText(chat, 60)}`,
    next: "Send the text alone, or tell the person.",
  })
}

/** The refusal for files Telegram does not accept in a chat, in the contract's one form. */
export function badFiles(chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `Telegram does not accept those files in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; nothing was sent.",
  })
}

/** The refusal for a message a chat does not have, in the contract's one form. */
export function noMessage(chat: string, id: number): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `the chat ${cutText(chat, 60)} has no message ${id}`,
    next: "Read the chat with chat_read and pass a message id from it.",
  })
}

/** The refusal for a message that carries no file at a position, in the contract's one form. */
export function noFile(chat: string, id: number, index: number): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `the message ${id} in the chat ${cutText(chat, 60)} has no file ${index}`,
    next: "Read the message and pass the position of one of its files, counted from 0.",
  })
}

/** The refusal for a file larger than the fetch limit, in the contract's one form. */
export function fileTooLarge(limit: number): SourceError {
  return new SourceError({
    code: "TOO_LARGE",
    what: `the file is larger than ${limit} bytes`,
    next: "Tell the person; they can open it in Telegram themselves.",
  })
}

/** The refusal for a message Telegram does not let the signed-in user change, in the contract's one form. */
export function cannotChange(chat: string, id: number): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account change the message ${id} in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; they can change it in Telegram themselves.",
  })
}

/** The refusal for a scheduled message a chat's schedule queue does not have, in the contract's one form. */
export function noScheduled(chat: string, id: number): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `the chat ${cutText(chat, 60)} has no scheduled message ${id}`,
    next: "Run scheduled_list for the chat and pass a scheduled id from it.",
  })
}

/** The refusal for a time Telegram does not accept for a scheduled message, in the contract's one form. */
export function badScheduleTime(chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `Telegram does not accept that time for a scheduled message in the chat ${cutText(chat, 60)}`,
    next: "Pass a nearer time, then plan it again.",
  })
}

/** The refusal for a chat whose schedule queue is full, in the contract's one form. */
export function scheduleFull(chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `the chat ${cutText(chat, 60)} already holds as many scheduled messages as Telegram allows`,
    next: "Cancel a scheduled message there, or ask the person.",
  })
}

/** The refusal for a scheduled message Telegram does not let the signed-in user cancel, in the contract's one form. */
export function cannotCancel(chat: string, id: number): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account cancel the scheduled message ${id} in the chat ${cutText(chat, 60)}`,
    next: "Tell the person; they can cancel it in Telegram themselves.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user send a poll in, in the contract's one form. */
export function cannotPoll(chat: string): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account send a poll in the chat ${cutText(chat, 60)}`,
    next: "Tell the person, or pick a group that allows polls.",
  })
}

/** The refusal for a question or options Telegram does not accept for a poll, in the contract's one form. */
export function badPoll(chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `Telegram does not accept that question or those options for a poll in the chat ${cutText(chat, 60)}`,
    next: "Shorten the question, pass 2 to 10 different options, then plan it again.",
  })
}

/** The refusal for a chat Telegram does not let the signed-in user add members to, in the contract's one form. */
export function cannotInvite(chat: string): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `Telegram does not let this account add members to the chat ${cutText(chat, 60)}`,
    next: "Tell the person; an administrator of the group can invite, or give this account the right to.",
  })
}

/** The refusal for a user whose privacy settings do not let this account add them, in the contract's one form. */
export function cannotBeInvited(user: string, chat: string): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: `the privacy settings of the user ${cutText(user, 60)} do not let this account add them to the chat ${cutText(chat, 60)}`,
    next: "Tell the person; they can send that user an invite link themselves in Telegram.",
  })
}

/** The refusal for a user who is already a member of the chat, in the contract's one form. */
export function alreadyMember(user: string, chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `the user ${cutText(user, 60)} is already a member of the chat ${cutText(chat, 60)}`,
    next: "Nothing to do; tell the person.",
  })
}

/** The refusal for a reaction Telegram does not accept in a chat, in the contract's one form. */
export function badReaction(emoji: string, chat: string): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: `Telegram does not accept the reaction ${cutText(emoji, 16)} in the chat ${cutText(chat, 60)}`,
    next: "Ask the person for another reaction; a chat's administrators choose which it allows.",
  })
}

/** The refusal for a wait Telegram asked for, in the contract's one form, with the wait in seconds. */
export function mustWait(seconds: number): SourceError {
  return new SourceError({
    code: "RATE_LIMITED",
    what: `Telegram asked this account to wait ${seconds} seconds`,
    next: "Wait that long, then plan the message again. Do not retry sooner.",
    retryAfterSec: seconds,
  })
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
