/**
 * The real Telegram port: plain-data answers built from the bundled client.
 *
 * Adapter table (`port method` -> library calls):
 *
 * | Port method | Library calls | Status |
 * |---|---|---|
 * | `user` | `getMe` | ran once |
 * | `chats` | `iterDialogs` | ran once |
 * | `chat` | `findDialogs` | ran once |
 * | `history` | `getHistory` with a fixed page of 100, starting at `until`, capped at `MAX_PAGES`, stopping once a page is older than `since` or shorter than 100; refuses with `historyTooWide` only when capped with more to read | ran once |
 * | `newer` | `getHistory` with `reverse: true`; page ordering was not checked across pages | ran once |
 * | `message` | `getMessages` | ran once |
 * | `download` | `getMessages`, then `downloadAsBuffer` | ran once |
 * | `search` | `resolvePeer` for `fromId` (the `fromId` path did not run), then `searchMessages` inside one chat, `searchGlobal` across chats | ran once |
 * | `thread` | `getDiscussionMessage`, then `searchMessages` with `threadId` | ran once |
 * | `mentions` | `iterDialogs` with pinned chats excluded by recency and pinned-only passes over the main and archive lists, then `searchMessages` per group with `SearchFilters.MyMention` in pages of 100; global search does not support the my-mentions filter | ran once |
 * | `folders` | `getFolders` | ran once |
 * | `folderChats` | `getFolders`, then `iterDialogs` with the folder | unverified |
 * | `watch` | `onNewMessage` and the updates loop through the connection manager; live delivery is unverified | unverified |
 * | `send` | `sendText` with `replyTo` and `threadId` | ran once |
 * | `sendFiles` | `sendMedia` for one file, `sendMediaGroup` for two or more, with document inputs; only the one-file path ran | ran once |
 * | `edit` | `editMessage`, then `getMessages` when Telegram answers `MESSAGE_NOT_MODIFIED` | ran once |
 * | `remove` | `deleteMessagesById` with `revoke: true` | ran once |
 * | `markRead` | `readHistory` | ran once |
 * | `saveDraft` | `saveDraft` | ran once |
 * | `react` | `sendReaction` | ran once |
 * | `schedule` | `sendText` with `schedule` | ran once |
 * | `scheduled` | `getAllScheduledMessages` | ran once |
 * | `cancelScheduled` | `deleteScheduledMessages` | ran once |
 * | `createPoll` | `sendMedia` with `InputMedia.poll` | ran once |
 * | `poll` | `getMessages`, then `getPollResults` | ran once |
 * | `invite` | `resolvePeer` for the chat and user, then `addChatMembers` with `forwardCount: 0` | unverified |
 *
 * `ran once` means the call answered correctly in the one run of 16 December 2026 by a person, with one personal
 * account in one private supergroup; it is not a test, and no test opens a connection. Live delivery through `watch`,
 * `folderChats`, `invite`, other chat kinds and rate limits are unverified. Reads never mark anything read. Every caught library error goes through
 * `failureOf`. Signals are checked before every library call and passed to every library call that accepts one. The
 * library reads a bare string given as a file as a Telegram file id rather than a local path, so `sendFiles` uploads
 * each file's bytes as a buffer with `fileName` set to the port's name. Each file upload and each download is bounded
 * by `FILE_DEADLINE_MS` with an abort signal; the client middleware clamps the library's per-call unlimited retry and
 * flood-sleep parameters to zero, so neither uploads nor downloads retry or sleep through a wait. The send call that
 * follows uploads is not bounded by that deadline and only follows the caller's signal. Mentions reads at most 20
 * candidate chats per call, searches each in pages of 100 for at most `MAX_PAGES` pages,
 * skips a chat Telegram refuses as unreadable, and merges all chats into one newest-first order with an anchor cursor
 * holding the last answered message. A message is never answered twice, and no older mention is skipped. A mention
 * that arrives after the first call and is newer than the anchor is not answered by later pages of that same read; the
 * next read from `since` finds it. Stored `next` values live in this process's memory, at most 256 of them, are bound to
 * their alias and operation, and a restart makes them `CURSOR_INVALID`. `withSession` binds every port call in its
 * action to the same connection manager lease, so a changed stored session is refused before dispatch; the bound
 * client also rechecks the lease before every library call after an intermediate await and before the result returns.
 */
import {
  InputMedia,
  SearchFilters,
  type Audio,
  type Chat,
  type Dialog,
  type Document,
  type Message,
  type MessageMedia,
  type Peer,
  type Photo,
  type Poll,
  type Sticker,
  type User,
  type Video,
  type Voice,
} from "@mtcute/core"
import type { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { failure, uncertainOutcome } from "../errors.ts"
import { trackSend, type AcceptedSend } from "./accepted.ts"
import type { Connections } from "./connections.ts"
import {
  connectionFailure,
  failureOf,
  isMessageNotFound,
  isPeerNotFound,
  rpcNameOf,
  type FailureContext,
  type FailureOperation,
} from "./failures.ts"
import type { LibraryClient } from "./client.ts"
import type {
  ChatKind,
  FileKind,
  TelegramChat,
  TelegramFile,
  TelegramMessage,
  TelegramNote,
  TelegramPoll,
  TelegramPort,
  TelegramScheduled,
  TelegramSender,
  TelegramUser,
} from "./port.ts"
import { SERVICE_CHAT_ID } from "./guard.ts"
import {
  badOffset,
  cannotBeInvited,
  cannotForward,
  fileTooLarge,
  historyTooWide,
  mentionsTooWide,
  noChat,
  noFile,
  noMessage,
  noUser,
} from "./telegram.ts"

type FileMedia = Photo | Document | Audio | Voice | Sticker | Video
type SearchGlobalParams = NonNullable<Parameters<LibraryClient["searchGlobal"]>[0]>
type SearchGlobalOffset = NonNullable<SearchGlobalParams["offset"]>
type GetHistoryParams = NonNullable<Parameters<LibraryClient["getHistory"]>[1]>
type GetHistoryOffset = NonNullable<GetHistoryParams["offset"]>

/** The longest one file upload or download may run before its abort signal stops it, in milliseconds. */
export const FILE_DEADLINE_MS = 120_000

/** The most library pages one port call may read for history, search and each mentions chat. */
const MAX_PAGES = 5

/** The fixed library page size for history and mentions. */
const PAGE_SIZE = 100

/** The most chats one mentions call may search. */
const MENTION_CHATS = 20

/** The errors a mentions search skips instead of failing the whole call. */
const UNREADABLE_CHAT_NAMES = new Set([
  "CHANNEL_BANNED",
  "CHANNEL_FORBIDDEN",
  "CHANNEL_INVALID",
  "CHANNEL_PRIVATE",
  "CHAT_FORBIDDEN",
  "CHAT_ID_INVALID",
  "CHAT_INVALID",
  "PEER_ID_INVALID",
  "USER_BANNED_IN_CHANNEL",
  "USER_NOT_PARTICIPANT",
])

/** How many dialogs one chat-list refill reads, and how long until the same client may refill again. */
const REFILL_LIMIT = 300
const REFILL_INTERVAL_MS = 60_000

/** The errors `getDiscussionMessage` answers when the chat or message has no discussion. */
const NO_DISCUSSION_NAMES = new Set(["CHANNEL_INVALID", "MSG_ID_INVALID"])

/** Options for the real adapter: the clock used to throttle chat-list refills. */
interface AdapterOptions {
  readonly now?: () => number
}

function uploadTimedOut(): SourceError {
  return failure(
    "UNAVAILABLE",
    "the file upload did not finish within its deadline",
    "Plan the message again; nothing was sent.",
  )
}

function withFileDeadline<T>(
  signal: AbortSignal | undefined,
  action: (deadlineSignal: AbortSignal) => Promise<T>,
  timeoutFailure: () => SourceError = connectionFailure,
): Promise<T> {
  const controller = new AbortController()
  let timedOut = false
  const onAbort = (): void => {
    controller.abort(signal?.reason)
  }
  if (signal?.aborted === true) controller.abort(signal.reason)
  else if (signal !== undefined) signal.addEventListener("abort", onAbort, { once: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort()
      reject(timeoutFailure())
    }, FILE_DEADLINE_MS)
    if (typeof timer === "object" && "unref" in timer && typeof timer.unref === "function") timer.unref()
  })
  return (async () => {
    try {
      return await Promise.race([action(controller.signal), deadline])
    } catch (error) {
      if (timedOut) throw timeoutFailure()
      throw error
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener("abort", onAbort)
    }
  })()
}

