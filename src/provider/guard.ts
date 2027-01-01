/**
 * The login-code guard: Telegram's service chat carries login codes and never leaves the port.
 *
 * `withLoginCodeGuard` wraps a port and drops the service chat from every list, read, search, mention, folder, poll and
 * schedule queue answer, drops watch notes whose chat or sender is the service chat or whose chat id is not canonical,
 * and refuses every write, file send, schedule queue call, poll creation, invite and download to it or with a
 * non-canonical chat id, for every account, with no option to turn it off. An invite also refuses the service user or
 * a non-canonical user id. A download also refuses a message the guard hides, such as one from the service user. The
 * wrapper is idempotent,
 * so a guarded port is never wrapped twice. A message or scheduled entry whose chat or sender is the service chat is
 * dropped as well. This module is the only place the service chat id appears in the handlers' path.
 */
import type { TelegramChat, TelegramFolder, TelegramMessage, TelegramNote, TelegramPoll, TelegramPort, TelegramScheduled, TelegramUser } from "./port.ts"
import { noChat, noMessage, noUser } from "./telegram.ts"

/** The Telegram service chat's user id as a signed decimal string. Login codes arrive from it. */
export const SERVICE_CHAT_ID = "777000"

const guarded = new WeakSet<TelegramPort>()
const CANONICAL_CHAT_ID = /^(?:-?[1-9]\d{0,19})$/
const CANONICAL_USER_ID = /^[1-9]\d{0,19}$/

function visibleMessage(message: TelegramMessage): boolean {
  return message.chatId !== SERVICE_CHAT_ID && message.from?.id !== SERVICE_CHAT_ID
}

/** Wrap a port so the login-code service chat never appears in any answer. Wrapping a guarded port returns it unchanged. */
export function withLoginCodeGuard(port: TelegramPort): TelegramPort {
  if (guarded.has(port)) return port
  const wrapped = guardPort(port)
  guarded.add(wrapped)
  return wrapped
}

