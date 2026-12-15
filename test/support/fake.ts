/**
 * The two synthetic Telegram accounts the tests and the conformance fixture use: `personal` and `work`.
 *
 * Every person, chat, folder and message is invented and has no phone number, login code, session or registration
 * value. The fake answers the Telegram port with fixed plain data and no network. It records every call it receives,
 * and reads never change its data, so unread counts stay true. The fake itself does not hide the service chat; the
 * login-code guard does.
 *
 * Telegram facts this fake follows, read on 15 December 2026; nothing here was checked against a live account:
 *
 * - Login codes arrive from the service notifications user, id 777000:
 *   https://core.telegram.org/api/auth and https://core.telegram.org/constructor/updateServiceNotification.
 * - A dialog carries `unread_count`, `unread_mentions_count` and `top_message`, and dialogs list by recency:
 *   https://core.telegram.org/constructor/dialog and https://core.telegram.org/method/messages.getDialogs.
 * - History answers newest first; `max_id` and `min_id` are strict bounds; a limit is typically 1 to 100:
 *   https://core.telegram.org/method/messages.getHistory and https://core.telegram.org/api/offsets. Only
 *   `messages.readHistory` and `channels.readHistory` mark a chat read, so a read through this port never changes an
 *   unread count.
 * - All private chats and basic groups of one account share one message id sequence; each supergroup and channel has
 *   its own: https://core.telegram.org/api/channel and https://core.telegram.org/api/updates. A message `date` is whole
 *   seconds.
 * - Search inside one chat takes a query, a sender, a date window and a thread id. Search across chats takes a query
 *   and a date window and has no sender filter: https://core.telegram.org/method/messages.search and
 *   https://core.telegram.org/method/messages.searchGlobal.
 * - A thread's id is the id of its top message. A reply carries `reply_to_msg_id` and `reply_to_top_id`. A forum
 *   topic's id is the id of the service message that created it; the General topic is id 1. A channel post's comments
 *   live in a linked discussion supergroup, as the thread of the post's copy there:
 *   https://core.telegram.org/api/threads, https://core.telegram.org/api/forum and
 *   https://core.telegram.org/api/discussion.
 * - A message that mentions the signed-in user carries `mentioned`: https://core.telegram.org/api/mentions.
 * - Folders are dialog filters with an integer id and a title of at most 12 characters:
 *   https://core.telegram.org/api/folders and https://core.telegram.org/constructor/dialogFilter.
 * - Chat ids are one signed decimal string: a user id as it is, a basic group as `-<id>`, and a supergroup or channel
 *   as `-(1000000000000 + id)`: https://core.telegram.org/api/bots/ids. Usernames are `a-z`, `0-9` and `_`, compared
 *   without case: https://core.telegram.org/method/account.updateUsername. Saved Messages is the chat with oneself:
 *   https://core.telegram.org/api/saved-messages.
 * - A document has a MIME type, a size and attributes: a file name, voice, video, round video, sticker, animation. A
 *   photo has no file name and no MIME type. In an album each file is its own message:
 *   https://core.telegram.org/constructor/document and https://core.telegram.org/type/DocumentAttribute.
 */
import type {
  ChatKind,
  TelegramChat,
  TelegramFile,
  TelegramFolder,
  TelegramMessage,
  TelegramPort,
  TelegramSender,
  TelegramUser,
} from "../../src/provider/port.ts"
import { badOffset, needsSignIn, noChat } from "../../src/provider/telegram.ts"

/** The synthetic user behind the `personal` account. */
export const PERSONAL_USER: TelegramUser = { id: "1000001", name: "Ana Example", username: "anaexample" }

/** The synthetic user behind the `work` account. */
export const WORK_USER: TelegramUser = { id: "1000002", name: "Bo Example" }

/** The login-code text the service chat carries. It is not a real login code. */
export const SERVICE_TEXT = "Login code: NOT-A-REAL-CODE"

/** A word the service chat message shares with ordinary fake messages. */
export const SHARED_WORD = "code"

