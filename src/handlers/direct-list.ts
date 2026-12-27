/**
 * `direct_list` for the `direct` source: the person's private chats, both ways, oldest first.
 *
 * Private chats are the chats of kind `user` and `bot`; Saved Messages, groups and channels are left out. Every
 * private chat with a newest message is a candidate, because a chat's newest message by id can carry an older date
 * than an earlier one, so `lastMessageAt` does not bound its effective dates. The whole chat list is paged until
 * exhausted, within five chat pages, and at most 50 candidates are read. Each chat is read for `limit + 1` messages,
 * and a page consumes at most `limit` messages, counting refused ones, so a lower-id chat is not overtaken while it
 * has unfetched same-date messages.
 * Own messages carry `actors[0].self: true`. Each event carries the chat's link when one can be built and the Decisions
 * labels: `self` or `self-reply` for an own message, `direct` for another message, then `dm` and `channel:<chat id>`.
 * Each chat is read in message id order and gets an effective date, the running maximum of the dates so far in that
 * chat's read, starting from the cursor's date for the cursor's own chat and from the first message's own date
 * otherwise. The cursor is a position in the total order of effective date, numeric chat id and message id, never a
 * single message id shared across chats, so messages with overlapping per-chat ids page once and in order. A message
 * holding a secret is refused for good and the cursor moves past it.
 */
import {
  EVENTS_LIST_INPUT_SCHEMA,
  PAGE_SCHEMA,
  SourceError,
  eventsListResult,
  fitPage,
  screenEvents,
  startTime,
  type RefusedEvent,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { packageName } from "../manifest.ts"
import type { TelegramChat, TelegramMessage } from "../provider/port.ts"
import {
  DIRECT_SOURCE,
  checkSource,
  compareChat,
  compareMessages,
  decodeCursor,
  effectiveMessages,
  encodeCursor,
  isAfterPosition,
  messageEvent,
  pageExtras,
  parsePageInput,
  parsePosition,
  positionState,
  type Position,
} from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { ownerOf } from "./shared.ts"

const MAX_CANDIDATES = 50

/** `direct_list`: the messages of the person's private chats, both ways, oldest first. */
export function directListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List Telegram messages in the account's private chats with people and bots, oldest first; own messages carry self: true. Optional: source (direct), cursor, since, limit, account. Denied until a rule allows it; not Slack, Messaging or GWS.",
    input: EVENTS_LIST_INPUT_SCHEMA,
    output: PAGE_SCHEMA,
    async run(input, call) {
      const request = parsePageInput(input, {}, "direct_list")
      checkSource(request.source, "direct_list", DIRECT_SOURCE)
      const binding = {
        plugin: runtime.manifest.plugin.name,
        source: DIRECT_SOURCE,
        account: call.account,
      }
      const state = decodeCursor(binding, request.cursor, "direct_list")
      const now = (runtime.now ?? Date.now)()
      const position: Position =
        state === undefined
          ? { t: Math.floor(startTime(request, now) / 1000) }
          : parsePosition(state, "direct_list")
      const afterCursor = position.c !== undefined && position.i !== undefined

      const owner = ownerOf(await runtime.provider.user(call.account, call.signal))
      const candidates: TelegramChat[] = []
      const seenChats = new Set<string>()
      let offset: string | undefined
      let pages = 0
      let exhausted = false
      while (pages < 5) {
        const answer = await runtime.provider.chats(
          call.account,
          { limit: 100, ...(offset === undefined ? {} : { offset }) },
          call.signal,
        )
        pages += 1
        for (const chat of answer.chats) {
          if (chat.kind !== "user" && chat.kind !== "bot") continue
          if (chat.id !== position.c && chat.lastMessageAt === undefined) continue
          if (seenChats.has(chat.id)) continue
          seenChats.add(chat.id)
          candidates.push(chat)
        }
        if (answer.next === undefined) {
          exhausted = true
          break
        }
        offset = answer.next
      }
      if (!exhausted) {
        throw new SourceError({
          code: "TOO_LARGE",
          what: "direct_list did not finish reading the account's chats within five chat pages",
          next: "Use chat_read or search for the chats that need reading.",
        })
      }
      if (candidates.length > MAX_CANDIDATES) {
        throw new SourceError({
          code: "TOO_LARGE",
          what: `direct_list found more than ${MAX_CANDIDATES} private chats with messages`,
          next: "Use chat_read or search for the chats that need reading.",
        })
      }

      const listed: Array<{
        readonly message: TelegramMessage
        readonly event: SourceEvent
        readonly at: number
      }> = []
      let anyFull = false
      for (const chat of candidates) {
        const ownChat = position.c !== undefined && position.i !== undefined && chat.id === position.c
        let query: { readonly since: number } | { readonly afterId: number }
        if (position.c === undefined || position.i === undefined) {
          query = { since: position.t }
        } else {
          const order = compareChat(chat.id, position.c)
          if (order < 0) query = { since: position.t + 1 }
          else if (order === 0) query = { afterId: position.i }
          else query = { since: position.t }
        }
        const found = await runtime.provider.newer(
          call.account,
          { chat: chat.id, limit: request.limit + 1, ...query },
          call.signal,
        )
        const eligible = effectiveMessages(found, ownChat ? { floor: position.t } : {})
        if (found.length > request.limit && eligible.length > 0) anyFull = true
        for (const item of eligible) {
          const order = { date: item.at, chatId: item.message.chatId, id: item.message.id }
          if (afterCursor && !isAfterPosition(order, position)) continue
          listed.push({
            message: item.message,
            event: messageEvent(DIRECT_SOURCE, call.account, item.message, true, chat),
            at: item.at,
          })
        }
      }
      listed.sort((left, right) =>
        compareMessages(
          { date: left.at, chatId: left.message.chatId, id: left.message.id },
          { date: right.at, chatId: right.message.chatId, id: right.message.id },
        ),
      )
      const screened = screenEvents(listed.map((item) => item.event))
      const refusedById = new Map(screened.refused.map((entry) => [entry.external_id, entry]))
      const fits = fitPage(screened.events, request.limit, 65536)
      const events: SourceEvent[] = []
      const refused: RefusedEvent[] = []
      let consumed = 0
      let lastConsumed: { readonly message: TelegramMessage; readonly at: number } | undefined
      for (const item of listed) {
        if (fits > 0 && events.length === fits) break
        if (consumed >= request.limit) break
        const drop = refusedById.get(item.event.external_id)
        if (drop === undefined) events.push(item.event)
        else refused.push(drop)
        lastConsumed = { message: item.message, at: item.at }
        consumed += 1
      }
      const nextPosition: Position =
        lastConsumed === undefined
          ? position
          : { t: lastConsumed.at, c: lastConsumed.message.chatId, i: lastConsumed.message.id }
      const cursor = encodeCursor(binding, positionState(nextPosition), "direct_list")
      const more = consumed < listed.length || anyFull
      const extras = pageExtras(packageName, now, undefined, refused)
      return eventsListResult({ source: DIRECT_SOURCE, account: call.account, owner }, events, cursor, more, extras)
    },
  }
}
