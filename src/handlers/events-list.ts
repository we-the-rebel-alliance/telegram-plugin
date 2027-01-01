/**
 * `events_list`: the messages posted in the confirmed chats after a cursor, oldest first.
 *
 * The scope names 1 to 16 chats, 1 to 16 folders, or both. With chats only, every id is checked against the guarded
 * port before any message is read, and the cursor keeps the window start and one bound per chat. With a folder, the
 * chats the folders show are resolved at each call and read through the shared position cursor in `folder-feed.ts`.
 * A message holding a secret is refused for good and the cursor moves past it.
 */
import { createHash } from "node:crypto"
import {
  EVENTS_LIST_INPUT_SCHEMA,
  PAGE_SCHEMA,
  SourceError,
  eventsListResult,
  startTime,
  type RefusedEvent,
  type Scope,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { packageName } from "../manifest.ts"
import type { TelegramChat, TelegramMessage } from "../provider/port.ts"
import { noChat } from "../provider/telegram.ts"
import {
  CHATS_SOURCE,
  assertPageFits,
  checkCursorOwner,
  checkSource,
  compareChat,
  cursorFailure,
  decodeCursor,
  decodeCursorChatId,
  encodeCursorChatId,
  effectiveMessages,
  encodeCursor,
  fitPageItems,
  isMessageId,
  isPlainObject,
  isSecond,
  messageEvent,
  ownerChatIdOf,
  pageExtras,
  parsePageInput,
  parsePosition,
  savedChatFailure,
  screenMessageEvents,
  type Position,
} from "./events.ts"
import { folderEventsList, walkChatsByPosition } from "./folder-feed.ts"
import type { HandlerRuntime } from "./index.ts"
import { SCOPE_KEYS, parseScopeKeys, refuseEmptyScopeKeys, type ParsedScope } from "./scope.ts"
import { isPublicOrChannel, namedForEvents, ownerOf, privateChatsRefusal } from "./shared.ts"

const MAX_DEFAULT_CHATS = 50
const MAX_DEFAULT_CHAT_PAGES = 5

function isDefaultChat(chat: TelegramChat): boolean {
  if (chat.restricted === true) return false
  if (chat.archived === true || chat.muted === true) return false
  return chat.kind === "group" || chat.kind === "supergroup" || chat.kind === "channel"
}

function excludedDigestFor(list: readonly string[] | undefined, accounts: number, account: string): string | undefined {
  if (list === undefined || list.length === 0) return undefined
  const prefix = `${account}/`
  const matched = new Set<string>()
  for (const entry of list) {
    if (entry.startsWith(prefix)) matched.add(entry.slice(prefix.length))
    else if (accounts === 1) matched.add(entry)
  }
  if (matched.size === 0) return undefined
  const canonical = [...matched].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)).join(",")
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16)
}

