/**
 * `events_list`: the messages posted in the confirmed chats after a cursor, oldest first.
 *
 * The scope names 1 to 16 chats, 1 to 16 folders, or both. With chats only, every id is checked against the guarded
 * port before any message is read, and the cursor keeps the window start and one bound per chat. With a folder, the
 * chats the folders show are resolved at each call and read through the shared position cursor in `folder-feed.ts`.
 * A message holding a secret is refused for good and the cursor moves past it.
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
  type Scope,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { packageName } from "../manifest.ts"
import type { TelegramChat, TelegramMessage } from "../provider/port.ts"
import { noChat } from "../provider/telegram.ts"
import {
  CHATS_SOURCE,
  checkSource,
  cursorFailure,
  decodeCursor,
  effectiveMessages,
  encodeCursor,
  isMessageId,
  isPlainObject,
  isSecond,
  messageEvent,
  pageExtras,
  parsePageInput,
} from "./events.ts"
import { folderEventsList } from "./folder-feed.ts"
import type { HandlerRuntime } from "./index.ts"
import { SCOPE_KEYS, parseScopeKeys, refuseEmptyScopeKeys } from "./scope.ts"
import { isPublicOrChannel, namedForEvents, ownerOf, privateChatsRefusal } from "./shared.ts"

const CHAT_ID = /^-?\d+$/

/** `events_list`: the messages of the named chats or folders after a cursor, oldest first. */
export function eventsListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List Telegram messages in confirmed chats or folders after a cursor, oldest first. Inputs: scope.chats or scope.folders (or both); optional source (chats), cursor, since, limit, account. Not Slack, Messaging or GWS.",
    input: EVENTS_LIST_INPUT_SCHEMA,
    output: PAGE_SCHEMA,
    async run(input, call) {
      const request = parsePageInput(input, { scopeKeys: SCOPE_KEYS }, "events_list")
      checkSource(request.source, "events_list", CHATS_SOURCE)
      const rawInput = isPlainObject(input) ? input : {}
      const rawScope = isPlainObject(rawInput["scope"]) ? rawInput["scope"] : undefined
      const parsedScope = parseScopeKeys(rawScope, "events_list")
      if (parsedScope.chats.length === 0 && parsedScope.folders.length === 0) {
        throw new SourceError({
          code: "INPUT_INVALID",
          what: "events_list needs the chats or folders to read",
          next: "Pass scope.chats with chat ids from chats_list, or scope.folders with folder ids from folders_list.",
        })
      }
      refuseEmptyScopeKeys(parsedScope)
      if (parsedScope.folders.length > 0) {
        return folderEventsList(runtime, call, request, parsedScope)
      }
      const chats = parsedScope.chats
      const scope = request.scope as Scope
      const binding = {
        plugin: runtime.manifest.plugin.name,
        source: CHATS_SOURCE,
        account: call.account,
        scope,
      }
      const state = decodeCursor(binding, request.cursor, "events_list")
      const now = (runtime.now ?? Date.now)()
      const bounds = new Map<string, number>()
      let startSeconds: number
      if (state === undefined) {
        startSeconds = Math.floor(startTime(request, now) / 1000)
      } else {
        const okShape =
          Object.keys(state).every((key) => key === "t" || key === "c") &&
          isSecond(state["t"]) &&
          isPlainObject(state["c"])
        if (!okShape) throw cursorFailure("events_list")
        const entries = Object.entries(state["c"] as Record<string, unknown>)
        for (const [chatId, value] of entries) {
          if (!CHAT_ID.test(chatId) || !chats.includes(chatId) || !isMessageId(value)) throw cursorFailure("events_list")
          bounds.set(chatId, value)
        }
        startSeconds = state["t"] as number
      }

      const owner = ownerOf(await runtime.provider.user(call.account, call.signal))
      const chatsById = new Map<string, TelegramChat>()
      const readableChats: string[] = []
      let skippedPrivate = 0
      for (const chatId of chats) {
        const found = await runtime.provider.chat(call.account, { id: chatId }, call.signal)
        if (found === undefined) throw noChat(chatId)
        if (!isPublicOrChannel(found) && !namedForEvents(runtime.eventsChats, runtime.accounts.length, call.account, found.id)) {
          skippedPrivate += 1
          continue
        }
        chatsById.set(chatId, found)
        readableChats.push(chatId)
      }

      const listed: Array<{
        readonly chatId: string
        readonly order: number
        readonly message: TelegramMessage
        readonly event: SourceEvent
        readonly at: number
      }> = []
      let anyFull = false
      for (const [order, chatId] of readableChats.entries()) {
        const bound = bounds.get(chatId)
        const found = await runtime.provider.newer(
          call.account,
          {
            chat: chatId,
            limit: request.limit + 1,
            ...(bound === undefined ? { since: startSeconds } : { afterId: bound }),
          },
          call.signal,
        )
        if (found.length > request.limit) anyFull = true
        for (const item of effectiveMessages(found)) {
          listed.push({
            chatId,
            order,
            message: item.message,
            event: messageEvent(CHATS_SOURCE, call.account, item.message, true, chatsById.get(chatId)),
            at: item.at,
          })
        }
      }
      listed.sort(
        (left, right) =>
          left.at - right.at ||
          left.order - right.order ||
          left.message.id - right.message.id,
      )
      const screened = screenEvents(listed.map((item) => item.event))
      const refusedById = new Map(screened.refused.map((entry) => [entry.external_id, entry]))
      const fits = fitPage(screened.events, request.limit, 65536)
      const events: SourceEvent[] = []
      const refused: RefusedEvent[] = []
      const nextBounds = new Map(bounds)
      let consumed = 0
      for (const item of listed) {
        if (fits > 0 && events.length === fits) break
        const drop = refusedById.get(item.event.external_id)
        if (drop === undefined) events.push(item.event)
        else refused.push(drop)
        const previous = nextBounds.get(item.chatId)
        if (previous === undefined || item.message.id > previous) nextBounds.set(item.chatId, item.message.id)
        consumed += 1
      }
      if (skippedPrivate > 0) refused.push(privateChatsRefusal(skippedPrivate))
      const cursor = encodeCursor(binding, { t: startSeconds, c: Object.fromEntries(nextBounds) }, "events_list")
      const more = consumed < listed.length || anyFull
      const extras = pageExtras(packageName, now, scope, refused)
      return eventsListResult({ source: CHATS_SOURCE, account: call.account, owner }, events, cursor, more, extras)
    },
  }
}
