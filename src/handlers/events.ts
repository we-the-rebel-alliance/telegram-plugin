/**
 * Shared pieces for the feed reads: one contract event for one Telegram message, page extras, cursors, the source
 * names the four feed methods answer and the total-order positions `mentions_list` and the folder feed share.
 */
import { createHash } from "node:crypto"
import { decodeBoundCursor, encodeBoundCursor, type CursorBinding } from "@we-the-rebel-alliance/plugin-contract/cursor"
import {
  EVENT_LIMITS,
  SourceError,
  makeEvent,
  parseEventsListInput,
  screenEvents,
  type EventsListRequest,
  type PageExtras,
  type ParseOptions,
  type RefusedEvent,
  type Scope,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import { cutText } from "../cut.ts"
import type { TelegramChat, TelegramMessage } from "../provider/port.ts"
import { messageLink } from "./links.ts"
import { threadKey } from "./messages.ts"
export { screenedText, secretKindsOf } from "./screen.ts"

/** The source names of the feed reads. */
export const CHATS_SOURCE = "chats"
export const DIRECT_SOURCE = "direct"
export const MENTIONS_SOURCE = "mentions"
export const SAVED_SOURCE = "saved"
/** The cursor source of `thread_read`. */
export const THREAD_SOURCE = "chats.thread"

/** At most `max` characters, ending in an ellipsis when cut, never splitting a surrogate pair. */
function cut(value: string, max: number): string {
  if (value.length <= max) return value
  let end = Math.max(0, max - 1)
  const code = value.charCodeAt(end - 1)
  if (end > 0 && code >= 0xd800 && code <= 0xdbff) end -= 1
  return `${value.slice(0, end)}…`
}

/** The extra link schemes the three Telegram event sources declare in the manifest (`urlSchemes`). */
const EVENT_URL_SCHEMES = ["tg"] as const

/**
 * One contract event for one Telegram message. Files appear only as `file:<kind>` labels, never by name, size, path
 * or URL. The url is the message's Telegram link (`https` or `tg://user?id=...`) when one can be built, and
 * null otherwise. When `self` is allowed and the message is the person's own, its actor carries `self: true`. The
 * direct and mentions sources add the labels Decisions keys on after the existing labels.
 */
export function messageEvent(
  source: string,
  account: string,
  message: TelegramMessage,
  self = true,
  chat?: TelegramChat,
): SourceEvent {
  const reply = message.threadId !== undefined && message.threadId !== message.id
  const parent = message.replies !== undefined && message.replies > 0
  const threadRef = message.threadId ?? (parent ? message.id : undefined)
  const first = message.text.split("\n").find((line) => line.trim() !== "")?.trim() ?? ""
  const name = message.from?.name.trim() ?? ""
  const labels = [`chat:${message.chatId}`]
  if (reply) labels.push("thread-reply")
  else if (parent) labels.push("thread-parent")
  if (message.mentioned) labels.push("mention")
  for (const kind of new Set(message.files.map((file) => file.kind))) labels.push(`file:${kind}`)
  if (source === SAVED_SOURCE) {
    if (!labels.includes("saved")) labels.push("saved")
    if (self && message.out && !labels.includes("self")) labels.push("self")
  }
  if (source === DIRECT_SOURCE || source === MENTIONS_SOURCE) {
    const add = (label: string): void => {
      if (!labels.includes(label)) labels.push(label)
    }
    if (source === DIRECT_SOURCE) {
      if (self && message.out) add(reply ? "self-reply" : "self")
      else add("direct")
      add("dm")
      add(`channel:${message.chatId}`)
    } else {
      add("mention")
      if (/^-?\d+$/.test(message.chatId)) {
        const value = BigInt(message.chatId)
        if (value > 0n) {
          add("direct")
          add("dm")
        } else if (value < 0n) {
          add("group")
        }
      }
      add(`channel:${message.chatId}`)
    }
  }
  return makeEvent(
    {
      source,
      account,
      external_id: `${message.chatId}:${message.id}`,
      kind: "message",
      ids: {
        chatId: message.chatId,
        messageId: message.id,
        peerId: message.chatId,
        ...(message.from === undefined ? {} : { senderId: message.from.id }),
        ...(threadRef === undefined ? {} : { threadId: threadRef }),
      },
      occurred_at: message.date * 1000,
      thread: threadRef === undefined ? null : threadKey(message.chatId, threadRef),
      actors:
        message.from === undefined
          ? []
          : [
              {
                role: "from",
                id: `telegram:${message.from.id}`,
                ...(name === "" ? {} : { name: cut(name, EVENT_LIMITS.actorName) }),
                ...(self && message.out ? { self: true } : {}),
              },
            ],
      title: first === "" ? `Message in ${message.chatId}` : cut(first, 120),
      text: cut(message.text, EVENT_LIMITS.text),
      url: messageLink(message, chat),
      labels,
    },
    { urlSchemes: EVENT_URL_SCHEMES },
  )
}

/** Check the optional source input of a feed method against the method's own source name. */
export function checkSource(value: string | undefined, method: string, source: string): void {
  if (value === undefined || value === source) return
  throw new SourceError({
    code: "SOURCE_UNKNOWN",
    what: `"${cutText(value, 60)}" is not a source of ${method}`,
    next: `Omit source, or pass "${source}".`,
  })
}

/** Parse one feed page's input with the contract's parser, refusing malformed input in the contract's form. */
export function parsePageInput(input: unknown, options: ParseOptions, method: string): EventsListRequest {
  const parsed = parseEventsListInput(input, options)
  if (!parsed.ok) {
    throw new SourceError({
      code: "INPUT_INVALID",
      what: `${method}'s input is invalid: ${parsed.problems.join("; ")}`,
      next: "Pass only the input the method's schema describes.",
    })
  }
  return parsed.value
}

const OWNER_DIGEST = /^[0-9a-f]{16}$/
const CURSOR_NEXT = "Read again without a cursor, with since, to start again."

/** A decoded feed cursor: the method's state without the owner digest, and the bound owner digest. */
export interface FeedCursor {
  readonly state: Record<string, unknown>
  readonly ownerDigest: string
}

/** A short SHA-256 digest of the provider-reported Telegram owner, never the raw user id. */
export function ownerDigestOf(owner: { readonly id: string }): string {
  return createHash("sha256").update(owner.id).digest("hex").slice(0, 16)
}

/** The refusal for a cursor that does not decode or has the wrong shape for a feed method. */
export function cursorFailure(method: string): SourceError {
  return new SourceError({
    code: "CURSOR_INVALID",
    what: `the cursor was not issued by ${method} for this Telegram account, owner, source and scope`,
    next: CURSOR_NEXT,
  })
}

/** Decode a cursor bound to a feed method, or refuse it with CURSOR_INVALID. Undefined leaves no state. */
export function decodeCursor(
  binding: CursorBinding,
  cursor: string | undefined,
  method: string,
): FeedCursor | undefined {
  if (cursor === undefined) return undefined
  const decoded = decodeBoundCursor(binding, cursor)
  if (!decoded.ok) throw cursorFailure(method)
  const ownerDigest = decoded.state["o"]
  if (typeof ownerDigest !== "string" || !OWNER_DIGEST.test(ownerDigest)) {
    throw new SourceError({
      code: "CURSOR_INVALID",
      what: `the cursor for ${method} has no verified Telegram owner binding and cannot be resumed`,
      next: CURSOR_NEXT,
    })
  }
  const { o: _owner, ...state } = decoded.state
  return { state, ownerDigest }
}

/** Check a decoded cursor against the provider-reported current owner and return its state. */
export function checkCursorOwner(cursor: FeedCursor, owner: { readonly id: string }, method: string): Record<string, unknown> {
  if (cursor.ownerDigest !== ownerDigestOf(owner)) {
    throw new SourceError({
      code: "CURSOR_INVALID",
      what: `the cursor for ${method} belongs to a different Telegram owner of this account`,
      next: CURSOR_NEXT,
    })
  }
  return cursor.state
}

/** Encode a feed cursor with its current owner digest; a state too long for one cursor is refused with TOO_LARGE. */
export function encodeCursor(
  binding: CursorBinding,
  state: Readonly<Record<string, unknown>>,
  method: string,
  owner: { readonly id: string },
): string {
  try {
    return encodeBoundCursor(binding, { ...state, o: ownerDigestOf(owner) })
  } catch {
    throw new SourceError({
      code: "TOO_LARGE",
      what: `the cursor for ${method} is too large to state in one cursor`,
      next: `Call ${method} again with a later since, without a cursor.`,
    })
  }
}

/** True for a JSON object that is not an array. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

/** True for a whole number of Unix seconds. */
export function isSecond(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value)
}