function guardPort(port: TelegramPort): TelegramPort {
  return {
    async withSession<T>(
      alias: string,
      signal: AbortSignal | undefined,
      action: (bound: TelegramPort) => Promise<T>,
    ): Promise<T> {
      return port.withSession(alias, signal, (bound) => action(withLoginCodeGuard(bound)))
    },
    async user(alias: string, signal?: AbortSignal): Promise<TelegramUser> {
      return port.user(alias, signal)
    },
    async chats(
      alias: string,
      input: { readonly limit: number; readonly offset?: string },
      signal?: AbortSignal,
    ): Promise<{ readonly chats: readonly TelegramChat[]; readonly next?: string }> {
      const page = await port.chats(alias, input, signal)
      return {
        chats: page.chats.filter((chat) => chat.id !== SERVICE_CHAT_ID),
        ...(page.next === undefined ? {} : { next: page.next }),
      }
    },
    async chat(alias: string, ref: { readonly id: string } | { readonly username: string }, signal?: AbortSignal): Promise<TelegramChat | undefined> {
      if ("id" in ref && ref.id === SERVICE_CHAT_ID) return undefined
      const found = await port.chat(alias, ref, signal)
      return found === undefined || found.id === SERVICE_CHAT_ID ? undefined : found
    },
    async history(
      alias: string,
      input: { readonly chat: string; readonly limit: number; readonly beforeId?: number; readonly afterId?: number; readonly since?: number; readonly until?: number; readonly fromId?: string },
      signal?: AbortSignal,
    ): Promise<readonly TelegramMessage[]> {
      if (input.chat === SERVICE_CHAT_ID) throw noChat(input.chat)
      const messages = await port.history(alias, input, signal)
      return messages.filter(visibleMessage)
    },
    async newer(
      alias: string,
      input: { readonly chat: string; readonly limit: number; readonly afterId?: number; readonly since?: number },
      signal?: AbortSignal,
    ): Promise<readonly TelegramMessage[]> {
      if (input.chat === SERVICE_CHAT_ID) throw noChat(input.chat)
      if (input.limit <= 0) return []
      const visible: TelegramMessage[] = []
      let afterId = input.afterId
      let remaining = input.limit
      const sinceThreshold = input.afterId === undefined ? input.since : undefined
      let started = sinceThreshold === undefined
      for (;;) {
        const messages = await port.newer(
          alias,
          {
            chat: input.chat,
            limit: remaining,
            ...(afterId === undefined
              ? input.since === undefined
                ? {}
                : { since: input.since }
              : { afterId }),
          },
          signal,
        )
        for (const message of messages) {
          if (!visibleMessage(message)) continue
          if (!started) {
            if (sinceThreshold !== undefined && message.date < sinceThreshold) continue
            started = true
          }
          visible.push(message)
          if (visible.length >= input.limit) return visible.slice(0, input.limit)
        }
        if (messages.length < remaining) return visible
        const last = messages[messages.length - 1]
        if (last === undefined) return visible
        afterId = last.id
        remaining = input.limit - visible.length
        if (remaining <= 0) return visible.slice(0, input.limit)
      }
    },
    async message(alias: string, input: { readonly chat: string; readonly id: number }, signal?: AbortSignal): Promise<TelegramMessage | undefined> {
      if (input.chat === SERVICE_CHAT_ID) throw noChat(input.chat)
      const found = await port.message(alias, input, signal)
      return found === undefined || !visibleMessage(found) ? undefined : found
    },
    async download(
      alias: string,
      input: { readonly chat: string; readonly id: number; readonly index: number; readonly maxBytes: number },
      signal?: AbortSignal,
    ): Promise<Uint8Array> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      const found = await port.message(alias, { chat: input.chat, id: input.id }, signal)
      if (found === undefined || !visibleMessage(found)) throw noMessage(input.chat, input.id)
      return port.download(alias, input, signal)
    },
    async search(
      alias: string,
      input: { readonly query: string; readonly chat?: string; readonly fromId?: string; readonly since?: number; readonly until?: number; readonly limit: number; readonly offset?: string },
      signal?: AbortSignal,
    ): Promise<{ readonly messages: readonly TelegramMessage[]; readonly next?: string }> {
      if (input.chat === SERVICE_CHAT_ID) throw noChat(input.chat)
      const page = await port.search(alias, input, signal)
      return {
        messages: page.messages.filter(visibleMessage),
        ...(page.next === undefined ? {} : { next: page.next }),
      }
    },
    async thread(
      alias: string,
      input: { readonly chat: string; readonly rootId: number; readonly limit: number; readonly beforeId?: number },
      signal?: AbortSignal,
    ): Promise<readonly TelegramMessage[]> {
      if (input.chat === SERVICE_CHAT_ID) throw noChat(input.chat)
      const messages = await port.thread(alias, input, signal)
      return messages.filter(visibleMessage)
    },
    async mentions(alias: string, input: { readonly since: number; readonly limit: number; readonly offset?: string }, signal?: AbortSignal): Promise<{ readonly messages: readonly TelegramMessage[]; readonly next?: string }> {
      const page = await port.mentions(alias, input, signal)
      return {
        messages: page.messages.filter(visibleMessage),
        ...(page.next === undefined ? {} : { next: page.next }),
      }
    },
    async folders(alias: string, signal?: AbortSignal): Promise<readonly TelegramFolder[]> {
      return port.folders(alias, signal)
    },
    async folderChats(
      alias: string,
      input: { readonly folder: number },
      signal?: AbortSignal,
    ): Promise<readonly TelegramChat[] | undefined> {
      const found = await port.folderChats(alias, input, signal)
      if (found === undefined) return undefined
      return found.filter((chat) => chat.id !== SERVICE_CHAT_ID)
    },
    async watch(
      alias: string,
      listener: (note: TelegramNote) => void,
      signal?: AbortSignal,
      onInvalid?: () => void,
    ) {
      return port.watch(
        alias,
        (note) => {
          if (!CANONICAL_CHAT_ID.test(note.chatId)) return
          if (note.chatId === SERVICE_CHAT_ID || note.fromId === SERVICE_CHAT_ID) return
          listener(note)
        },
        signal,
        onInvalid,
      )
    },
    async send(
      alias: string,
      input: { readonly chat: string; readonly text: string; readonly replyToId?: number; readonly topicId?: number },
      signal?: AbortSignal,
    ): Promise<{ readonly id: number; readonly date: number }> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.send(alias, input, signal)
    },
    async sendFiles(
      alias: string,
      input: {
        readonly chat: string
        readonly caption: string
        readonly files: readonly { readonly name: string; readonly bytes: Uint8Array }[]
      },
      signal?: AbortSignal,
    ): Promise<{ readonly ids: readonly number[]; readonly date: number }> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.sendFiles(alias, input, signal)
    },
    async edit(
      alias: string,
      input: { readonly chat: string; readonly id: number; readonly text: string },
      signal?: AbortSignal,
    ): Promise<{ readonly date: number }> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.edit(alias, input, signal)
    },
    async remove(
      alias: string,
      input: { readonly chat: string; readonly id: number },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.remove(alias, input, signal)
    },
    async markRead(
      alias: string,
      input: { readonly chat: string; readonly maxId: number },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.markRead(alias, input, signal)
    },
    async saveDraft(
      alias: string,
      input: { readonly chat: string; readonly text: string },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.saveDraft(alias, input, signal)
    },
    async react(
      alias: string,
      input: { readonly chat: string; readonly id: number; readonly emoji?: string },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.react(alias, input, signal)
    },
    async schedule(
      alias: string,
      input: { readonly chat: string; readonly text: string; readonly sendAt: number },
      signal?: AbortSignal,
    ): Promise<{ readonly id: number; readonly sendAt: number }> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.schedule(alias, input, signal)
    },
    async scheduled(
      alias: string,
      input: { readonly chat: string },
      signal?: AbortSignal,
    ): Promise<readonly TelegramScheduled[]> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      const entries = await port.scheduled(alias, input, signal)
      return entries.filter((entry) => entry.chatId !== SERVICE_CHAT_ID && entry.from?.id !== SERVICE_CHAT_ID)
    },
    async cancelScheduled(
      alias: string,
      input: { readonly chat: string; readonly id: number },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.cancelScheduled(alias, input, signal)
    },
    async createPoll(
      alias: string,
      input: {
        readonly chat: string
        readonly question: string
        readonly options: readonly string[]
        readonly multiple: boolean
        readonly anonymous: boolean
      },
      signal?: AbortSignal,
    ): Promise<{ readonly id: number; readonly date: number }> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.createPoll(alias, input, signal)
    },
    async poll(
      alias: string,
      input: { readonly chat: string; readonly id: number },
      signal?: AbortSignal,
    ): Promise<TelegramPoll | undefined> {
      if (input.chat === SERVICE_CHAT_ID) throw noChat(input.chat)
      return port.poll(alias, input, signal)
    },
    async invite(
      alias: string,
      input: { readonly chat: string; readonly user: string },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      if (input.user === SERVICE_CHAT_ID || !CANONICAL_USER_ID.test(input.user)) throw noUser(input.user)
      return port.invite(alias, input, signal)
    },
    async forward(
      alias: string,
      input: { readonly fromChat: string; readonly toChat: string; readonly id: number },
      signal?: AbortSignal,
    ): Promise<{ readonly id: number; readonly date: number }> {
      if (input.fromChat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.fromChat)) throw noChat(input.fromChat)
      if (input.toChat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.toChat)) throw noChat(input.toChat)
      const found = await port.message(alias, { chat: input.fromChat, id: input.id }, signal)
      if (found === undefined || !visibleMessage(found)) throw noMessage(input.fromChat, input.id)
      return port.forward(alias, input, signal)
    },
    async pin(
      alias: string,
      input: { readonly chat: string; readonly id: number; readonly notify?: boolean },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.pin(alias, input, signal)
    },
    async unpin(
      alias: string,
      input: { readonly chat: string; readonly id: number },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.unpin(alias, input, signal)
    },
    async archive(
      alias: string,
      input: { readonly chat: string; readonly archived: boolean },
      signal?: AbortSignal,
    ): Promise<void> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.archive(alias, input, signal)
    },
    async closePoll(
      alias: string,
      input: { readonly chat: string; readonly id: number },
      signal?: AbortSignal,
    ): Promise<TelegramPoll> {
      if (input.chat === SERVICE_CHAT_ID || !CANONICAL_CHAT_ID.test(input.chat)) throw noChat(input.chat)
      return port.closePoll(alias, input, signal)
    },
  }
}
