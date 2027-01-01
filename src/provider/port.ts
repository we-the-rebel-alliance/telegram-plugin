/** The Telegram user an account is signed in as. Plain data; it never carries a phone number. */
export interface TelegramUser {
  /** Telegram's user id, as a decimal string. */
  readonly id: string
  /** The person's name as Telegram gives it: first and last name joined. May be empty. */
  readonly name: string
  /** The public username, without `@`, when the person has one. */
  readonly username?: string
}

/** The kind of a chat as Telegram sees it. */
export type ChatKind = "self" | "user" | "bot" | "group" | "supergroup" | "channel"

/** One chat of an account. Plain data; a chat carries no content beyond its newest activity time. */
export interface TelegramChat {
  /** True for a chat that is private whatever its kind says, such as the direct messages of a channel. */
  readonly restricted?: true
  /** True when the chat is archived. */
  readonly archived?: true
  /** True when the chat is muted. */
  readonly muted?: true
  /** The signed decimal chat id: a user id as it is, a basic group as `-<id>`, and a supergroup or channel as `-(1000000000000 + id)`. */
  readonly id: string
  /** The chat's kind. */
  readonly kind: ChatKind
  /** A person's name, or the group's or channel's title; `Saved Messages` for the chat with oneself. */
  readonly title: string
  /** The public username without `@`, when the chat has one. */
  readonly username?: string
  /** The unread message count. */
  readonly unread: number
  /** The unread mention count. */
  readonly mentions: number
  /** The date of the chat's newest message by id, in Unix seconds, when the chat has one. */
  readonly lastMessageAt?: number
  /** The member count, for a group, supergroup or channel when Telegram gives one. */
  readonly members?: number
  /** True for a supergroup that has forum topics. */
  readonly forum?: boolean
  /** False when the signed-in user may not send a message there, such as a channel they cannot post in or a group that restricts them. Absent means they may. */
  readonly canSend?: boolean
  /** False when the signed-in user may not send a file there. Absent means they may, as far as the port knows. */
  readonly canSendFiles?: boolean
  /** False when the signed-in user may not add members there. Absent means they may, as far as the port knows. */
  readonly canInvite?: boolean
}

/** The kind of a file on a message, as metadata only. */
export type FileKind = "photo" | "document" | "audio" | "voice" | "video" | "video_note" | "sticker" | "animation"

/** A file on a message, as metadata only. A message never carries a file's bytes; `download` is the only port member that answers them. */
export interface TelegramFile {
  /** The file's kind. */
  readonly kind: FileKind
  /** The file name, for a document or a named media file. A photo has none. */
  readonly name?: string
  /** The MIME type, when Telegram gives one. A photo has none. */
  readonly mime?: string
  /** The file size in bytes, when Telegram gives one. */
  readonly size?: number
}

/** The sender of a message. Plain data; it never carries a phone number. */
export interface TelegramSender {
  /** The sender's user id as a decimal string. */
  readonly id: string
  /** The sender's name, as Telegram gives it. May be empty. */
  readonly name: string
  /** The sender's public username without `@`, when the sender has one. */
  readonly username?: string
}

/** One message of a chat, as plain data. It never carries a file's bytes; `download` is the only port member that answers them. */
export interface TelegramMessage {
  /** The signed decimal chat id the message belongs to. */
  readonly chatId: string
  /** The message id within its chat's id sequence. */
  readonly id: number
  /** The message time in Unix seconds. */
  readonly date: number
  /** The time of the last edit in Unix seconds, when the message was edited. */
  readonly editedAt?: number
  /** True when the signed-in user sent it. */
  readonly out: boolean
  /** The sender, when Telegram gives one. */
  readonly from?: TelegramSender
  /** The text or the caption; may be empty. */
  readonly text: string
  /** The id of the message this one replies to, when it is a reply. */
  readonly replyToId?: number
  /** The top message of the thread or the forum topic this message sits in. */
  readonly threadId?: number
  /** On a thread's top message: how many replies or comments it has. */
  readonly replies?: number
  /** True when the message mentions the signed-in user. */
  readonly mentioned: boolean
  /** The files on the message, as metadata only. Empty when there are none. */
  readonly files: readonly TelegramFile[]
}

/**
 * One message waiting in a chat's schedule queue, as plain data. `id` is the id in that chat's own schedule queue
 * sequence, not a message id; `sendAt` is Unix seconds.
 */