/** The invented senders the fake messages name. */
const ANA: TelegramSender = { id: "1000001", name: "Ana Example", username: "anaexample" }
const BO: TelegramSender = { id: "1000002", name: "Bo Example" }
const KAI: TelegramSender = { id: "2000101", name: "Kai Example", username: "kaiexample" }
const LEE: TelegramSender = { id: "2000104", name: "Lee Example", username: "lee_example" }
const SAM_ONE: TelegramSender = { id: "2000102", name: "Sam Example", username: "sam_one" }
const SAM_TWO: TelegramSender = { id: "2000103", name: "Sam Example", username: "sam_two" }
const REMINDER_BOT: TelegramSender = { id: "3000202", name: "Reminder Bot", username: "reminder_example_bot" }
const SERVICE: TelegramSender = { id: "777000", name: "Service Notices", username: "service_notices" }
const PRIYA: TelegramSender = { id: "2100101", name: "Priya Example", username: "priyaexample" }
/** A group sender with no private chat with the personal account. */
const MORGAN: TelegramSender = { id: "2000105", name: "Morgan Example" }

interface MessageExtra {
  readonly out?: boolean
  readonly replyToId?: number
  readonly threadId?: number
  readonly replies?: number
  readonly mentioned?: boolean
  readonly files?: readonly TelegramFile[]
}

/** One invented message with the required fields filled in. */
function message(chatId: string, id: number, date: number, from: TelegramSender | undefined, text: string, extra: MessageExtra = {}): TelegramMessage {
  return {
    chatId,
    id,
    date,
    out: extra.out ?? false,
    ...(from === undefined ? {} : { from }),
    text,
    ...(extra.replyToId === undefined ? {} : { replyToId: extra.replyToId }),
    ...(extra.threadId === undefined ? {} : { threadId: extra.threadId }),
    ...(extra.replies === undefined ? {} : { replies: extra.replies }),
    mentioned: extra.mentioned ?? false,
    files: extra.files ?? [],
  }
}

/** One chat with the required fields filled in. */
function chat(
  id: string,
  kind: ChatKind,
  title: string,
  unread: number,
  mentions: number,
  lastMessageAt: number | undefined,
  extra: { readonly username?: string; readonly members?: number; readonly forum?: boolean } = {},
): TelegramChat {
  return {
    id,
    kind,
    title,
    ...(extra.username === undefined ? {} : { username: extra.username }),
    unread,
    mentions,
    ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
    ...(extra.members === undefined ? {} : { members: extra.members }),
    ...(extra.forum === undefined ? {} : { forum: extra.forum }),
  }
}

/** One account's invented data. */
export interface FakeAccountData {
  readonly user: TelegramUser
  readonly chats: readonly TelegramChat[]
  readonly messages: Readonly<Record<string, readonly TelegramMessage[]>>
  readonly folders: readonly TelegramFolder[]
  /** A channel chat id mapped to its linked discussion supergroup chat id. */
  readonly discussions?: Readonly<Record<string, string>>
}

const SERVICE_CHAT = chat("777000", "user", "Service Notices", 1, 1, 1795168800, { username: "service_notices" })

const SAVED_PERSONAL = "1000001"
const KAI_CHAT = "2000101"
const BOT_CHAT = "3000202"
const ALPHA_GROUP = "-4000303"
const SAM_ONE_CHAT = "2000102"
const SAM_TWO_CHAT = "2000103"
const LEE_CHAT = "2000104"
const DESIGN_SUPERGROUP = "-1000000500000001"
const FORUM_SUPERGROUP = "-1000000500000002"
const DISCUSSION_GROUP = "-1000000500000003"
const CHANNEL = "-1000000600000001"