/** True for a positive whole message id. */
export function isMessageId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
}

const POSITION_CHAT_ID = /^-?\d+$/
const OWNER_CHAT_TOKEN = "self"

/** The raw Telegram user id that is also the Saved Messages chat id of a cursor owner. */
export function ownerChatIdOf(owner: { readonly id: string }): string {
  return owner.id.startsWith("telegram:") ? owner.id.slice("telegram:".length) : owner.id
}

/** The safe refusal for a Saved Messages chat that cannot be read, with no raw owner chat id. */
export function savedChatFailure(): SourceError {
  return new SourceError({
    code: "INPUT_INVALID",
    what: "the account's Saved Messages chat could not be read",
    next: "Check Saved Messages in Telegram, then try again.",
  })
}

/** Encode one cursor chat id, replacing the signed-in user's own Saved Messages chat id with a safe non-numeric token. */
export function encodeCursorChatId(chatId: string, owner: { readonly id: string }): string {
  return chatId === ownerChatIdOf(owner) ? OWNER_CHAT_TOKEN : chatId
}

/** Decode one cursor chat id for the current owner, keeping the safe token unambiguous from numeric ids. */
export function decodeCursorChatId(value: string, owner?: { readonly id: string }): string | undefined {
  if (value === OWNER_CHAT_TOKEN) return owner === undefined ? undefined : ownerChatIdOf(owner)
  return POSITION_CHAT_ID.test(value) ? value : undefined
}