export interface TelegramScheduled {
  /** The signed decimal chat id whose queue holds this message. */
  readonly chatId: string
  /** The id in that chat's own schedule queue sequence, not a message id. */
  readonly id: number
  /** When Telegram will send the message, in Unix seconds. */
  readonly sendAt: number
  /** True when the signed-in user scheduled it. */
  readonly out: boolean
  /** The sender, when Telegram gives one. */
  readonly from?: TelegramSender
  /** The text of the message; may be empty. */
  readonly text: string
  /** The files on the message, as metadata only. Empty when there are none. */
  readonly files: readonly TelegramFile[]
}

/**
 * One poll and its results as they stand. `voters` and `totalVoters` are absent when Telegram hides the results. It
 * carries no voter's name and no field that says how this account voted.
 */
export interface TelegramPoll {
  /** The poll's question. */
  readonly question: string
  /** The possible answers in order, each with its voter count when Telegram gives one. */
  readonly options: readonly { readonly text: string; readonly voters?: number }[]
  /** How many users voted in all, when Telegram gives it. */
  readonly totalVoters?: number
  /** True when the poll no longer takes votes. */
  readonly closed: boolean
  /** True when each person may choose more than one answer. */
  readonly multiple: boolean
  /** True when votes are anonymous; false when everyone can see who voted for what. */
  readonly anonymous: boolean
  /** True when the poll is a quiz. */
  readonly quiz: boolean
}

/** One dialog folder of an account. */
export interface TelegramFolder {
  /** The folder's integer id. */
  readonly id: number
  /** The folder's title. */
  readonly title: string
}

/** What the port tells about one new message: where it is, who sent it and whether it mentions the signed-in user. It has no text, no title and no name, by type. */
export interface TelegramNote {
  /** The signed decimal chat id the message is in. */
  readonly chatId: string
  /** The sender's user id as a decimal string, when Telegram gives one. */
  readonly fromId?: string
  /** True when the message mentions the signed-in user. */
  readonly mentioned: boolean
}

/**
 * Everything the handlers need from Telegram. Every method takes the account alias and an optional abort signal.
 * There is no member that votes, creates a chat, joins a chat or leaves a chat.
 */
/** A watch subscription: call it to stop; `stillCurrent` checks the exact owning session where the port can tell. */
export interface WatchStop {
  (): void
  /** Whether this watch still belongs to the current stored session; absent on ports without a session lease. */
  readonly stillCurrent?: () => Promise<boolean>
}