/** The `personal` account: two people with the same name, Project Alpha, a forum, a channel and the service chat. */
export const PERSONAL: FakeAccountData = {
  user: PERSONAL_USER,
  chats: [
    chat(SAVED_PERSONAL, "self", "Saved Messages", 0, 0, 1794985200),
    chat(KAI_CHAT, "user", "Kai Example", 2, 0, 1795161600, { username: "kaiexample" }),
    chat(BOT_CHAT, "bot", "Reminder Bot", 0, 0, 1794996000, { username: "reminder_example_bot" }),
    chat(ALPHA_GROUP, "group", "Project Alpha", 1, 0, 1795086000, { members: 3 }),
    chat(SAM_ONE_CHAT, "user", "Sam Example", 0, 0, 1795006800, { username: "sam_one" }),
    chat(SAM_TWO_CHAT, "user", "Sam Example", 0, 0, 1795010400, { username: "sam_two" }),
    chat(LEE_CHAT, "user", "Lee Example", 0, 0, 1795014000, { username: "lee_example" }),
    chat(DESIGN_SUPERGROUP, "supergroup", "Project Alpha Design", 1, 1, 1795166100, { username: "alpha_design", members: 12 }),
    chat(FORUM_SUPERGROUP, "supergroup", "Design Forum", 0, 0, 1795078800, { username: "design_forum", members: 20, forum: true }),
    chat(DISCUSSION_GROUP, "supergroup", "Release Notes Discussion", 1, 0, 1795093200, { username: "release_notes_chat", members: 15 }),
    chat(CHANNEL, "channel", "Release Notes", 0, 0, 1795089600, { username: "release_notes", members: 120 }),
    SERVICE_CHAT,
  ],
  messages: {
    [SAVED_PERSONAL]: [message(SAVED_PERSONAL, 1, 1794985200, ANA, "Remember the release code checklist.", { out: true })],
    [KAI_CHAT]: [
      message(KAI_CHAT, 2, 1794992400, KAI, "The release code is ready for review.", {
        files: [{ kind: "document", name: "release-notes.pdf", mime: "application/pdf", size: 24576 }],
      }),
      message(KAI_CHAT, 8, 1795078800, ANA, "Thanks. I will check the photo.", { out: true, files: [{ kind: "photo" }] }),
      message(KAI_CHAT, 10, 1795161600, KAI, "Voice note attached.", { files: [{ kind: "voice", mime: "audio/ogg", size: 4096 }] }),
    ],
    [BOT_CHAT]: [message(BOT_CHAT, 3, 1794996000, REMINDER_BOT, "Reminder: check the build code.")],
    [ALPHA_GROUP]: [
      message(ALPHA_GROUP, 4, 1794999600, LEE, "Kicking off Project Alpha."),
      message(ALPHA_GROUP, 9, 1795086000, KAI, "The prototype code is in the shared folder."),
    ],
    [SAM_ONE_CHAT]: [message(SAM_ONE_CHAT, 5, 1795006800, SAM_ONE, "Lunch tomorrow?")],
    [SAM_TWO_CHAT]: [message(SAM_TWO_CHAT, 6, 1795010400, SAM_TWO, "Can you share the code later?")],
    [LEE_CHAT]: [message(LEE_CHAT, 7, 1795014000, LEE, "See you at the design review.")],
    [DESIGN_SUPERGROUP]: [
      message(DESIGN_SUPERGROUP, 1, 1795082400, KAI, "Design review starts here. The code draft is linked.", { replies: 2 }),
      message(DESIGN_SUPERGROUP, 2, 1795083000, LEE, "I added the layout notes.", { replyToId: 1, threadId: 1 }),
      message(DESIGN_SUPERGROUP, 3, 1795083600, ANA, "Looks good to me.", { out: true, replyToId: 1, threadId: 1 }),
      message(DESIGN_SUPERGROUP, 4, 1795165200, KAI, "Ana, can you confirm the design code?", { mentioned: true }),
      message(DESIGN_SUPERGROUP, 5, 1795166100, MORGAN, "The rollout checklist is ready."),
    ],
    [FORUM_SUPERGROUP]: [
      message(FORUM_SUPERGROUP, 10, 1795075200, KAI, "Topic created: Colour palette."),
      message(FORUM_SUPERGROUP, 11, 1795078800, LEE, "I suggest teal and sand.", { threadId: 10 }),
    ],
    [DISCUSSION_GROUP]: [
      message(DISCUSSION_GROUP, 1, 1795091400, KAI, "Great news.", { replyToId: 1, threadId: 1 }),
      message(DISCUSSION_GROUP, 2, 1795093200, LEE, "When is the rollout?", { replyToId: 1, threadId: 1 }),
    ],
    [CHANNEL]: [message(CHANNEL, 1, 1795089600, ANA, "Version two is out. Full notes follow.", { out: true, replies: 2 })],
    "777000": [message("777000", 11, 1795168800, SERVICE, SERVICE_TEXT, { mentioned: true })],
  },
  folders: [
    { id: 1, title: "Projects" },
    { id: 2, title: "Friends" },
  ],
  discussions: { [CHANNEL]: DISCUSSION_GROUP },
}

const SAVED_WORK = "1000002"
const PRIYA_CHAT = "2100101"
const WORK_SUPERGROUP = "-1000000700000001"