/** A position in the total order of messages: date, numeric chat id, then message id. */
export interface Position {
  readonly t: number
  readonly c?: string
  readonly i?: number
}

/** Compare two signed decimal chat ids as numbers. */
export function compareChat(left: string, right: string): number {
  const a = BigInt(left)
  const b = BigInt(right)
  return a < b ? -1 : a > b ? 1 : 0
}

/** One message with the effective date its chat's run gives it. */
interface EffectiveMessage {
  readonly message: TelegramMessage
  readonly at: number
}

/**
 * Give messages in port order (ascending message id) their effective dates: the running maximum of the dates so far,
 * starting from `floor` when given and from the first message's own date otherwise. When `holdBackBefore` is given,
 * stop before the first message whose effective date is at or after it, leaving that message and every later one out.
 */
export function effectiveMessages(
  messages: readonly TelegramMessage[],
  options: { readonly floor?: number; readonly holdBackBefore?: number } = {},
): EffectiveMessage[] {
  const kept: EffectiveMessage[] = []
  let floor = options.floor
  for (const message of messages) {
    const at = floor === undefined ? message.date : Math.max(message.date, floor)
    floor = at
    if (options.holdBackBefore !== undefined && at >= options.holdBackBefore) break
    kept.push({ message, at })
  }
  return kept
}

/** Compare two messages in the total order: date, numeric chat id, then message id. */
export function compareMessages(
  left: { readonly date: number; readonly chatId: string; readonly id: number },
  right: { readonly date: number; readonly chatId: string; readonly id: number },
): number {
  if (left.date !== right.date) return left.date - right.date
  const chat = compareChat(left.chatId, right.chatId)
  if (chat !== 0) return chat
  return left.id - right.id
}

