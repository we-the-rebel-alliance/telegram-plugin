/**
 * The real Telegram port: plain-data answers built from the bundled client.
 *
 * Adapter table (`port method` -> library calls):
 *
 * | Port method | Library calls |
 * |---|---|
 * | `user` | `getMe` |
 * | `chats` | `iterDialogs` |
 * | `chat` | `findDialogs` |
 * | `history` | `getHistory` |
 * | `newer` | `getHistory` with `reverse: true` |
 * | `message` | `getMessages` |
 * | `download` | `getMessages`, then `downloadAsBuffer` |
 * | `search` | `searchMessages` inside one chat, `searchGlobal` across chats |
 * | `thread` | `getDiscussionMessage`, then `searchMessages` with `threadId` |
 * | `mentions` | `searchGlobal` with query `@` |
 * | `folders` | `getFolders` |
 * | `folderChats` | `getFolders`, then `iterDialogs` with the folder |
 * | `watch` | `onNewMessage` through the connection manager |
 * | `send` | `sendText` with `replyTo` and `threadId` |
 * | `sendFiles` | `sendMediaGroup` with document inputs |
 * | `edit` | `editMessage` |
 * | `remove` | `deleteMessagesById` with `revoke: true` |
 * | `markRead` | `readHistory` |
 * | `saveDraft` | `saveDraft` |
 * | `react` | `sendReaction` |
 * | `schedule` | `sendText` with `schedule` |
 * | `scheduled` | `getAllScheduledMessages` |
 * | `cancelScheduled` | `deleteScheduledMessages` |
 * | `createPoll` | `sendMedia` with `InputMedia.poll` |
 * | `poll` | `getMessages`, then `getPollResults` |
 * | `invite` | `addChatMembers` with `forwardCount: 0` |
 *
 * Reads never mark anything read. Every caught library error goes through `failureOf`. Signals are checked before every
 * library call and passed to every library call that accepts one. The library reads a bare string given as a file as a
 * Telegram file id rather than a local path, so `sendFiles` gives it each file's bytes as a buffer with `fileName` set to
 * the port's name.
 */