async function runEventsList(
  runtime: HandlerRuntime,
  call: MethodCall,
  request: ReturnType<typeof parsePageInput>,
  parsedScope: ParsedScope,
) {
  if (parsedScope.chats.length === 0 && parsedScope.folders.length === 0) {
    const now = (runtime.now ?? Date.now)()
    const scope = request.scope
    const binding = {
      plugin: runtime.manifest.plugin.name,
      source: CHATS_SOURCE,
      account: call.account,
      ...(scope === undefined ? {} : { scope }),
    }
    const excludeDigest = excludedDigestFor(runtime.eventsExcludeChats, runtime.accounts.length, call.account)
    const cursor = decodeCursor(binding, request.cursor, "events_list")
    const owner = ownerOf(await runtime.provider.user(call.account, call.signal))
    const state = cursor === undefined ? undefined : checkCursorOwner(cursor, owner, "events_list")
    let position: Position
    if (state === undefined) {
      position = { t: Math.floor(startTime(request, now) / 1000) }
    } else {
      const hasX = Object.hasOwn(state, "x")
      if (excludeDigest === undefined ? hasX : !hasX || state["x"] !== excludeDigest) {
        throw cursorFailure("events_list")
      }
      const positionOnly = hasX
        ? Object.fromEntries(Object.entries(state).filter(([key]) => key !== "x"))
        : state
      position = parsePosition(positionOnly, "events_list", owner)
    }
    const eligible = new Map<string, TelegramChat>()
    let offset: string | undefined
    for (let pages = 0; pages < MAX_DEFAULT_CHAT_PAGES; pages += 1) {
      const answer = await runtime.provider.chats(
        call.account,
        { limit: 100, ...(offset === undefined ? {} : { offset }) },
        call.signal,
      )
      for (const chat of answer.chats) {
        if (!isDefaultChat(chat)) continue
        if (chat.lastMessageAt === undefined) continue
        if (namedForEvents(runtime.eventsExcludeChats, runtime.accounts.length, call.account, chat.id)) continue
        if (!eligible.has(chat.id)) eligible.set(chat.id, chat)
      }
      if (answer.next === undefined) break
      offset = answer.next
    }
    const readable = [...eligible.values()]
      .sort(
        (left, right) =>
          (right.lastMessageAt ?? -1) - (left.lastMessageAt ?? -1) ||
          compareChat(left.id, right.id),
      )
      .slice(0, MAX_DEFAULT_CHATS)
    return walkChatsByPosition({
      runtime,
      call,
      request,
      binding,
      owner,
      position,
      now,
      readable,
      skippedPrivate: 0,
      scope,
      ...(excludeDigest === undefined ? {} : { extraCursorState: { x: excludeDigest } }),
    })
  }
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
  const cursor = decodeCursor(binding, request.cursor, "events_list")
  const owner = ownerOf(await runtime.provider.user(call.account, call.signal))
  const state = cursor === undefined ? undefined : checkCursorOwner(cursor, owner, "events_list")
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
    for (const [rawChatId, value] of entries) {
      const chatId = decodeCursorChatId(rawChatId, owner)
      if (chatId === undefined || !chats.includes(chatId) || !isMessageId(value)) throw cursorFailure("events_list")
      bounds.set(chatId, value)
    }
    startSeconds = state["t"] as number
  }

  const chatsById = new Map<string, TelegramChat>()
  const readableChats: string[] = []
  let skippedPrivate = 0
  for (const chatId of chats) {
    const found = await runtime.provider.chat(call.account, { id: chatId }, call.signal)
    if (found === undefined) throw chatId === ownerChatIdOf(owner) ? savedChatFailure() : noChat(chatId)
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
    let found: readonly TelegramMessage[]
    try {
      found = await runtime.provider.newer(
        call.account,
        {
          chat: chatId,
          limit: request.limit + 1,
          ...(bound === undefined ? { since: startSeconds } : { afterId: bound }),
        },
        call.signal,
      )
    } catch (error) {
      if (chatId === ownerChatIdOf(owner) && error instanceof SourceError && error.code === "INPUT_INVALID") {
        throw savedChatFailure()
      }
      throw error
    }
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
  const screened = screenMessageEvents(listed)
  const extraRefused: RefusedEvent[] = skippedPrivate > 0 ? [privateChatsRefusal(skippedPrivate)] : []
  const selected = fitPageItems(listed, screened.refusedById, request.limit, 65536, "events_list", extraRefused)
  const nextBounds = new Map(bounds)
  for (const item of listed.slice(0, selected.consumed)) {
    const previous = nextBounds.get(item.chatId)
    if (previous === undefined || item.message.id > previous) nextBounds.set(item.chatId, item.message.id)
  }
  const refused: RefusedEvent[] = [...selected.refused, ...extraRefused]
  const encodedBounds = Object.fromEntries(
    [...nextBounds].map(([chatId, value]) => [encodeCursorChatId(chatId, owner), value]),
  )
  const encoded = encodeCursor(binding, { t: startSeconds, c: encodedBounds }, "events_list", owner)
  const more = selected.consumed < listed.length || anyFull
  const extras = pageExtras(packageName, now, scope, refused)
  return assertPageFits(
    eventsListResult({ source: CHATS_SOURCE, account: call.account, owner }, selected.events, encoded, more, extras),
    65536,
    "events_list",
  )
}

/** `events_list`: the messages of the named chats or folders, or default active chats when no scope is given, oldest first. */
export function eventsListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List Telegram messages in confirmed chats or folders after a cursor, oldest first. Without a scope, reads up to the 50 most recently active unarchived, unmuted groups, supergroups (including private groups), and channels, excluding direct messages and eventsExcludeChats. Optional: scope.chats, scope.folders, source (chats), cursor, since, limit, account. Not Slack, Messaging or GWS.",
    input: EVENTS_LIST_INPUT_SCHEMA,
    output: PAGE_SCHEMA,
    async run(input, call) {
      const request = parsePageInput(input, { scopeKeys: SCOPE_KEYS }, "events_list")
      checkSource(request.source, "events_list", CHATS_SOURCE)
      const rawInput = isPlainObject(input) ? input : {}
      const rawScope = isPlainObject(rawInput["scope"]) ? rawInput["scope"] : undefined
      const parsedScope = parseScopeKeys(rawScope, "events_list")
      refuseEmptyScopeKeys(parsedScope)
      if (
        parsedScope.chats.length === 0 &&
        parsedScope.folders.length === 0 &&
        Object.hasOwn(rawInput, "scope") &&
        rawInput["scope"] !== undefined
      ) {
        throw new SourceError({
          code: "INPUT_INVALID",
          what: '"scope" must name at least one chat or folder id',
          next: "Omit scope to read default active chats, or pass scope.chats or scope.folders.",
        })
      }
      return runtime.provider.withSession(call.account, call.signal, (provider) =>
        runEventsList({ ...runtime, provider }, call, request, parsedScope),
      )
    },
  }
}