/** Parse a position state strictly, refusing any other shape with CURSOR_INVALID for the method. */
export function parsePosition(state: Record<string, unknown>, method: string, owner?: { readonly id: string }): Position {
  const keys = Object.keys(state)
  const t = state["t"]
  if (!keys.every((key) => key === "t" || key === "c" || key === "i") || !isSecond(t)) {
    throw cursorFailure(method)
  }
  const hasC = Object.hasOwn(state, "c")
  const hasI = Object.hasOwn(state, "i")
  if (hasC !== hasI) throw cursorFailure(method)
  if (hasC) {
    const rawC = state["c"]
    const c = typeof rawC === "string" ? decodeCursorChatId(rawC, owner) : undefined
    const i = state["i"]
    if (c === undefined || !isMessageId(i)) throw cursorFailure(method)
    return { t, c, i }
  }
  return { t }
}

/** True when a message sorts after the position in the total order. */
export function isAfterPosition(
  message: { readonly date: number; readonly chatId: string; readonly id: number },
  position: Position,
): boolean {
  if (message.date < position.t) return false
  if (message.date > position.t) return true
  if (position.c === undefined || position.i === undefined) return true
  const chat = compareChat(message.chatId, position.c)
  if (chat !== 0) return chat > 0
  return message.id > position.i
}

/** The total-order position of one message. */
export function positionOf(message: { readonly date: number; readonly chatId: string; readonly id: number }): Position {
  return { t: message.date, c: message.chatId, i: message.id }
}

/** A cursor state for a position, with the owner's own chat id kept as the safe token. */
export function positionState(position: Position, owner: { readonly id: string }): Record<string, unknown> {
  return position.c !== undefined && position.i !== undefined
    ? { t: position.t, c: encodeCursorChatId(position.c, owner), i: position.i }
    : { t: position.t }
}

/** Parse a saved_list cursor position: a time and optional message id, never the redundant Saved Messages chat id. */
export function parseSavedPosition(state: Record<string, unknown>, method: string): Position {
  const keys = Object.keys(state)
  const t = state["t"]
  const i = state["i"]
  if (!keys.every((key) => key === "t" || key === "i") || !isSecond(t)) {
    throw cursorFailure(method)
  }
  if (i === undefined) return { t }
  if (!isMessageId(i)) throw cursorFailure(method)
  return { t, i }
}

/** A saved_list cursor state for a position without the redundant chat id. */
export function savedPositionState(position: Position): Record<string, unknown> {
  return position.i !== undefined ? { t: position.t, i: position.i } : { t: position.t }
}

/** The extras every feed page carries. */
export function pageExtras(
  plugin: string,
  now: number,
  scope: Scope | undefined,
  refused: readonly RefusedEvent[],
): PageExtras {
  return {
    plugin,
    asOf: new Date(now).toISOString(),
    ...(scope === undefined ? {} : { scope }),
    ...(refused.length === 0 ? {} : { refused }),
  }
}

/** Headroom reserved for the `eventsListResult` page envelope (`source`, `account`, `owner`, `cursor`, `scope`, `plugin`, `asOf`, `more`, `trust`). */
export const PAGE_ENVELOPE_RESERVE = 3072

/**
 * Screen listed message events on both the formatted event and the full raw message text (raw and NUL-stripped)
 * before `EVENT_LIMITS.text` slicing or `makeEvent` control-character stripping can hide a secret.
 */