export interface TelegramPort {
  /**
   * Run one operation bound to the alias's exact current session. Every port call through the bound port checks the
   * stored session still matches before dispatch and refuses with ACCOUNT_MISMATCH when it changed.
   */
  withSession<T>(
    alias: string,
    signal: AbortSignal | undefined,
    action: (port: TelegramPort) => Promise<T>,
  ): Promise<T>
  /** Who the alias's session is signed in as. Refuses with NEEDS_SIGN_IN when the alias has no session. It reads no content. */
  user(alias: string, signal?: AbortSignal): Promise<TelegramUser>
  /** The account's chats by recency, newest activity first. `offset` is the previous page's `next`; an `offset` the port did not issue rejects with `badOffset()` (CURSOR_INVALID). Refuses with NEEDS_SIGN_IN when the alias has no session. */
  chats(alias: string, input: { readonly limit: number; readonly offset?: string }, signal?: AbortSignal): Promise<{ readonly chats: readonly TelegramChat[]; readonly next?: string }>
  /** One chat by id or by username (lower case, no `@`); undefined when the account cannot see one. Refuses with NEEDS_SIGN_IN when the alias has no session. */
  chat(alias: string, ref: { readonly id: string } | { readonly username: string }, signal?: AbortSignal): Promise<TelegramChat | undefined>
  /** One chat's messages, newest first. `beforeId` and `afterId` are strict. `since` and `until` are Unix seconds, inclusive. `fromId` keeps one sender. Refuses with NEEDS_SIGN_IN when the alias has no session and with INPUT_INVALID for a chat it cannot see. */
  history(alias: string, input: { readonly chat: string; readonly limit: number; readonly beforeId?: number; readonly afterId?: number; readonly since?: number; readonly until?: number; readonly fromId?: string }, signal?: AbortSignal): Promise<readonly TelegramMessage[]>
  /** The messages of one chat in ascending message id order, at most `limit`. `afterId` is strict. With `since` and no `afterId`, the answer starts at the first message by id dated at or after `since`, and every message with a higher id follows whatever its date. Refuses with NEEDS_SIGN_IN when the alias has no session and with INPUT_INVALID for a chat it cannot see. */
  newer(alias: string, input: { readonly chat: string; readonly limit: number; readonly afterId?: number; readonly since?: number }, signal?: AbortSignal): Promise<readonly TelegramMessage[]>
  /** One message, or undefined when the chat has none with that id. Refuses with NEEDS_SIGN_IN when the alias has no session and with INPUT_INVALID for a chat it cannot see. */
  message(alias: string, input: { readonly chat: string; readonly id: number }, signal?: AbortSignal): Promise<TelegramMessage | undefined>
  /**
   * Fetches the bytes of one file of one message as a copy. `index` is the file's position in the message's `files`. It
   * never answers more than `maxBytes` bytes and never a part of a larger file: a file with more bytes is refused with
   * TOO_LARGE as soon as the port knows. The plugin never retries it. Refuses with NEEDS_SIGN_IN when the alias has no session,
   * INPUT_INVALID for a chat it cannot see, a message the chat does not have and a message with no file at that index,
   * TOO_LARGE for a file over `maxBytes`, and RATE_LIMITED with `retryAfterSec`.
   */
  download(
    alias: string,
    input: { readonly chat: string; readonly id: number; readonly index: number; readonly maxBytes: number },
    signal?: AbortSignal,
  ): Promise<Uint8Array>
  /** Search, newest first: inside `chat`, or across every chat without one. `fromId` needs `chat`. `offset` is the previous page's `next`; an `offset` the port did not issue rejects with `badOffset()` (CURSOR_INVALID). Refuses with NEEDS_SIGN_IN when the alias has no session. */
  search(alias: string, input: { readonly query: string; readonly chat?: string; readonly fromId?: string; readonly since?: number; readonly until?: number; readonly limit: number; readonly offset?: string }, signal?: AbortSignal): Promise<{ readonly messages: readonly TelegramMessage[]; readonly next?: string }>
  /** The replies under one top message (a reply thread, a forum topic, or a channel post's comments, which carry the discussion group's chat id), newest first. `beforeId` is strict. Refuses with NEEDS_SIGN_IN when the alias has no session and with INPUT_INVALID for a chat it cannot see. */
  thread(alias: string, input: { readonly chat: string; readonly rootId: number; readonly limit: number; readonly beforeId?: number }, signal?: AbortSignal): Promise<readonly TelegramMessage[]>
  /** The messages that mention the signed-in user, across chats, newest first, with `date >= since`. `offset` is the previous page's `next`; an `offset` the port did not issue rejects with `badOffset()` (CURSOR_INVALID). Refuses with NEEDS_SIGN_IN when the alias has no session. */
  mentions(alias: string, input: { readonly since: number; readonly limit: number; readonly offset?: string }, signal?: AbortSignal): Promise<{ readonly messages: readonly TelegramMessage[]; readonly next?: string }>
  /** The account's folders. Refuses with NEEDS_SIGN_IN when the alias has no session. */
  folders(alias: string, signal?: AbortSignal): Promise<readonly TelegramFolder[]>
  /** The chats one folder shows at the call, by Telegram's rules for that folder; undefined when the account has no folder with that id. Refuses with NEEDS_SIGN_IN when the alias has no session. */
  folderChats(alias: string, input: { readonly folder: number }, signal?: AbortSignal): Promise<readonly TelegramChat[] | undefined>
  /**
   * Tells `listener` about each new message of the account, incoming or outgoing, on the alias's one connection, until
   * the returned function is called. Notes are best effort: none is replayed after a gap. Refuses with NEEDS_SIGN_IN
   * when the alias has no session.
   */
  watch(alias: string, listener: (note: TelegramNote) => void, signal?: AbortSignal, onInvalid?: () => void): Promise<WatchStop>
  /**
   * Sends one text message to one chat as the signed-in user and answers the new message's id and its time in Unix
   * seconds. `replyToId` is the message it replies to; `topicId` is the forum topic it sits in. It never retries.
   * Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see,
   * PERMISSION_DENIED when Telegram does not let the user write there, and RATE_LIMITED with `retryAfterSec` when
   * Telegram asks for a wait.
   */
  send(
    alias: string,
    input: { readonly chat: string; readonly text: string; readonly replyToId?: number; readonly topicId?: number },
    signal?: AbortSignal,
  ): Promise<{ readonly id: number; readonly date: number }>
  /**
   * Sends 1 to 10 files to one chat as the signed-in user in one send, each as a document with its bytes unchanged and
   * its name, in the order given, with the caption on the first file. It answers the new messages' ids in the same order
   * and the time in Unix seconds. It sends each file once and the plugin never retries the call. Refuses with NEEDS_SIGN_IN when the alias
   * has no session, INPUT_INVALID for a chat it cannot see and for files Telegram does not accept, PERMISSION_DENIED
   * when Telegram does not let the user write or send a file there, and RATE_LIMITED with `retryAfterSec`.
   */
  sendFiles(
    alias: string,
    input: {
      readonly chat: string
      readonly caption: string
      readonly files: readonly { readonly name: string; readonly bytes: Uint8Array }[]
    },
    signal?: AbortSignal,
  ): Promise<{ readonly ids: readonly number[]; readonly date: number }>
  /**
   * Replaces the text of one message and answers the edit time in Unix seconds. It never retries. Refuses with
   * NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see or a message the chat does not
   * have, PERMISSION_DENIED when Telegram does not let the user edit that message (someone else's, too old, or a chat
   * the user may not write in), and RATE_LIMITED with `retryAfterSec`.
   */
  edit(
    alias: string,
    input: { readonly chat: string; readonly id: number; readonly text: string },
    signal?: AbortSignal,
  ): Promise<{ readonly date: number }>
  /**
   * Deletes one message for everyone in the chat. It never retries. Refuses with NEEDS_SIGN_IN when the alias has no
   * session, INPUT_INVALID for a chat it cannot see or a message the chat does not have, PERMISSION_DENIED when Telegram
   * does not let the user delete it, and RATE_LIMITED with `retryAfterSec`.
   */
  remove(
    alias: string,
    input: { readonly chat: string; readonly id: number },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Marks the chat's messages with an id up to and including `maxId` as read. It says nothing about unread mentions.
   * It never retries. Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see,
   * and RATE_LIMITED with `retryAfterSec` when Telegram asks for a wait.
   */
  markRead(
    alias: string,
    input: { readonly chat: string; readonly maxId: number },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Saves the text as the chat's one draft, replacing any draft there; sends nothing. It never retries. Refuses with
   * NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see, PERMISSION_DENIED when
   * Telegram does not let the user write there, and RATE_LIMITED with `retryAfterSec` when Telegram asks for a wait.
   */
  saveDraft(
    alias: string,
    input: { readonly chat: string; readonly text: string },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Sets the signed-in user's own reaction on one message to that one emoji, replacing any reaction the user had
   * there; with no `emoji` it removes the user's own reaction, and succeeds when there was none. It never retries.
   * Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see, for a message the
   * chat does not have and for a reaction Telegram does not accept in that chat, and RATE_LIMITED with `retryAfterSec`.
   */
  react(
    alias: string,
    input: { readonly chat: string; readonly id: number; readonly emoji?: string },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Puts one text message in the chat's schedule queue, for Telegram to send at `sendAt` in Unix seconds, and answers
   * its id in that queue. It sends nothing now and never retries. Refuses with NEEDS_SIGN_IN when the alias has no
   * session, INPUT_INVALID for a chat it cannot see, for a time Telegram does not accept and for a full queue,
   * PERMISSION_DENIED when Telegram does not let the user write there, and RATE_LIMITED with `retryAfterSec`.
   */
  schedule(
    alias: string,
    input: { readonly chat: string; readonly text: string; readonly sendAt: number },
    signal?: AbortSignal,
  ): Promise<{ readonly id: number; readonly sendAt: number }>
  /**
   * The whole schedule queue of one chat, soonest first. Refuses with NEEDS_SIGN_IN when the alias has no session and
   * with INPUT_INVALID for a chat it cannot see.
   */
  scheduled(
    alias: string,
    input: { readonly chat: string },
    signal?: AbortSignal,
  ): Promise<readonly TelegramScheduled[]>
  /**
   * Takes one message out of the chat's schedule queue, so it is never sent. It never retries. Refuses with
   * NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see or a queue with no such id,
   * PERMISSION_DENIED when Telegram does not let the user remove it, and RATE_LIMITED with `retryAfterSec`.
   */
  cancelScheduled(
    alias: string,
    input: { readonly chat: string; readonly id: number },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Sends one poll to one chat as the signed-in user and answers the new message's id and its time in Unix seconds. It
   * casts no vote and never retries. Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat
   * it cannot see and for a question or options Telegram does not accept, PERMISSION_DENIED when Telegram does not let
   * the user send a poll there, and RATE_LIMITED with `retryAfterSec`.
   */
  createPoll(
    alias: string,
    input: {
      readonly chat: string
      readonly question: string
      readonly options: readonly string[]
      readonly multiple: boolean
      readonly anonymous: boolean
    },
    signal?: AbortSignal,
  ): Promise<{ readonly id: number; readonly date: number }>
  /**
   * The poll on one message with its results as they stand; undefined when the chat has no such message or the message
   * carries no poll. It casts no vote. Refuses with NEEDS_SIGN_IN when the alias has no session and with INPUT_INVALID
   * for a chat it cannot see.
   */
  poll(
    alias: string,
    input: { readonly chat: string; readonly id: number },
    signal?: AbortSignal,
  ): Promise<TelegramPoll | undefined>
  /**
   * Adds one user, by user id, to one existing group as the signed-in user. Where Telegram lets the inviter choose how
   * many earlier messages the new member is shown, it shows none. It never retries, and it treats a user Telegram
   * reports as not added as a refusal. Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a
   * chat or a user it cannot see and for a user who is already a member, PERMISSION_DENIED when Telegram does not let
   * the signed-in user add members there, or when the user's privacy settings do not let this account add them, and
   * RATE_LIMITED with `retryAfterSec`.
   */
  invite(
    alias: string,
    input: { readonly chat: string; readonly user: string },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Forwards one message from `fromChat` to `toChat` as the signed-in user and answers the new message's id and time in
   * Unix seconds. It never retries. Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat
   * it cannot see or a message the source chat does not have, PERMISSION_DENIED when Telegram forbids forwarding from
   * the source chat or writing in the target chat, and RATE_LIMITED with `retryAfterSec`.
   */
  forward(
    alias: string,
    input: { readonly fromChat: string; readonly toChat: string; readonly id: number },
    signal?: AbortSignal,
  ): Promise<{ readonly id: number; readonly date: number }>
  /**
   * Pins one message in a chat as the signed-in user. It never retries. Refuses with NEEDS_SIGN_IN when the alias has
   * no session, INPUT_INVALID for a chat it cannot see or a message the chat does not have, PERMISSION_DENIED when
   * Telegram does not let the user pin messages there, and RATE_LIMITED with `retryAfterSec`.
   */
  pin(
    alias: string,
    input: { readonly chat: string; readonly id: number; readonly notify?: boolean },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Unpins one message in a chat as the signed-in user. It never retries. Refuses with NEEDS_SIGN_IN when the alias has
   * no session, INPUT_INVALID for a chat it cannot see or a message the chat does not have, PERMISSION_DENIED when
   * Telegram does not let the user unpin messages there, and RATE_LIMITED with `retryAfterSec`.
   */
  unpin(
    alias: string,
    input: { readonly chat: string; readonly id: number },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Archives or unarchives one chat for the signed-in user. It never retries. Refuses with NEEDS_SIGN_IN when the alias
   * has no session, INPUT_INVALID for a chat it cannot see, and RATE_LIMITED with `retryAfterSec`.
   */
  archive(
    alias: string,
    input: { readonly chat: string; readonly archived: boolean },
    signal?: AbortSignal,
  ): Promise<void>
  /**
   * Closes one open poll sent by the signed-in user permanently and answers the closed poll results. It never retries.
   * Refuses with NEEDS_SIGN_IN when the alias has no session, INPUT_INVALID for a chat it cannot see or a message
   * without an open poll, PERMISSION_DENIED when Telegram does not let the user close that poll, and RATE_LIMITED with
   * `retryAfterSec`.
   */
  closePoll(
    alias: string,
    input: { readonly chat: string; readonly id: number },
    signal?: AbortSignal,
  ): Promise<TelegramPoll>
}