/** The signed decimal chat id from a marked library peer id. */
export function chatIdOf(id: number): string {
  return String(id)
}

/** The marked library peer id from a signed decimal chat id, or undefined when it is not one. */
export function markedIdOf(chat: string): number | undefined {
  if (!/^-?[1-9][0-9]{0,19}$/.test(chat)) return undefined
  const value = Number(chat)
  return Number.isSafeInteger(value) ? value : undefined
}

function unixOf(value: unknown): number | undefined {
  if (value instanceof Date) {
    const milliseconds = value.getTime()
    if (Number.isFinite(milliseconds)) return Math.floor(milliseconds / 1000)
    return undefined
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 100_000_000_000 ? Math.floor(value / 1000) : Math.floor(value)
  }
  return undefined
}

function numberOrUndefined(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function stringOrUndefined(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined
}

function nameOfUser(user: { readonly firstName?: unknown; readonly lastName?: unknown }): string {
  const first = typeof user.firstName === "string" ? user.firstName : ""
  const last = typeof user.lastName === "string" ? user.lastName : ""
  if (first === "" && last === "") return ""
  if (last === "") return first
  if (first === "") return last
  return `${first} ${last}`
}

/** Map a library user to plain data. The name comes only from first and last name, never from a phone number. */
export function userOf(user: User): TelegramUser {
  const username = stringOrUndefined(user.username)
  return {
    id: String(user.id),
    name: nameOfUser(user),
    ...(username === undefined ? {} : { username }),
  }
}

function isFileMedia(media: MessageMedia | null | undefined): media is FileMedia {
  if (media === null || media === undefined) return false
  switch (media.type) {
    case "photo":
    case "document":
    case "audio":
    case "voice":
    case "sticker":
    case "video":
      return true
    default:
      return false
  }
}

type NamedDocument = Document | Audio | Voice | Sticker | Video

function documentFile(media: NamedDocument, kind: FileKind): TelegramFile {
  const name = stringOrUndefined(media.fileName)
  const mime = stringOrUndefined(media.mimeType)
  const size = numberOrUndefined(media.fileSize)
  return {
    kind,
    ...(name === undefined ? {} : { name }),
    ...(mime === undefined ? {} : { mime }),
    ...(size === undefined || size < 0 ? {} : { size }),
  }
}

/** Map one media object to its metadata, or undefined for unknown or non-file media. */
export function fileOf(media: MessageMedia | null | undefined): TelegramFile | undefined {
  if (media === null || media === undefined) return undefined
  switch (media.type) {
    case "photo": {
      const size = numberOrUndefined(media.fileSize)
      return { kind: "photo", ...(size === undefined || size < 0 ? {} : { size }) }
    }
    case "document":
      return documentFile(media, "document")
    case "audio":
      return documentFile(media, "audio")
    case "voice":
      return documentFile(media, "voice")
    case "sticker":
      return documentFile(media, "sticker")
    case "video": {
      const kind: FileKind = media.isAnimation ? "animation" : media.isRound ? "video_note" : "video"
      return documentFile(media, kind)
    }
    default:
      return undefined
  }
}

function peerTitle(peer: Peer): string {
  if (peer.type === "user") return nameOfUser(peer)
  return typeof peer.title === "string" ? peer.title : ""
}

function peerKind(peer: Peer): ChatKind {
  if (peer.type === "user") {
    if (peer.isSelf) return "self"
    if (peer.isBot) return "bot"
    return "user"
  }
  switch (peer.chatType) {
    case "group":
      return "group"
    case "supergroup":
      return "supergroup"
    case "channel":
    case "gigagroup":
    case "monoforum":
    case "community":
      return "channel"
    default:
      return "channel"
  }
}

function canSendOf(peer: Chat): boolean | undefined {
  if (peer.isBanned) return false
  if (peer.chatType === "channel") {
    if (peer.isCreator) return undefined
    if (peer.isAdmin && peer.adminRights?.postMessages === true) return undefined
    return false
  }
  if (peer.isCreator) return undefined
  if (peer.permissions?.canSendMessages === false) return false
  if (!peer.isAdmin && peer.defaultPermissions?.canSendMessages === false) return false
  return undefined
}

function canSendFilesOf(peer: Chat): boolean | undefined {
  const send = canSendOf(peer)
  if (send === false) return false
  if (peer.chatType === "channel") return send
  if (peer.permissions?.canSendMedia === false || peer.permissions?.canSendFiles === false) return false
  if (!peer.isAdmin && (peer.defaultPermissions?.canSendMedia === false || peer.defaultPermissions?.canSendFiles === false)) {
    return false
  }
  return send
}

function canInviteOf(peer: Chat): boolean | undefined {
  if (peer.chatType === "channel") {
    if (peer.isCreator) return undefined
    if (peer.isAdmin && peer.adminRights?.inviteUsers === true) return undefined
    return false
  }
  if (peer.isCreator) return undefined
  if (peer.isAdmin && peer.adminRights?.inviteUsers === false) return false
  if (peer.permissions?.canInviteUsers === false) return false
  if (!peer.isAdmin && peer.defaultPermissions?.canInviteUsers === false) return false
  return undefined
}

/** Send one text. Once Telegram accepted it, a later error never reads as a refusal of the message. */
async function sendAccepted(
  client: LibraryClient,
  peer: number,
  text: string,
  params: NonNullable<Parameters<LibraryClient["sendText"]>[2]>,
): Promise<{ readonly id: number; readonly date: number }> {
  const held: AcceptedSend = {}
  try {
    const sent = await trackSend(held, () => client.sendText(peer, text, params))
    return { id: sent.id, date: unixOf(sent.date) ?? 0 }
  } catch (error) {
    if (held.answer === undefined) throw error
    const answer = held.answer as { readonly id?: unknown; readonly date?: unknown }
    if (typeof answer.id === "number" && typeof answer.date === "number") return { id: answer.id, date: answer.date }
    throw uncertainOutcome()
  }
}

/** The library chat types whose privacy the kind and username tell; any other, such as a channel's direct messages, is private. */
const OPEN_CHAT_TYPES: ReadonlySet<string> = new Set(["group", "supergroup", "gigagroup", "channel"])

function chatOfPeer(peer: Peer, dialog?: Dialog): TelegramChat {
  const kind = peerKind(peer)
  const username = stringOrUndefined(peer.username)
  const unread = dialog === undefined ? 0 : numberOrUndefined(dialog.unreadCount) ?? 0
  const mentions = dialog === undefined ? 0 : numberOrUndefined(dialog.unreadMentionsCount) ?? 0
  const lastMessage = dialog?.lastMessage
  const lastMessageAt = lastMessage == null ? undefined : unixOf(lastMessage.date)
  const members = peer.type === "chat" ? numberOrUndefined(peer.membersCount) : undefined
  const forum = peer.type === "chat" && peer.isForum ? true : undefined
  const canSend = peer.type === "chat" ? canSendOf(peer) : undefined
  const canSendFiles = peer.type === "chat" ? canSendFilesOf(peer) : undefined
  const canInvite = peer.type === "chat" ? canInviteOf(peer) : undefined
  const archived = dialog?.isArchived === true
  const muted = dialog?.isMuted === true
  return {
    id: chatIdOf(peer.id),
    kind,
    title: kind === "self" ? "Saved Messages" : peerTitle(peer),
    ...(username === undefined ? {} : { username }),
    ...(peer.type === "chat" && !OPEN_CHAT_TYPES.has(peer.chatType) ? { restricted: true as const } : {}),
    ...(archived ? { archived: true as const } : {}),
    ...(muted ? { muted: true as const } : {}),
    unread,
    mentions,
    ...(lastMessageAt === undefined ? {} : { lastMessageAt }),
    ...(members === undefined ? {} : { members }),
    ...(forum === true ? { forum: true } : {}),
    ...(canSend === false ? { canSend: false } : {}),
    ...(canSendFiles === false ? { canSendFiles: false } : {}),
    ...(canInvite === false ? { canInvite: false } : {}),
  }
}

function chatOfDialog(dialog: Dialog): TelegramChat {
  return chatOfPeer(dialog.peer, dialog)
}

function senderOf(message: Message): TelegramSender | undefined {
  let sender: Peer | { readonly type: "anonymous" } | null | undefined
  try {
    sender = message.sender
  } catch {
    return undefined
  }
  if (sender === null || sender === undefined) return undefined
  const senderKind: string = sender.type
  if (senderKind === "anonymous") return undefined
  if (sender.type === "user") {
    const username = stringOrUndefined(sender.username)
    return {
      id: String(sender.id),
      name: nameOfUser(sender),
      ...(username === undefined ? {} : { username }),
    }
  }
  const username = stringOrUndefined(sender.username)
  return {
    id: String(sender.id),
    name: typeof sender.title === "string" ? sender.title : "",
    ...(username === undefined ? {} : { username }),
  }
}

function chatIdOfMessage(message: Message): string {
  try {
    return chatIdOf(message.chat.id)
  } catch {
    return ""
  }
}

function filesOf(message: Message): readonly TelegramFile[] {
  let media: MessageMedia
  try {
    media = message.media
  } catch {
    return []
  }
  const file = fileOf(media)
  return file === undefined ? [] : [file]
}

/**
 * Map one library message to plain data; files are metadata only and unknown media has no file. A direct reply in a
 * supergroup that is not a forum takes the replied message's id as `threadId` when the reply is to a message of the
 * same chat, a rule from the one real run and Telegram's documented `reply_to_top_id` that has not itself run against
 * Telegram. `thread_read` entered by such a reply now reads the parent's thread, and what Telegram answers when that
 * parent was deleted is unproven.
 */
export function messageOf(message: Message): TelegramMessage {
  const date = unixOf(message.date) ?? 0
  const editDate = unixOf(message.editDate)
  const reply = message.replyToMessage
  const replyId = numberOrUndefined(reply?.id)
  let threadId = numberOrUndefined(reply?.threadId)
  if (threadId === undefined && replyId !== undefined && reply?.origin === "same_chat") {
    let directInSupergroup = false
    try {
      const chat = message.chat
      directInSupergroup = chat.type === "chat" && chat.chatType === "supergroup" && chat.isForum !== true
    } catch {
      directInSupergroup = false
    }
    if (directInSupergroup) threadId = replyId
  }
  const replies = numberOrUndefined(message.replies?.count)
  const from = senderOf(message)
  const out = message.isOutgoing === true
  const mentioned = message.isMention === true
  const text = typeof message.text === "string" ? message.text : ""
  const files = filesOf(message)
  return {
    chatId: chatIdOfMessage(message),
    id: message.id,
    date,
    ...(editDate === undefined ? {} : { editedAt: editDate }),
    out,
    ...(from === undefined ? {} : { from }),
    text,
    ...(replyId === undefined ? {} : { replyToId: replyId }),
    ...(threadId === undefined ? {} : { threadId }),
    ...(replies === undefined ? {} : { replies }),
    mentioned,
    files,
  }
}

function scheduledOf(message: Message, fallbackChat: string): TelegramScheduled {
  const from = senderOf(message)
  const text = typeof message.text === "string" ? message.text : ""
  const chatId = chatIdOfMessage(message)
  return {
    chatId: chatId === "" ? fallbackChat : chatId,
    id: message.id,
    sendAt: unixOf(message.date) ?? 0,
    out: message.isOutgoing === true,
    ...(from === undefined ? {} : { from }),
    text,
    files: filesOf(message),
  }
}

function noteOf(message: Message): TelegramNote {
  let fromId: string | undefined
  try {
    const sender: Peer | { readonly type: "anonymous" } | null | undefined = message.sender
    if (sender !== null && sender !== undefined && sender.type === "user") fromId = String(sender.id)
  } catch {
    fromId = undefined
  }
  const mentioned = message.isMention === true
  return {
    chatId: chatIdOfMessage(message),
    ...(fromId === undefined ? {} : { fromId }),
    mentioned,
  }
}

/** Map one library poll to the port's result shape, hiding voter counts when Telegram hides the results. */
export function pollOf(poll: Poll): TelegramPoll {
  const question = typeof poll.question === "string" ? poll.question : ""
  const answers = Array.isArray(poll.answers) ? poll.answers : []
  const options = answers.map((answer) => {
    const text = typeof answer.text === "string" ? answer.text : ""
    const voters = !("results" in poll)
      ? poll.hideResultsUntilClose === true
        ? undefined
        : numberOrUndefined(answer.voters)
      : poll.hideResultsUntilClose === true
        ? undefined
        : numberOrUndefined(answer.result?.voters)
    return { text, ...(voters === undefined ? {} : { voters }) }
  })
  const totalVoters = !("results" in poll)
    ? poll.hideResultsUntilClose === true
      ? undefined
      : numberOrUndefined(poll.voters)
    : poll.hideResultsUntilClose === true
      ? undefined
      : numberOrUndefined(poll.results?.totalVoters)
  const multiple = typeof poll.isMultiple === "boolean" ? poll.isMultiple : false
  const closed = typeof poll.isClosed === "boolean" ? poll.isClosed : false
  const quiz = typeof poll.isQuiz === "boolean" ? poll.isQuiz : false
  const anonymous = typeof poll.isPublic === "boolean" ? !poll.isPublic : true
  return {
    question,
    options,
    ...(totalVoters === undefined ? {} : { totalVoters }),
    closed,
    multiple,
    anonymous,
    quiz,
  }
}

function chatNumber(chat: string): number {
  const value = markedIdOf(chat)
  if (value === undefined) throw noChat(chat)
  return value
}

function userNumber(user: string): number {
  if (!/^[1-9][0-9]{0,19}$/.test(user)) throw noUser(user)
  const value = Number(user)
  if (!Number.isSafeInteger(value)) throw noUser(user)
  return value
}

function byNewest(left: TelegramMessage, right: TelegramMessage): number {
  return right.date - left.date || right.id - left.id || left.chatId.localeCompare(right.chatId)
}

function compareChatIds(left: string, right: string): number {
  if (/^-?\d+$/.test(left) && /^-?\d+$/.test(right)) {
    const a = BigInt(left)
    const b = BigInt(right)
    return a < b ? -1 : a > b ? 1 : 0
  }
  return left < right ? -1 : left > right ? 1 : 0
}

interface MentionPosition {
  readonly date: number
  readonly chatId: string
  readonly id: number
}

function byNewestMention(left: MentionPosition, right: MentionPosition): number {
  if (left.date !== right.date) return right.date - left.date
  const chat = compareChatIds(left.chatId, right.chatId)
  if (chat !== 0) return -chat
  return right.id - left.id
}

interface Collected<Offset> {
  readonly messages: Message[]
  readonly nextPage?: Offset
}

type CursorOperation = "chats" | "search" | "mentions"

interface CursorState<Offset> {
  readonly alias: string
  readonly op: CursorOperation
  readonly kind: string
  readonly skip: number
  readonly offset?: Offset
}

interface MentionsCursorState {
  readonly alias: string
  readonly op: "mentions"
  readonly kind: "mentions"
  readonly anchor?: MentionPosition
}

type SavedCursorState = CursorState<unknown> | MentionsCursorState

function oldestDate(list: readonly Message[]): number | undefined {
  let oldest: number | undefined
  for (const message of list) {
    const date = unixOf(message.date)
    if (date === undefined) continue
    if (oldest === undefined || date < oldest) oldest = date
  }
  return oldest
}

/** Build the real Telegram port over the per-alias connection manager. */
export function createAdapter(connections: Connections, options: AdapterOptions = {}): TelegramPort {
  const now = options.now ?? Date.now
  const refilledAt = new WeakMap<LibraryClient, number>()
  const refills = new WeakMap<LibraryClient, Promise<void>>()
  const savedCursors = new Map<string, SavedCursorState>()
  let cursorCounter = 0

  const saveCursor = (state: SavedCursorState): string => {
    cursorCounter += 1
    const token = `s1:${cursorCounter}`
    savedCursors.set(token, state)
    if (savedCursors.size > 256) {
      const oldest = savedCursors.keys().next().value
      if (oldest !== undefined) savedCursors.delete(oldest)
    }
    return token
  }

  const readCursor = <Offset>(
    alias: string,
    op: CursorOperation,
    kind: string,
    token: string | undefined,
  ): CursorState<Offset> => {
    if (token === undefined) return { alias, op, kind, skip: 0 }
    const held = savedCursors.get(token)
    if (held === undefined || held.alias !== alias || held.op !== op || held.kind !== kind) throw badOffset()
    return held as CursorState<Offset>
  }

  const readMentionsCursor = (alias: string, token: string | undefined): MentionsCursorState => {
    if (token === undefined) return { alias, op: "mentions", kind: "mentions" }
    const held = savedCursors.get(token)
    if (
      held === undefined ||
      held.alias !== alias ||
      held.op !== "mentions" ||
      held.kind !== "mentions" ||
      "skip" in held
    ) {
      throw badOffset()
    }
    return held
  }

  const operation = (
    op: FailureOperation,
    extra: Omit<FailureContext, "op"> = {},
  ): Omit<FailureContext, "alias" | "signal"> => ({ op, ...extra })

  const stopped = (signal: AbortSignal | undefined): void => {
    if (signal?.aborted === true) throw failureOf(undefined, { signal })
  }

  const waitForRefill = (refill: Promise<void>, signal: AbortSignal | undefined): Promise<void> => {
    if (signal === undefined) return refill
    if (signal.aborted) return Promise.reject(failureOf(undefined, { signal }))
    return new Promise<void>((resolve, reject) => {
      let done = false
      const cleanup = (): void => {
        signal.removeEventListener("abort", onAbort)
      }
      const onAbort = (): void => {
        if (done) return
        done = true
        cleanup()
        reject(failureOf(undefined, { signal }))
      }
      signal.addEventListener("abort", onAbort, { once: true })
      refill.then(
        () => {
          if (done) return
          done = true
          cleanup()
          resolve()
        },
        (error: unknown) => {
          if (done) return
          done = true
          cleanup()
          reject(error)
        },
      )
    })
  }

  const refillPeers = (client: LibraryClient): Promise<void> => {
    const key = cacheClient(client)
    const existing = refills.get(key)
    if (existing !== undefined) return existing
    const task = (async () => {
      for await (const _dialog of client.iterDialogs({ limit: REFILL_LIMIT, archived: "keep" })) {
        // Reading the list fills the library's peer cache; nothing is kept from the dialogs.
      }
      refilledAt.set(key, now())
    })()
    refills.set(key, task)
    const clear = (): void => {
      if (refills.get(key) === task) refills.delete(key)
    }
    void task.then(clear, clear)
    return task
  }

  const resolveWithRefill = async (
    client: LibraryClient,
    peer: number,
    signal: AbortSignal | undefined,
  ): Promise<boolean> => {
    stopped(signal)
    try {
      await client.resolvePeer(peer)
      return true
    } catch (error) {
      if (!isPeerNotFound(error)) throw error
    }
    stopped(signal)
    const key = cacheClient(client)
    const last = refilledAt.get(key)
    if (refills.get(key) === undefined && last !== undefined && now() - last < REFILL_INTERVAL_MS) return false
    await waitForRefill(refillPeers(client), signal)
    stopped(signal)
    try {
      await client.resolvePeer(peer)
      return true
    } catch (error) {
      if (isPeerNotFound(error)) return false
      throw error
    }
  }

  const peerOf = async (client: LibraryClient, chat: string, signal: AbortSignal | undefined): Promise<number> => {
    const peer = chatNumber(chat)
    if (!(await resolveWithRefill(client, peer, signal))) throw noChat(chat)
    return peer
  }

  const userPeerOf = async (
    client: LibraryClient,
    user: string,
    signal: AbortSignal | undefined,
  ): Promise<number> => {
    const peer = userNumber(user)
    if (!(await resolveWithRefill(client, peer, signal))) throw noUser(user)
    return peer
  }

  const collectChatSearch = async (
    client: LibraryClient,
    peer: number,
    params: {
      readonly query: string
      readonly fromUser?: number
      readonly since?: number
      readonly until?: number
    },
    needed: number,
    accept: (message: Message) => boolean,
    signal: AbortSignal | undefined,
    startOffset?: number,
  ): Promise<Collected<number>> => {
    const visible: Message[] = []
    let offset = startOffset
    let nextPage: number | undefined
    for (let pages = 0; pages < MAX_PAGES && visible.length < needed; pages += 1) {
      stopped(signal)
      const remaining = needed - visible.length
      const page = await client.searchMessages({
        query: params.query,
        chatId: peer,
        limit: Math.min(100, Math.max(1, remaining)),
        ...(params.fromUser === undefined ? {} : { fromUser: params.fromUser }),
        ...(params.since === undefined ? {} : { minDate: params.since * 1000 }),
        ...(params.until === undefined ? {} : { maxDate: params.until * 1000 }),
        ...(offset === undefined ? {} : { offset }),
      })
      const list = [...page]
      if (list.length === 0) break
      for (const message of list) {
        if (!accept(message)) continue
        visible.push(message)
        if (visible.length >= needed) break
      }
      const oldest = oldestDate(list)
      const sincePassed = params.since !== undefined && oldest !== undefined && oldest < params.since
      if (visible.length >= needed || sincePassed) break
      const next = page.next
      if (next === undefined || next === offset) break
      if (pages === MAX_PAGES - 1) {
        nextPage = next
        break
      }
      offset = next
    }
    return { messages: visible, ...(nextPage === undefined ? {} : { nextPage }) }
  }

  const collectGlobalSearch = async (
    client: LibraryClient,
    params: {
      readonly query: string
      readonly filter?: SearchGlobalParams["filter"]
      readonly since?: number
      readonly until?: number
    },
    needed: number,
    accept: (message: Message) => boolean,
    signal: AbortSignal | undefined,
    startOffset?: SearchGlobalOffset,
  ): Promise<Collected<SearchGlobalOffset>> => {
    const visible: Message[] = []
    let offset = startOffset
    let nextPage: SearchGlobalOffset | undefined
    for (let pages = 0; pages < MAX_PAGES && visible.length < needed; pages += 1) {
      stopped(signal)
      const remaining = needed - visible.length
      const page = await client.searchGlobal({
        query: params.query,
        ...(params.filter === undefined ? {} : { filter: params.filter }),
        limit: Math.min(100, Math.max(1, remaining)),
        ...(params.since === undefined ? {} : { minDate: params.since * 1000 }),
        ...(params.until === undefined ? {} : { maxDate: params.until * 1000 }),
        ...(offset === undefined ? {} : { offset }),
      })
      const list = [...page]
      if (list.length === 0) break
      for (const message of list) {
        if (!accept(message)) continue
        visible.push(message)
        if (visible.length >= needed) break
      }
      const oldest = oldestDate(list)
      const sincePassed = params.since !== undefined && oldest !== undefined && oldest < params.since
      if (visible.length >= needed || sincePassed) break
      const next = page.next
      if (next === undefined) break
      if (offset !== undefined && next.id === offset.id && next.rate === offset.rate) break
      if (pages === MAX_PAGES - 1) {
        nextPage = next
        break
      }
      offset = next
    }
    return { messages: visible, ...(nextPage === undefined ? {} : { nextPage }) }
  }

  const searchPage = <Offset>(
    state: CursorState<Offset>,
    collected: Collected<Offset>,
    messages: TelegramMessage[],
    limit: number,
  ): { messages: TelegramMessage[]; next?: string } => {
    const slice = messages.slice(state.skip, state.skip + limit)
    const leftover = messages.length > state.skip + slice.length
    let next: string | undefined
    if (leftover) {
      next = saveCursor({ ...state, skip: state.skip + slice.length })
    } else if (collected.nextPage !== undefined) {
      next = saveCursor({ ...state, skip: 0, offset: collected.nextPage })
    }
    return { messages: slice, ...(next === undefined ? {} : { next }) }
  }

  const rawClients = new WeakMap<LibraryClient, LibraryClient>()

  const wrapClient = (client: LibraryClient, checkpoint: () => Promise<void>): LibraryClient => {
    const wrapped = new Proxy(client, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target)
        if (typeof value !== "function") return value
        const call = value as (...args: unknown[]) => unknown
        if (prop === "iterDialogs") {
          return (...args: unknown[]) => ({
            [Symbol.asyncIterator]() {
              let iterator: AsyncIterator<unknown> | undefined
              return {
                async next() {
                  await checkpoint()
                  if (iterator === undefined) {
                    const iterable = call.apply(target, args) as AsyncIterable<unknown>
                    iterator = iterable[Symbol.asyncIterator]()
                  }
                  return iterator.next()
                },
                async return(value?: unknown) {
                  await checkpoint()
                  if (iterator !== undefined && typeof iterator.return === "function") return iterator.return(value)
                  return { done: true as const, value }
                },
                async throw(error?: unknown) {
                  await checkpoint()
                  if (iterator !== undefined && typeof iterator.throw === "function") return iterator.throw(error)
                  throw error
                },
                [Symbol.asyncIterator]() {
                  return this
                },
              }
            },
          })
        }
        return async (...args: unknown[]) => {
          await checkpoint()
          return call.apply(target, args)
        }
      },
    }) as LibraryClient
    rawClients.set(wrapped, client)
    return wrapped
  }

  const cacheClient = (client: LibraryClient): LibraryClient => rawClients.get(client) ?? client

  const makePort = (active: Connections, boundAlias?: string): TelegramPort => {
    const run = async <T>(
      alias: string,
      signal: AbortSignal | undefined,
      context: Omit<FailureContext, "alias" | "signal">,
      action: (client: LibraryClient, checkpoint: () => Promise<void>) => Promise<T>,
    ): Promise<T> => {
      if (signal?.aborted === true) throw failureOf(undefined, { signal })
      try {
        return await active.use(alias, signal, async (raw, checkpoint) => {
          if (signal?.aborted === true) throw failureOf(undefined, { signal })
          const check = checkpoint ?? (async () => undefined)
          const client = checkpoint === undefined ? raw : wrapClient(raw, check)
          const result = await action(client, check)
          await check()
          return result
        })
      } catch (error) {
        throw failureOf(error, { ...context, ...(signal === undefined ? {} : { signal }), alias })
      }
    }

    const port: TelegramPort = {
      async withSession(alias, signal, action) {
        try {
          if (boundAlias !== undefined) {
            if (alias !== boundAlias) {
              throw failure("ACCOUNT_MISMATCH", "the operation is bound to another account", "Use the account the read named.")
            }
            return await action(port)
          }
          return await active.bind(alias, signal, (bound) => action(makePort(bound, alias)))
        } catch (error) {
          throw failureOf(error, { ...(signal === undefined ? {} : { signal }), alias })
        }
      },

      async user(alias, signal) {
        return run(alias, signal, operation("user"), async (client) => {
        stopped(signal)
        return userOf(await client.getMe())
      })
    },

    async chats(alias, input, signal) {
      return run(alias, signal, operation("chats"), async (client) => {
        const state = readCursor<undefined>(alias, "chats", "chats", input.offset)
        const offset = state.skip
        const limit = Math.max(0, input.limit)
        const needed = offset + limit + 1
        const dialogs: Dialog[] = []
        stopped(signal)
        for await (const dialog of client.iterDialogs({ limit: needed, archived: "keep" })) {
          stopped(signal)
          dialogs.push(dialog)
        }
        const slice = dialogs.slice(offset, offset + limit)
        const more = dialogs.length > offset + slice.length
        const next = more
          ? saveCursor({ alias, op: "chats", kind: "chats", skip: offset + slice.length })
          : undefined
        return {
          chats: slice.map(chatOfDialog),
          ...(next === undefined ? {} : { next }),
        }
      })
    },

    async chat(alias, ref, signal) {
      return run(alias, signal, operation("chat"), async (client) => {
        const input: number | string | undefined =
          "id" in ref ? markedIdOf(ref.id) : stringOrUndefined(ref.username)
        if (input === undefined) return undefined
        try {
          stopped(signal)
          const found = await client.findDialogs(input)
          const dialog = found[0]
          return dialog === undefined ? undefined : chatOfDialog(dialog)
        } catch (error) {
          if (isPeerNotFound(error)) return undefined
          throw error
        }
      })
    },

    async history(alias, input, signal) {
      return run(alias, signal, operation("history", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        const limit = Math.max(0, input.limit)
        if (limit === 0) return []
        const kept: TelegramMessage[] = []
        let offset: GetHistoryOffset | undefined =
          input.until === undefined ? undefined : { id: 0, date: input.until + 1 }
        for (let pages = 0; pages < MAX_PAGES; pages += 1) {
          stopped(signal)
          const page = await client.getHistory(peer, {
            limit: PAGE_SIZE,
            ...(offset === undefined ? {} : { offset }),
            ...(input.beforeId === undefined ? {} : { maxId: input.beforeId }),
            ...(input.afterId === undefined ? {} : { minId: input.afterId }),
          })
          const list = [...page]
          if (list.length === 0) break
          let sincePassed = false
          for (const message of list) {
            const held = messageOf(message)
            if (input.since !== undefined && held.date < input.since) {
              sincePassed = true
              continue
            }
            if (input.until !== undefined && held.date > input.until) continue
            if (input.fromId !== undefined && held.from?.id !== input.fromId) continue
            kept.push(held)
            if (kept.length >= limit) break
          }
          if (kept.length >= limit || sincePassed) break
          const oldest = oldestDate(list)
          if (input.since !== undefined && oldest !== undefined && oldest < input.since) break
          if (list.length < PAGE_SIZE) break
          const next = page.next
          if (next === undefined) break
          if (offset !== undefined && next.id === offset.id && next.date === offset.date) break
          if (pages === MAX_PAGES - 1) throw historyTooWide(input.chat)
          offset = next
        }
        kept.sort(byNewest)
        return kept.slice(0, limit)
      })
    },

    async newer(alias, input, signal) {
      return run(alias, signal, operation("newer", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        const limit = Math.max(0, input.limit)
        if (limit === 0) return []
        stopped(signal)
        const page = await client.getHistory(peer, {
          limit,
          reverse: true,
          offset:
            input.afterId !== undefined
              ? { id: input.afterId + 1, date: 0 }
              : input.since !== undefined
                ? { id: 0, date: input.since }
                : { id: 1, date: 0 },
        })
        let messages = [...page].map(messageOf).sort((left, right) => left.id - right.id)
        if (input.afterId !== undefined) {
          const afterId = input.afterId
          messages = messages.filter((message) => message.id > afterId)
        } else if (input.since !== undefined) {
          const since = input.since
          const start = messages.findIndex((message) => message.date >= since)
          messages = start === -1 ? [] : messages.slice(start)
        }
        return messages.slice(0, limit)
      })
    },

    async message(alias, input, signal) {
      return run(alias, signal, operation("message", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        try {
          stopped(signal)
          const found = await client.getMessages(peer, input.id)
          const message = found[0]
          return message === null || message === undefined ? undefined : messageOf(message)
        } catch (error) {
          if (isMessageNotFound(error)) return undefined
          throw error
        }
      })
    },

    async download(alias, input, signal) {
      return run(
        alias,
        signal,
        operation("download", {
          chat: input.chat,
          id: input.id,
          index: input.index,
          maxBytes: input.maxBytes,
        }),
        async (client) => {
          const peer = await peerOf(client, input.chat, signal)
          let found: Message | null | undefined
          try {
            stopped(signal)
            const messages = await client.getMessages(peer, input.id)
            found = messages[0]
          } catch (error) {
            if (isMessageNotFound(error)) throw noMessage(input.chat, input.id)
            throw error
          }
          if (found === null || found === undefined) throw noMessage(input.chat, input.id)
          stopped(signal)
          const media = found.media
          const file = fileOf(media)
          if (!isFileMedia(media) || file === undefined || input.index !== 0) {
            throw noFile(input.chat, input.id, input.index)
          }
          if (file.size !== undefined && file.size > input.maxBytes) throw fileTooLarge(input.maxBytes)
          const unknownLimit = Math.ceil((input.maxBytes + 1) / 4096) * 4096
          const bytes = await withFileDeadline(signal, (deadlineSignal) =>
            client.downloadAsBuffer(media, {
              ...(file.size === undefined
                ? { limit: unknownLimit, fileSize: unknownLimit }
                : { fileSize: file.size }),
              abortSignal: deadlineSignal,
            }),
          )
          if (bytes.length > input.maxBytes) throw fileTooLarge(input.maxBytes)
          return new Uint8Array(bytes)
        },
      )
    },

    async search(alias, input, signal) {
      return run(
        alias,
        signal,
        operation("search", input.chat === undefined ? {} : { chat: input.chat }),
        async (client) => {
          const limit = Math.max(0, input.limit)
          if (input.fromId !== undefined && input.chat === undefined) {
            throw failure(
              "INPUT_INVALID",
              "search across every chat cannot filter by sender",
              "Pass a chat with the sender filter.",
            )
          }
          if (input.chat !== undefined) {
            const state = readCursor<number>(alias, "search", "chat-search", input.offset)
            const needed = state.skip + limit + 1
            const peer = await peerOf(client, input.chat, signal)
            const fromNumber = input.fromId === undefined ? undefined : markedIdOf(input.fromId)
            if (input.fromId !== undefined && fromNumber === undefined) return { messages: [] }
            if (fromNumber !== undefined) {
              if (!(await resolveWithRefill(client, fromNumber, signal))) throw noUser(input.fromId ?? "")
            }
            const collected = await collectChatSearch(
              client,
              peer,
              {
                query: input.query,
                ...(fromNumber === undefined ? {} : { fromUser: fromNumber }),
                ...(input.since === undefined ? {} : { since: input.since }),
                ...(input.until === undefined ? {} : { until: input.until }),
              },
              needed,
              (message) => {
                const held = messageOf(message)
                if (input.since !== undefined && held.date < input.since) return false
                if (input.until !== undefined && held.date > input.until) return false
                return input.fromId === undefined || held.from?.id === input.fromId
              },
              signal,
              state.offset,
            )
            const messages = collected.messages.map(messageOf).sort(byNewest)
            return searchPage(state, collected, messages, limit)
          }
          const state = readCursor<SearchGlobalOffset>(alias, "search", "global-search", input.offset)
          const needed = state.skip + limit + 1
          const collected = await collectGlobalSearch(
            client,
            {
              query: input.query,
              ...(input.since === undefined ? {} : { since: input.since }),
              ...(input.until === undefined ? {} : { until: input.until }),
            },
            needed,
            (message) => {
              const held = messageOf(message)
              if (input.since !== undefined && held.date < input.since) return false
              return input.until === undefined || held.date <= input.until
            },
            signal,
            state.offset,
          )
          const messages = collected.messages.map(messageOf).sort(byNewest)
          return searchPage(state, collected, messages, limit)
        },
      )
    },

    async thread(alias, input, signal) {
      return run(alias, signal, operation("thread", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        const limit = Math.max(0, input.limit)
        if (limit === 0) return []
        stopped(signal)
        let searchPeer = peer
        let threadId = input.rootId
        try {
          const discussion = await client.getDiscussionMessage({ chatId: peer, message: input.rootId })
          if (discussion !== null) {
            searchPeer = discussion.chat.id
            threadId = discussion.id
          }
        } catch (error) {
          const name = rpcNameOf(error)
          if (name === undefined || !NO_DISCUSSION_NAMES.has(name)) throw error
        }
        stopped(signal)
        const page = await client.searchMessages({
          query: "",
          chatId: searchPeer,
          threadId,
          limit,
          ...(input.beforeId === undefined ? {} : { offset: input.beforeId }),
        })
        let messages = [...page].map(messageOf)
        if (searchPeer === peer) messages = messages.filter((message) => message.id !== input.rootId)
        if (input.beforeId !== undefined) {
          const beforeId = input.beforeId
          messages = messages.filter((message) => message.id < beforeId)
        }
        messages.sort(byNewest)
        return messages.slice(0, limit)
      })
    },

    async mentions(alias, input, signal) {
      return run(alias, signal, operation("mentions"), async (client) => {
        const state = readMentionsCursor(alias, input.offset)
        const limit = Math.max(0, input.limit)
        const needed = limit + 1
        const anchor = state.anchor
        const candidates: number[] = []
        const seen = new Set<number>()
        const addCandidate = (dialog: Dialog, last: number): void => {
          if (last < input.since) return
          if (chatIdOf(dialog.peer.id) === SERVICE_CHAT_ID) return
          const kind = peerKind(dialog.peer)
          if (kind !== "group" && kind !== "supergroup") return
          const id = dialog.peer.id
          if (seen.has(id)) return
          if (candidates.length >= MENTION_CHATS) throw mentionsTooWide()
          seen.add(id)
          candidates.push(id)
        }
        stopped(signal)
        for await (const dialog of client.iterDialogs({ archived: "keep", pinned: "exclude" })) {
          stopped(signal)
          const last = dialog.lastMessage == null ? undefined : unixOf(dialog.lastMessage.date)
          if (last === undefined) continue
          if (last < input.since) break
          addCandidate(dialog, last)
        }
        for (const archived of ["exclude", "only"] as const) {
          stopped(signal)
          for await (const dialog of client.iterDialogs({ archived, pinned: "only" })) {
            stopped(signal)
            const last = dialog.lastMessage == null ? undefined : unixOf(dialog.lastMessage.date)
            if (last === undefined) continue
            addCandidate(dialog, last)
          }
        }
        const found = new Map<string, TelegramMessage>()
        for (const peer of candidates) {
          stopped(signal)
          let skipped = false
          let tooWide = false
          let rawSeen = 0
          let offset: number | undefined
          const held: TelegramMessage[] = []
          for (let pages = 0; pages < MAX_PAGES && held.length < needed; pages += 1) {
            stopped(signal)
            let page: Awaited<ReturnType<LibraryClient["searchMessages"]>>
            try {
              page = await client.searchMessages({
                query: "",
                chatId: peer,
                filter: SearchFilters.MyMention,
                minDate: input.since * 1000,
                ...(anchor === undefined ? {} : { maxDate: (anchor.date + 1) * 1000 }),
                limit: PAGE_SIZE,
                ...(offset === undefined ? {} : { offset }),
              })
            } catch (error) {
              const name = rpcNameOf(error)
              if (name !== undefined && UNREADABLE_CHAT_NAMES.has(name)) {
                skipped = true
                break
              }
              throw error
            }
            const list = [...page]
            if (list.length === 0) break
            rawSeen += list.length
            for (const message of list) {
              const one = messageOf(message)
              if (!one.mentioned || one.date < input.since) continue
              if (one.chatId === SERVICE_CHAT_ID || one.from?.id === SERVICE_CHAT_ID) continue
              if (anchor !== undefined && byNewestMention(one, anchor) <= 0) continue
              held.push(one)
              if (held.length >= needed) break
            }
            if (held.length >= needed) break
            const total = typeof page.total === "number" ? page.total : undefined
            const exhausted = total !== undefined && rawSeen >= total
            const hasMore = total !== undefined ? !exhausted : list.length === PAGE_SIZE
            const next = page.next
            if (!hasMore || next === undefined || next === offset) break
            if (pages === MAX_PAGES - 1) {
              tooWide = true
              break
            }
            offset = next
          }
          if (skipped) continue
          if (tooWide) throw mentionsTooWide()
          for (const message of held) found.set(`${message.chatId}:${message.id}`, message)
        }
        const merged = [...found.values()].sort(byNewestMention)
        const slice = merged.slice(0, limit)
        const more = merged.length > limit
        let next: string | undefined
        const last = slice[slice.length - 1]
        if (more && last !== undefined) {
          next = saveCursor({
            alias,
            op: "mentions",
            kind: "mentions",
            anchor: { date: last.date, chatId: last.chatId, id: last.id },
          })
        } else if (more) {
          next = saveCursor({
            alias,
            op: "mentions",
            kind: "mentions",
            ...(anchor === undefined ? {} : { anchor }),
          })
        }
        return { messages: slice, ...(next === undefined ? {} : { next }) }
      })
    },

    async folders(alias, signal) {
      return run(alias, signal, operation("folders"), async (client) => {
        stopped(signal)
        const result = await client.getFolders()
        return result.filters
          .filter((filter) => filter._ !== "dialogFilterDefault")
          .map((filter) => ({
            id: filter.id,
            title: typeof filter.title.text === "string" ? filter.title.text : "",
          }))
      })
    },

    async folderChats(alias, input, signal) {
      return run(alias, signal, operation("folderChats"), async (client) => {
        stopped(signal)
        const result = await client.getFolders()
        const folder = result.filters.find(
          (filter) => filter._ !== "dialogFilterDefault" && filter.id === input.folder,
        )
        if (folder === undefined || folder._ === "dialogFilterDefault") return undefined
        stopped(signal)
        const chats: TelegramChat[] = []
        const dialogs =
          folder._ === "dialogFilter"
            ? client.iterDialogs({ folder })
            : client.iterDialogs({ folder: input.folder })
        for await (const dialog of dialogs) {
          stopped(signal)
          chats.push(chatOfDialog(dialog))
        }
        return chats
      })
    },

    async watch(alias, listener, signal, onInvalid) {
      if (signal?.aborted === true) throw failureOf(undefined, { signal })
      try {
        return await active.watch(
          alias,
          (message) => {
            listener(noteOf(message))
          },
          signal,
          onInvalid,
        )
      } catch (error) {
        throw failureOf(error, { op: "watch", ...(signal === undefined ? {} : { signal }), alias })
      }
    },

    async send(alias, input, signal) {
      return run(alias, signal, operation("send", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        return sendAccepted(client, peer, input.text, {
          ...(input.replyToId === undefined ? {} : { replyTo: input.replyToId }),
          ...(input.topicId === undefined ? {} : { threadId: input.topicId }),
          ...(signal === undefined ? {} : { abortSignal: signal }),
        })
      })
    },

    async sendFiles(alias, input, signal) {
      return run(alias, signal, operation("sendFiles", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        const medias: ReturnType<typeof InputMedia.document>[] = []
        for (const [index, file] of input.files.entries()) {
          stopped(signal)
          const uploaded = await withFileDeadline(
            signal,
            (deadlineSignal) =>
              client.uploadFile({
                file: file.bytes,
                fileName: file.name,
                abortSignal: deadlineSignal,
              }),
            uploadTimedOut,
          )
          medias.push(
            InputMedia.document(uploaded, {
              fileName: file.name,
              ...(index === 0 ? { caption: input.caption } : {}),
            }),
          )
        }
        stopped(signal)
        const params = signal === undefined ? {} : { abortSignal: signal }
        let list: Awaited<ReturnType<LibraryClient["sendMediaGroup"]>> | [Awaited<ReturnType<LibraryClient["sendMedia"]>>]
        if (medias.length === 1) {
          const first = medias[0]
          if (first === undefined) return { ids: [], date: 0 }
          list = [await client.sendMedia(peer, first, params)]
        } else {
          const sent = await client.sendMediaGroup(peer, medias, params)
          list = Array.isArray(sent) ? sent : []
        }
        return {
          ids: list.map((message) => message.id),
          date: unixOf(list[0]?.date) ?? 0,
        }
      })
    },

    async edit(alias, input, signal) {
      return run(alias, signal, operation("edit", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        try {
          const edited = await client.editMessage({ chatId: peer, message: input.id, text: input.text })
          return { date: unixOf(edited.editDate) ?? unixOf(edited.date) ?? 0 }
        } catch (error) {
          if (rpcNameOf(error) !== "MESSAGE_NOT_MODIFIED") throw error
          stopped(signal)
          const found = await client.getMessages(peer, input.id)
          const current = found[0]
          if (current === null || current === undefined) throw noMessage(input.chat, input.id)
          return { date: unixOf(current.editDate) ?? unixOf(current.date) ?? 0 }
        }
      })
    },

    async remove(alias, input, signal) {
      return run(alias, signal, operation("remove", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        // In a private chat or basic group the library's messages.deleteMessages call takes no chat; the delete handler reads the message in the planned chat and proves it is the account's own before this port call.
        await client.deleteMessagesById(peer, [input.id], { revoke: true })
      })
    },

    async markRead(alias, input, signal) {
      return run(alias, signal, operation("markRead", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        await client.readHistory(peer, { maxId: input.maxId })
      })
    },

    async saveDraft(alias, input, signal) {
      return run(alias, signal, operation("saveDraft", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        await client.saveDraft(peer, { message: input.text })
      })
    },

    async react(alias, input, signal) {
      return run(
        alias,
        signal,
        operation("react", {
          chat: input.chat,
          id: input.id,
          ...(input.emoji === undefined ? {} : { emoji: input.emoji }),
        }),
        async (client) => {
          const peer = await peerOf(client, input.chat, signal)
          stopped(signal)
          try {
            await client.sendReaction({ chatId: peer, message: input.id, emoji: input.emoji ?? null })
          } catch (error) {
            if (rpcNameOf(error) === "MESSAGE_NOT_MODIFIED") return
            throw error
          }
        },
      )
    },

    async schedule(alias, input, signal) {
      return run(alias, signal, operation("schedule", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        const sent = await sendAccepted(client, peer, input.text, {
          schedule: input.sendAt * 1000,
          ...(signal === undefined ? {} : { abortSignal: signal }),
        })
        return { id: sent.id, sendAt: sent.date === 0 ? input.sendAt : sent.date }
      })
    },

    async scheduled(alias, input, signal) {
      return run(alias, signal, operation("scheduled", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        const list = await client.getAllScheduledMessages(peer)
        return list
          .map((message) => scheduledOf(message, input.chat))
          .sort((left, right) => left.sendAt - right.sendAt || left.id - right.id)
      })
    },

    async cancelScheduled(alias, input, signal) {
      return run(
        alias,
        signal,
        operation("cancelScheduled", { chat: input.chat, id: input.id }),
        async (client) => {
          const peer = await peerOf(client, input.chat, signal)
          stopped(signal)
          await client.deleteScheduledMessages(peer, [input.id])
        },
      )
    },

    async createPoll(alias, input, signal) {
      return run(alias, signal, operation("createPoll", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        const sent = await client.sendMedia(
          peer,
          InputMedia.poll({
            question: input.question,
            answers: [...input.options],
            public: !input.anonymous,
            multiple: input.multiple,
          }),
          {
            ...(signal === undefined ? {} : { abortSignal: signal }),
          },
        )
        return { id: sent.id, date: unixOf(sent.date) ?? 0 }
      })
    },

    async poll(alias, input, signal) {
      return run(alias, signal, operation("poll", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        let found: Message | null | undefined
        try {
          stopped(signal)
          const messages = await client.getMessages(peer, input.id)
          found = messages[0]
        } catch (error) {
          if (isMessageNotFound(error)) return undefined
          throw error
        }
        if (found === null || found === undefined) return undefined
        stopped(signal)
        const media = found.media
        if (media == null || media.type !== "poll") return undefined
        let poll: Poll = media
        try {
          stopped(signal)
          poll = await client.getPollResults({ chatId: peer, message: input.id })
        } catch (error) {
          if (isMessageNotFound(error)) return undefined
          throw error
        }
        return pollOf(poll)
      })
    },

    async invite(alias, input, signal) {
      return run(alias, signal, operation("invite", { chat: input.chat, user: input.user }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        const user = await userPeerOf(client, input.user, signal)
        stopped(signal)
        const missing = await client.addChatMembers(peer, user, { forwardCount: 0 })
        if (Array.isArray(missing) && missing.length > 0) throw cannotBeInvited(input.user, input.chat)
      })
    },

    async forward(alias, input, signal) {
      return run(
        alias,
        signal,
        operation("forward", { chat: input.toChat, id: input.id }),
        async (client) => {
          const fromPeer = await peerOf(client, input.fromChat, signal)
          const toPeer = await peerOf(client, input.toChat, signal)
          stopped(signal)
          let forwarded: Awaited<ReturnType<LibraryClient["forwardMessagesById"]>>
          try {
            forwarded = await client.forwardMessagesById({
              fromChatId: fromPeer,
              toChatId: toPeer,
              messages: [input.id],
            })
          } catch (error) {
            if (isMessageNotFound(error)) throw noMessage(input.fromChat, input.id)
            const name = rpcNameOf(error)
            if (name === "CHAT_FORWARDS_RESTRICTED" || name === "MESSAGE_FORWARD_FORBIDDEN") {
              throw cannotForward(input.fromChat)
            }
            throw error
          }
          const first = forwarded[0]
          if (first === undefined) throw uncertainOutcome()
          return { id: first.id, date: unixOf(first.date) ?? 0 }
        },
      )
    },

    async pin(alias, input, signal) {
      return run(alias, signal, operation("pin", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        try {
          await client.pinMessage({
            chatId: peer,
            message: input.id,
            notify: input.notify === true,
          })
        } catch (error) {
          if (rpcNameOf(error) === "MESSAGE_NOT_MODIFIED") return
          throw error
        }
      })
    },

    async unpin(alias, input, signal) {
      return run(alias, signal, operation("unpin", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        try {
          await client.unpinMessage({ chatId: peer, message: input.id })
        } catch (error) {
          if (rpcNameOf(error) === "MESSAGE_NOT_MODIFIED") return
          throw error
        }
      })
    },

    async archive(alias, input, signal) {
      return run(alias, signal, operation("archive", { chat: input.chat }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        if (input.archived) await client.archiveChats(peer)
        else await client.unarchiveChats(peer)
      })
    },

    async closePoll(alias, input, signal) {
      return run(alias, signal, operation("closePoll", { chat: input.chat, id: input.id }), async (client) => {
        const peer = await peerOf(client, input.chat, signal)
        stopped(signal)
        const closed = await client.closePoll({ chatId: peer, message: input.id })
        return pollOf(closed)
      })
    },
    }
    return port
  }
  return makePort(connections)
}
