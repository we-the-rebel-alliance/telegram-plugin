/**
 * `events_list` for a scope with `folders`: the messages of the chats the folders show at the call plus any explicit
 * chats, oldest first.
 *
 * Folder membership is resolved on every call and never stored, so a chat that moves in is answered from the cursor's
 * position on and a chat that moves out is left out. Each chat is read in message id order. Every message gets an
 * effective date, the running maximum of the dates so far in that chat's read, starting from the cursor's date for
 * the cursor's own chat and from the first message's own date otherwise. Effective dates never fall within a chat and
 * drive the hold-back, the merge across chats and the cursor's date; an event keeps its real date. Messages whose
 * effective date is in the current second or later are held back, and so is every later message of that chat. The
 * cursor is a position in the total order of effective date, numeric chat id and message id. A drained read moves the
 * window start to a floor 60 seconds behind the clock so late-visible messages are kept while old activity stops
 * counting as a candidate. Each chat is read for `limit + 1` messages, and a page consumes at most `limit` messages,
 * counting refused ones, so a full chat is not overtaken and consumed messages stay a prefix by id.
 */
import {
  SourceError,
  eventsListResult,
  fitPage,
  screenEvents,
  startTime,
  type EventsListRequest,
  type EventsListResult,
  type RefusedEvent,
  type Scope,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { packageName } from "../manifest.ts"
import type { TelegramMessage } from "../provider/port.ts"
import {
  CHATS_SOURCE,
  compareChat,
  compareMessages,
  decodeCursor,
  encodeCursor,
  messageEvent,
  pageExtras,
  parsePosition,
  positionState,
  type Position,
} from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { resolveScopeChats, type ParsedScope } from "./scope.ts"
import { ownerOf } from "./shared.ts"

const MAX_CANDIDATES = 100
/** Seconds of late-visible messages a drained cursor keeps in its window, tolerating delivery lag or a fast local clock. */
const LATE_MESSAGE_GRACE_SECONDS = 60

/** `events_list` with a folder in its scope: read the chats the folders show at this call. */
export async function folderEventsList(
  runtime: HandlerRuntime,
  call: MethodCall,
  request: EventsListRequest,
  parsed: ParsedScope,
): Promise<EventsListResult> {
  const scope = request.scope as Scope
  const binding = {
    plugin: runtime.manifest.plugin.name,
    source: CHATS_SOURCE,
    account: call.account,
    scope,
  }
  const state = decodeCursor(binding, request.cursor, "events_list")
  const now = (runtime.now ?? Date.now)()
  const currentSecond = Math.floor(now / 1000)
  const position: Position =
    state === undefined
      ? { t: Math.floor(startTime(request, now) / 1000) }
      : parsePosition(state, "events_list")

  const owner = ownerOf(await runtime.provider.user(call.account, call.signal))
  const resolved = await resolveScopeChats(runtime.provider, call.account, parsed, {
    verifyChats: true,
    signal: call.signal,
  })
  const candidates = [...(resolved?.chats.values() ?? [])].filter(
    (chat) => chat.lastMessageAt === undefined || chat.lastMessageAt >= position.t,
  )
  if (candidates.length > MAX_CANDIDATES) {
    throw new SourceError({
      code: "TOO_LARGE",
      what: `events_list found more than ${MAX_CANDIDATES} active chats in its scope`,
      next: "Call events_list again with a later since, without a cursor, or confirm fewer chats.",
    })
  }

  const listed: Array<{ readonly message: TelegramMessage; readonly event: SourceEvent; readonly at: number }> = []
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
    const eligible: Array<{ readonly message: TelegramMessage; readonly at: number }> = []
    let floor = ownChat ? position.t : undefined
    for (const message of found) {
      const at = floor === undefined ? message.date : Math.max(message.date, floor)
      floor = at
      if (at >= currentSecond) break
      eligible.push({ message, at })
    }
    if (found.length > request.limit && eligible.length > 0) anyFull = true
    for (const item of eligible) {
      listed.push({
        message: item.message,
        event: messageEvent(CHATS_SOURCE, call.account, item.message),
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

  const leftOver = consumed < listed.length
  const more = leftOver || anyFull
  const consumedPosition: Position | undefined =
    lastConsumed === undefined
      ? undefined
      : { t: lastConsumed.at, c: lastConsumed.message.chatId, i: lastConsumed.message.id }
  let nextPosition: Position
  if (more) {
    nextPosition = consumedPosition ?? position
  } else {
    const base = consumedPosition ?? position
    const floor = currentSecond - LATE_MESSAGE_GRACE_SECONDS
    nextPosition = base.t < floor ? { t: floor } : base
  }
  const cursor = encodeCursor(binding, positionState(nextPosition), "events_list")
  const extras = pageExtras(packageName, now, scope, refused)
  return eventsListResult({ source: CHATS_SOURCE, account: call.account, owner }, events, cursor, more, extras)
}
