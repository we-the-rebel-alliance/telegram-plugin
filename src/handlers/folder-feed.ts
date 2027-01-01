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
import type { CursorBinding } from "@we-the-rebel-alliance/plugin-contract/cursor"
import type { Owner } from "@we-the-rebel-alliance/plugin-contract/manifest"
import {
  SourceError,
  eventsListResult,
  startTime,
  type EventsListRequest,
  type EventsListResult,
  type RefusedEvent,
  type Scope,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { packageName } from "../manifest.ts"
import type { TelegramChat, TelegramMessage } from "../provider/port.ts"
import { noChat } from "../provider/telegram.ts"
import {
  CHATS_SOURCE,
  assertPageFits,
  checkCursorOwner,
  compareChat,
  compareMessages,
  decodeCursor,
  effectiveMessages,
  encodeCursor,
  fitPageItems,
  messageEvent,
  ownerChatIdOf,
  pageExtras,
  parsePosition,
  positionState,
  savedChatFailure,
  screenMessageEvents,
  type Position,
} from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import type { ParsedScope } from "./scope.ts"
import { isPublicOrChannel, namedForEvents, ownerOf, privateChatsRefusal } from "./shared.ts"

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
  const cursor = decodeCursor(binding, request.cursor, "events_list")
  const owner = ownerOf(await runtime.provider.user(call.account, call.signal))
  const state = cursor === undefined ? undefined : checkCursorOwner(cursor, owner, "events_list")
  const now = (runtime.now ?? Date.now)()
  const position: Position =
    state === undefined
      ? { t: Math.floor(startTime(request, now) / 1000) }
      : parsePosition(state, "events_list", owner)

  const chatNamed = (id: string): boolean => namedForEvents(runtime.eventsChats, runtime.accounts.length, call.account, id)
  const allChats = new Map<string, TelegramChat>()
  const explicitlyAllowed = new Set<string>()
  for (const chatId of parsed.chats) {
    const found = await runtime.provider.chat(call.account, { id: chatId }, call.signal)
    if (found === undefined) throw chatId === ownerChatIdOf(owner) ? savedChatFailure() : noChat(chatId)
    if (!allChats.has(found.id)) allChats.set(found.id, found)
    if (chatNamed(found.id)) explicitlyAllowed.add(found.id)
  }
  for (const folderId of parsed.folders) {
    const found = await runtime.provider.folderChats(call.account, { folder: Number(folderId) }, call.signal)
    if (found === undefined) {
      throw new SourceError({
        code: "INPUT_INVALID",
        what: `the account has no folder ${folderId}`,
        next: "List the folders with folders_list and confirm the scope again.",
      })
    }
    const folderAllowed = namedForEvents(runtime.eventsFolders, runtime.accounts.length, call.account, folderId)
    for (const chat of found) {
      if (!allChats.has(chat.id)) allChats.set(chat.id, chat)
      if (folderAllowed || chatNamed(chat.id)) explicitlyAllowed.add(chat.id)
    }
  }
  const readable: TelegramChat[] = []
  let skippedPrivate = 0
  for (const chat of allChats.values()) {
    if (isPublicOrChannel(chat) || explicitlyAllowed.has(chat.id)) {
      readable.push(chat)
    } else {
      skippedPrivate += 1
    }
  }
  return walkChatsByPosition({
    runtime,
    call,
    request,
    binding,
    owner,
    position,
    now,
    readable,
    skippedPrivate,
    scope,
  })
}

/** Shared Position-cursor walk over a dynamically resolved set of chats, oldest first. */
export async function walkChatsByPosition(input: {
  readonly runtime: HandlerRuntime
  readonly call: MethodCall
  readonly request: EventsListRequest
  readonly binding: CursorBinding
  readonly owner: Owner
  readonly position: Position
  readonly now: number
  readonly readable: readonly TelegramChat[]
  readonly skippedPrivate: number
  readonly scope: Scope | undefined
  readonly extraCursorState?: Readonly<Record<string, unknown>>
}): Promise<EventsListResult> {
  const { runtime, call, request, binding, owner, position, now, readable, skippedPrivate, scope, extraCursorState } = input
  const currentSecond = Math.floor(now / 1000)
  const ownCursorChat = position.c !== undefined && position.i !== undefined ? position.c : undefined
  const candidates = readable.filter(
    (chat) =>
      chat.id === ownCursorChat || chat.lastMessageAt === undefined || chat.lastMessageAt >= position.t,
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
    const ownChat = ownCursorChat !== undefined && chat.id === ownCursorChat
    let query: { readonly since: number } | { readonly afterId: number }
    if (position.c === undefined || position.i === undefined) {
      query = { since: position.t }
    } else {
      const order = compareChat(chat.id, position.c)
      if (order < 0) query = { since: position.t + 1 }
      else if (order === 0) query = { afterId: position.i }
      else query = { since: position.t }
    }
    let found: readonly TelegramMessage[]
    try {
      found = await runtime.provider.newer(
        call.account,
        { chat: chat.id, limit: request.limit + 1, ...query },
        call.signal,
      )
    } catch (error) {
      if (chat.id === ownerChatIdOf(owner) && error instanceof SourceError && error.code === "INPUT_INVALID") {
        throw savedChatFailure()
      }
      throw error
    }
    const eligible = effectiveMessages(found, {
      ...(ownChat ? { floor: position.t } : {}),
      holdBackBefore: currentSecond,
    })
    if (found.length > request.limit && eligible.length > 0) anyFull = true
    for (const item of eligible) {
      listed.push({
        message: item.message,
        event: messageEvent(CHATS_SOURCE, call.account, item.message, true, chat),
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

  const screened = screenMessageEvents(listed)
  const extraRefused: RefusedEvent[] = skippedPrivate > 0 ? [privateChatsRefusal(skippedPrivate)] : []
  const selected = fitPageItems(listed, screened.refusedById, request.limit, 65536, "events_list", extraRefused, request.limit)
  const lastItem = selected.consumed > 0 ? listed[selected.consumed - 1] : undefined
  const lastConsumed = lastItem === undefined ? undefined : { message: lastItem.message, at: lastItem.at }
  const leftOver = selected.consumed < listed.length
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
  const refused: RefusedEvent[] = [...selected.refused, ...extraRefused]
  const cursorState =
    extraCursorState === undefined
      ? positionState(nextPosition, owner)
      : { ...positionState(nextPosition, owner), ...extraCursorState }
  const cursor = encodeCursor(binding, cursorState, "events_list", owner)
  const extras = pageExtras(packageName, now, scope, refused)
  return assertPageFits(
    eventsListResult({ source: CHATS_SOURCE, account: call.account, owner }, selected.events, cursor, more, extras),
    65536,
    "events_list",
  )
}