export function screenMessageEvents<T extends { readonly message: TelegramMessage; readonly event: SourceEvent }>(
  listed: readonly T[],
): { readonly events: SourceEvent[]; readonly refused: RefusedEvent[]; readonly refusedById: Map<string, RefusedEvent> } {
  const screenedClean = screenEvents(listed.map((item) => item.event))
  const rawTargets = listed.filter((item) => item.message.text.length > EVENT_LIMITS.text || item.message.text.includes("\u0000"))
  const strippedTargets = listed.filter((item) => item.message.text.includes("\u0000"))
  const screenedRaw =
    rawTargets.length > 0 ? screenEvents(rawTargets.map((item) => ({ ...item.event, text: item.message.text }))) : undefined
  const screenedStripped =
    strippedTargets.length > 0
      ? screenEvents(strippedTargets.map((item) => ({ ...item.event, text: item.message.text.replaceAll("\u0000", "") })))
      : undefined
  const refusedById = new Map<string, RefusedEvent>([
    ...(screenedRaw?.refused.map((entry) => [entry.external_id, entry] as const) ?? []),
    ...(screenedStripped?.refused.map((entry) => [entry.external_id, entry] as const) ?? []),
    ...screenedClean.refused.map((entry) => [entry.external_id, entry] as const),
  ])
  const events: SourceEvent[] = []
  const refused: RefusedEvent[] = []
  for (const item of listed) {
    const drop = refusedById.get(item.event.external_id)
    if (drop === undefined) events.push(item.event)
    else refused.push(drop)
  }
  return { events, refused, refusedById }
}

/**
 * Select a page prefix keeping `events.length <= limit` and the combined UTF-8 JSON size of `events`, `refused`, and
 * `extraRefused` strictly within `maxBytes - envelopeReserve`. Never silently overflows when the first item does not fit.
 */
export function fitPageItems<T extends { readonly event: SourceEvent }>(
  listed: readonly T[],
  refusedById: ReadonlyMap<string, RefusedEvent>,
  limit: number,
  maxBytes: number,
  method: string,
  extraRefused: readonly RefusedEvent[] = [],
  maxConsumed = Number.POSITIVE_INFINITY,
  envelopeReserve = PAGE_ENVELOPE_RESERVE,
): { readonly events: SourceEvent[]; readonly refused: RefusedEvent[]; readonly consumed: number } {
  const budget = Math.max(0, maxBytes - envelopeReserve)
  const events: SourceEvent[] = []
  const refused: RefusedEvent[] = []
  let usedBytes = Buffer.byteLength(JSON.stringify({ events: [], refused: extraRefused }), "utf8")
  let hasRefused = extraRefused.length > 0
  let consumed = 0
  for (const item of listed) {
    if (consumed >= maxConsumed || events.length >= limit) break
    const drop = refusedById.get(item.event.external_id)
    if (drop === undefined) {
      const added = Buffer.byteLength(JSON.stringify(item.event), "utf8") + (events.length > 0 ? 1 : 0)
      if (usedBytes + added > budget) break
      events.push(item.event)
      usedBytes += added
    } else {
      if (refused.length + extraRefused.length >= EVENT_LIMITS.refused) break
      const added = Buffer.byteLength(JSON.stringify(drop), "utf8") + (hasRefused ? 1 : 0)
      if (usedBytes + added > budget) break
      refused.push(drop)
      usedBytes += added
      hasRefused = true
    }
    consumed += 1
  }
  if (consumed === 0 && listed.length > 0) {
    throw new SourceError({
      code: "TOO_LARGE",
      what: `the first item from ${method} does not fit within the ${maxBytes}-byte page limit`,
      next: "Read the message individually with chat_read.",
    })
  }
  return { events, refused, consumed }
}

/** Verify the complete serialized feed page stays within `maxBytes`, refusing with `TOO_LARGE` otherwise. */
export function assertPageFits<T>(page: T, maxBytes: number, method: string): T {
  const size = Buffer.byteLength(JSON.stringify(page), "utf8")
  if (size > maxBytes) {
    throw new SourceError({
      code: "TOO_LARGE",
      what: `the serialized ${method} page is ${size} bytes, over the ${maxBytes}-byte page limit`,
      next: "Reduce the scope or read the message individually with chat_read.",
    })
  }
  return page
}