/** The `work` account: its own private chat, supergroup, saved messages, folders and the service chat. */
export const WORK: FakeAccountData = {
  user: WORK_USER,
  chats: [
    chat(SAVED_WORK, "self", "Saved Messages", 0, 0, 1795089600),
    chat(PRIYA_CHAT, "user", "Priya Example", 1, 0, 1795165200, { username: "priyaexample" }),
    chat(WORK_SUPERGROUP, "supergroup", "Bo Team", 2, 1, 1795167000, { username: "bo_team", members: 8 }),
    SERVICE_CHAT,
  ],
  messages: {
    [SAVED_WORK]: [message(SAVED_WORK, 1, 1795089600, BO, "Work notes for the client review.", { out: true })],
    [PRIYA_CHAT]: [message(PRIYA_CHAT, 2, 1795165200, PRIYA, "The client code review is at noon.")],
    [WORK_SUPERGROUP]: [
      message(WORK_SUPERGROUP, 1, 1795086000, PRIYA, "The deploy code is ready."),
      message(WORK_SUPERGROUP, 2, 1795167000, PRIYA, "Bo, the client code is ready.", { mentioned: true }),
    ],
    "777000": [message("777000", 3, 1795168800, SERVICE, SERVICE_TEXT, { mentioned: true })],
  },
  folders: [
    { id: 1, title: "Clients" },
    { id: 2, title: "Ops" },
  ],
}

const ACCOUNTS: Readonly<Record<string, FakeAccountData>> = { personal: PERSONAL, work: WORK }

/** What a test can change in the fake: aliases without a session, and another failure for one alias. */
export interface FakeTelegramOptions {
  /** Aliases with no session: their reads refuse with NEEDS_SIGN_IN, as the real port does. */
  readonly signedOut?: readonly string[]
  /** Another failure for one alias, thrown from its reads. */
  readonly failures?: Readonly<Record<string, Error | string>>
  /** Account data for one alias, replacing the built-in data for that alias. */
  readonly data?: Readonly<Record<string, FakeAccountData>>
}

/** One read the fake received. */
export interface TelegramCall {
  /** The port method's name. */
  readonly method: string
  /** The alias the call named. */
  readonly alias: string
  /** The input, for a method that takes one. */
  readonly input?: unknown
  /** The abort signal the call carried. */
  readonly signal: AbortSignal | undefined
}

/** The fake port, with the reads it received. */
export interface FakeTelegram extends TelegramPort {
  readonly calls: readonly TelegramCall[]
  user(alias: string, signal?: AbortSignal): Promise<TelegramUser>
}

function pageToken(offset: number): string {
  return `v1:${offset}`
}

function offsetOf(token: string | undefined): number {
  if (token === undefined) return 0
  const match = /^v1:(\d+)$/.exec(token)
  if (match === null) throw badOffset()
  return Number(match[1])
}

function byNewest(left: TelegramMessage, right: TelegramMessage): number {
  return right.date - left.date || right.id - left.id || left.chatId.localeCompare(right.chatId)
}

function byOldest(left: TelegramMessage, right: TelegramMessage): number {
  return left.date - right.date || left.id - right.id || left.chatId.localeCompare(right.chatId)
}

function paginate<T>(items: readonly T[], token: string | undefined, limit: number): { readonly items: readonly T[]; readonly next?: string } {
  const start = offsetOf(token)
  const slice = items.slice(start, start + Math.max(0, limit))
  const end = start + slice.length
  return { items: slice, ...(end < items.length ? { next: pageToken(end) } : {}) }
}

function allMessages(data: FakeAccountData): TelegramMessage[] {
  return Object.values(data.messages).flatMap((messages) => [...messages])
}

function inWindow(message: TelegramMessage, since: number | undefined, until: number | undefined): boolean {
  return (since === undefined || message.date >= since) && (until === undefined || message.date <= until)
}