import {
  InputMedia,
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
import { failure } from "../errors.ts"
import type { Connections } from "./connections.ts"
import { failureOf, isMessageNotFound, isPeerNotFound, isSessionGone, rpcNameOf, type FailureContext, type FailureOperation } from "./failures.ts"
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
import { badOffset, cannotBeInvited, fileTooLarge, noChat, noFile, noMessage } from "./telegram.ts"

type FileMedia = Photo | Document | Audio | Voice | Sticker | Video
type SearchGlobalParams = NonNullable<Parameters<LibraryClient["searchGlobal"]>[0]>
type SearchGlobalOffset = NonNullable<SearchGlobalParams["offset"]>
type GetHistoryParams = NonNullable<Parameters<LibraryClient["getHistory"]>[1]>
type GetHistoryOffset = NonNullable<GetHistoryParams["offset"]>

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

export const parseChatId = markedIdOf
export const chatIdNumber = markedIdOf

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
  if (peer.chatType === "group") return "group"
  if (peer.chatType === "channel") return "channel"
  return "supergroup"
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
  return {
    id: chatIdOf(peer.id),
    kind,
    title: kind === "self" ? "Saved Messages" : peerTitle(peer),
    ...(username === undefined ? {} : { username }),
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

/** Map one library message to plain data; files are metadata only and unknown media has no file. */
export function messageOf(message: Message): TelegramMessage {
  const date = unixOf(message.date) ?? 0
  const editDate = unixOf(message.editDate)
  const reply = message.replyToMessage
  const replyId = numberOrUndefined(reply?.id)
  const threadId = numberOrUndefined(reply?.threadId)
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

function parseOffset(token: string | undefined): number {
  if (token === undefined) return 0
  const match = /^v1:([0-9]+)$/.exec(token)
  if (match === null) throw badOffset()
  const offset = Number(match[1])
  if (!Number.isSafeInteger(offset)) throw badOffset()
  return offset
}

function offsetToken(offset: number): string {
  return `v1:${offset}`
}

function chatNumber(chat: string): number {
  const value = markedIdOf(chat)
  if (value === undefined) throw noChat(chat)
  return value
}

function userNumber(user: string): number {
  if (!/^[1-9][0-9]{0,19}$/.test(user)) throw noChat(user)
  const value = Number(user)
  if (!Number.isSafeInteger(value)) throw noChat(user)
  return value
}

function byNewest(left: TelegramMessage, right: TelegramMessage): number {
  return right.date - left.date || right.id - left.id || left.chatId.localeCompare(right.chatId)
}

/** Build the real Telegram port over the per-alias connection manager. */
export function createAdapter(connections: Connections): TelegramPort {
  const run = async <T>(
    alias: string,
    signal: AbortSignal | undefined,
    context: Omit<FailureContext, "alias" | "signal">,
    action: (client: LibraryClient) => Promise<T>,
  ): Promise<T> => {
    if (signal?.aborted === true) throw failureOf(undefined, { signal })
    try {
      return await connections.use(alias, signal, async (client) => {
        if (signal?.aborted === true) throw failureOf(undefined, { signal })
        return action(client)
      })
    } catch (error) {
      throw failureOf(error, { ...context, ...(signal === undefined ? {} : { signal }), alias })
    }
  }

  const operation = (
    op: FailureOperation,
    extra: Omit<FailureContext, "op"> = {},
  ): Omit<FailureContext, "alias" | "signal"> => ({ op, ...extra })

  const stopped = (signal: AbortSignal | undefined): void => {
    if (signal?.aborted === true) throw failureOf(undefined, { signal })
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
  ): Promise<Message[]> => {
    const visible: Message[] = []
    let offset: number | undefined
    while (visible.length < needed) {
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
      if (visible.length >= needed) break
      const next = page.next
      if (next === undefined || next === offset) break
      offset = next
    }
    return visible
  }

  const collectGlobalSearch = async (
    client: LibraryClient,
    params: { readonly query: string; readonly since?: number; readonly until?: number },
    needed: number,
    accept: (message: Message) => boolean,
    signal: AbortSignal | undefined,
  ): Promise<Message[]> => {
    const visible: Message[] = []
    let offset: SearchGlobalOffset | undefined
    while (visible.length < needed) {
      stopped(signal)
      const remaining = needed - visible.length
      const page = await client.searchGlobal({
        query: params.query,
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
      if (visible.length >= needed) break
      const next = page.next
      if (next === undefined) break
      if (offset !== undefined && next.id === offset.id && next.rate === offset.rate) break
      offset = next
    }
    return visible
  }

  return {
    async user(alias, signal) {
      return run(alias, signal, operation("user"), async (client) => {
        stopped(signal)
        return userOf(await client.getMe())
      })
    },

    async chats(alias, input, signal) {
      return run(alias, signal, operation("chats"), async (client) => {
        const offset = parseOffset(input.offset)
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
        return {
          chats: slice.map(chatOfDialog),
          ...(more ? { next: offsetToken(offset + slice.length) } : {}),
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
        const peer = chatNumber(input.chat)
        const limit = Math.max(0, input.limit)
        if (limit === 0) return []
        const kept: TelegramMessage[] = []
        let offset: GetHistoryOffset | undefined
        for (;;) {
          stopped(signal)
          const page = await client.getHistory(peer, {
            limit,
            ...(offset === undefined ? {} : { offset }),
            ...(input.beforeId === undefined ? {} : { maxId: input.beforeId }),
            ...(input.afterId === undefined ? {} : { minId: input.afterId }),
          })
          const list = [...page]
          if (list.length === 0) break
          for (const message of list) {
            const held = messageOf(message)
            if (input.since !== undefined && held.date < input.since) continue
            if (input.until !== undefined && held.date > input.until) continue
            if (input.fromId !== undefined && held.from?.id !== input.fromId) continue
            kept.push(held)
            if (kept.length >= limit) break
          }
          if (kept.length >= limit) break
          const next = page.next
          if (next === undefined) break
          if (offset !== undefined && next.id === offset.id && next.date === offset.date) break
          offset = next
        }
        kept.sort(byNewest)
        return kept.slice(0, limit)
      })
    },

    async newer(alias, input, signal) {
      return run(alias, signal, operation("newer", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
        const limit = Math.max(0, input.limit)
        if (limit === 0) return []
        stopped(signal)
        const page = await client.getHistory(peer, {
          limit,
          reverse: true,
          offset:
            input.afterId !== undefined
              ? { id: input.afterId + 1, date: 0 }
              : { id: 1, date: input.since ?? 0 },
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
        const peer = chatNumber(input.chat)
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
          const peer = chatNumber(input.chat)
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
          const bytes = await client.downloadAsBuffer(media, {
            limit: input.maxBytes + 1,
            ...(file.size === undefined ? {} : { fileSize: file.size }),
            ...(signal === undefined ? {} : { abortSignal: signal }),
          })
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
          const offset = parseOffset(input.offset)
          const limit = Math.max(0, input.limit)
          if (input.fromId !== undefined && input.chat === undefined) {
            throw failure(
              "INPUT_INVALID",
              "search across every chat cannot filter by sender",
              "Pass a chat with the sender filter.",
            )
          }
          const needed = offset + limit + 1
          let messages: TelegramMessage[]
          if (input.chat !== undefined) {
            const peer = chatNumber(input.chat)
            const fromNumber = input.fromId === undefined ? undefined : markedIdOf(input.fromId)
            if (input.fromId !== undefined && fromNumber === undefined) return { messages: [] }
            const raw = await collectChatSearch(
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
            )
            messages = raw.map(messageOf).sort(byNewest)
          } else {
            const raw = await collectGlobalSearch(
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
            )
            messages = raw.map(messageOf).sort(byNewest)
          }
          const slice = messages.slice(offset, offset + limit)
          const more = messages.length > offset + slice.length
          return { messages: slice, ...(more ? { next: offsetToken(offset + slice.length) } : {}) }
        },
      )
    },

    async thread(alias, input, signal) {
      return run(alias, signal, operation("thread", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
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
          if (isSessionGone(error)) throw error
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
        const offset = parseOffset(input.offset)
        const limit = Math.max(0, input.limit)
        const needed = offset + limit + 1
        const raw = await collectGlobalSearch(
          client,
          { query: "@", since: input.since },
          needed,
          (message) => {
            const held = messageOf(message)
            return held.mentioned && held.date >= input.since
          },
          signal,
        )
        const visible = raw.map(messageOf).sort(byNewest)
        const slice = visible.slice(offset, offset + limit)
        const more = visible.length > offset + slice.length
        return { messages: slice, ...(more ? { next: offsetToken(offset + slice.length) } : {}) }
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

    async watch(alias, listener, signal) {
      if (signal?.aborted === true) throw failureOf(undefined, { signal })
      try {
        return await connections.watch(
          alias,
          (message) => {
            listener(noteOf(message))
          },
          signal,
        )
      } catch (error) {
        throw failureOf(error, { op: "watch", ...(signal === undefined ? {} : { signal }), alias })
      }
    },

    async send(alias, input, signal) {
      return run(alias, signal, operation("send", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
        stopped(signal)
        const sent = await client.sendText(peer, input.text, {
          ...(input.replyToId === undefined ? {} : { replyTo: input.replyToId }),
          ...(input.topicId === undefined ? {} : { threadId: input.topicId }),
          ...(signal === undefined ? {} : { abortSignal: signal }),
        })
        return { id: sent.id, date: unixOf(sent.date) ?? 0 }
      })
    },

    async sendFiles(alias, input, signal) {
      return run(alias, signal, operation("sendFiles", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
        const medias = input.files.map((file, index) =>
          InputMedia.document(file.bytes, {
            fileName: file.name,
            ...(index === 0 ? { caption: input.caption } : {}),
          }),
        )
        stopped(signal)
        const sent = await client.sendMediaGroup(peer, medias, {
          ...(signal === undefined ? {} : { abortSignal: signal }),
        })
        const list = Array.isArray(sent) ? sent : []
        return {
          ids: list.map((message) => message.id),
          date: unixOf(list[0]?.date) ?? 0,
        }
      })
    },

    async edit(alias, input, signal) {
      return run(alias, signal, operation("edit", { chat: input.chat, id: input.id }), async (client) => {
        const peer = chatNumber(input.chat)
        stopped(signal)
        const edited = await client.editMessage({ chatId: peer, message: input.id, text: input.text })
        return { date: unixOf(edited.editDate) ?? unixOf(edited.date) ?? 0 }
      })
    },

    async remove(alias, input, signal) {
      return run(alias, signal, operation("remove", { chat: input.chat, id: input.id }), async (client) => {
        const peer = chatNumber(input.chat)
        stopped(signal)
        await client.deleteMessagesById(peer, [input.id], { revoke: true })
      })
    },

    async markRead(alias, input, signal) {
      return run(alias, signal, operation("markRead", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
        stopped(signal)
        await client.readHistory(peer, { maxId: input.maxId })
      })
    },

    async saveDraft(alias, input, signal) {
      return run(alias, signal, operation("saveDraft", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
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
          const peer = chatNumber(input.chat)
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
        const peer = chatNumber(input.chat)
        stopped(signal)
        const sent = await client.sendText(peer, input.text, {
          schedule: input.sendAt * 1000,
          ...(signal === undefined ? {} : { abortSignal: signal }),
        })
        return { id: sent.id, sendAt: unixOf(sent.date) ?? input.sendAt }
      })
    },

    async scheduled(alias, input, signal) {
      return run(alias, signal, operation("scheduled", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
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
          const peer = chatNumber(input.chat)
          stopped(signal)
          await client.deleteScheduledMessages(peer, [input.id])
        },
      )
    },

    async createPoll(alias, input, signal) {
      return run(alias, signal, operation("createPoll", { chat: input.chat }), async (client) => {
        const peer = chatNumber(input.chat)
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
        const peer = chatNumber(input.chat)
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
        const peer = chatNumber(input.chat)
        const user = userNumber(input.user)
        stopped(signal)
        const missing = await client.addChatMembers(peer, user, { forwardCount: 0 })
        if (Array.isArray(missing) && missing.length > 0) throw cannotBeInvited(input.user, input.chat)
      })
    },
  }
}

export const createPort = createAdapter