/** A deterministic Telegram port for tests: `personal` and `work` hold two synthetic accounts, with no network. */
export function fakeTelegram(options: FakeTelegramOptions = {}): FakeTelegram {
  const calls: TelegramCall[] = []
  const record = (method: string, alias: string, signal: AbortSignal | undefined, input?: unknown): void => {
    calls.push({ method, alias, ...(input === undefined ? {} : { input }), signal })
  }
  const accountOf = (alias: string): FakeAccountData => {
    if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
    const failure = options.failures?.[alias]
    if (failure !== undefined) throw typeof failure === "string" ? new Error(failure) : failure
    const found = options.data?.[alias] ?? ACCOUNTS[alias]
    if (found === undefined) throw needsSignIn(alias)
    return found
  }
  const chatsOf = (data: FakeAccountData): TelegramChat[] =>
    [...data.chats].sort((left, right) => (right.lastMessageAt ?? -1) - (left.lastMessageAt ?? -1) || left.id.localeCompare(right.id))
  const chatMessages = (data: FakeAccountData, chatId: string): readonly TelegramMessage[] => {
    if (!data.chats.some((entry) => entry.id === chatId)) throw noChat(chatId)
    return data.messages[chatId] ?? []
  }

  return {
    calls,
    async user(alias, signal) {
      record("user", alias, signal)
      return accountOf(alias).user
    },
    async chats(alias, input, signal) {
      record("chats", alias, signal, input)
      const data = accountOf(alias)
      const page = paginate(chatsOf(data), input.offset, input.limit)
      return { chats: page.items, ...(page.next === undefined ? {} : { next: page.next }) }
    },
    async chat(alias, ref, signal) {
      record("chat", alias, signal, ref)
      const data = accountOf(alias)
      const found =
        "id" in ref
          ? data.chats.find((entry) => entry.id === ref.id)
          : data.chats.find((entry) => entry.username?.toLowerCase() === ref.username.toLowerCase())
      return found
    },
    async history(alias, input, signal) {
      record("history", alias, signal, input)
      const data = accountOf(alias)
      const kept = chatMessages(data, input.chat)
        .filter((entry) => (input.beforeId === undefined || entry.id < input.beforeId) && (input.afterId === undefined || entry.id > input.afterId))
        .filter((entry) => inWindow(entry, input.since, input.until))
        .filter((entry) => input.fromId === undefined || entry.from?.id === input.fromId)
        .sort(byNewest)
      return kept.slice(0, Math.max(0, input.limit))
    },
    async newer(alias, input, signal) {
      record("newer", alias, signal, input)
      const data = accountOf(alias)
      const kept = chatMessages(data, input.chat)
        .filter((entry) => {
          if (input.afterId !== undefined) return entry.id > input.afterId
          return input.since === undefined || entry.date >= input.since
        })
        .sort(byOldest)
      return kept.slice(0, Math.max(0, input.limit))
    },
    async message(alias, input, signal) {
      record("message", alias, signal, input)
      const data = accountOf(alias)
      return chatMessages(data, input.chat).find((entry) => entry.id === input.id)
    },
    async search(alias, input, signal) {
      record("search", alias, signal, input)
      const data = accountOf(alias)
      if (input.fromId !== undefined && input.chat === undefined) throw new Error("search across every chat cannot filter by sender")
      const pool =
        input.chat === undefined
          ? allMessages(data)
          : chatMessages(data, input.chat)
      const query = input.query.toLowerCase()
      const kept = pool
        .filter((entry) => entry.text.toLowerCase().includes(query))
        .filter((entry) => input.fromId === undefined || entry.from?.id === input.fromId)
        .filter((entry) => inWindow(entry, input.since, input.until))
        .sort(byNewest)
      const page = paginate(kept, input.offset, input.limit)
      return { messages: page.items, ...(page.next === undefined ? {} : { next: page.next }) }
    },
    async thread(alias, input, signal) {
      record("thread", alias, signal, input)
      const data = accountOf(alias)
      chatMessages(data, input.chat)
      const discussion = data.discussions?.[input.chat]
      const pools = [input.chat, ...(discussion === undefined ? [] : [discussion])].map((chatId) => data.messages[chatId] ?? [])
      const kept = pools
        .flatMap((messages) => [...messages])
        .filter((entry) => entry.threadId === input.rootId)
        .filter((entry) => input.beforeId === undefined || entry.id < input.beforeId)
        .sort(byNewest)
      return kept.slice(0, Math.max(0, input.limit))
    },
    async mentions(alias, input, signal) {
      record("mentions", alias, signal, input)
      const data = accountOf(alias)
      const kept = allMessages(data)
        .filter((entry) => entry.mentioned && entry.date >= input.since)
        .sort(byNewest)
      const page = paginate(kept, input.offset, input.limit)
      return { messages: page.items, ...(page.next === undefined ? {} : { next: page.next }) }
    },
    async folders(alias, signal) {
      record("folders", alias, signal)
      return accountOf(alias).folders
    },
  }
}
