/** Input parsing, cursors and time windows the read handlers share. */
import { createHash } from "node:crypto"
import { decodeBoundCursor, encodeBoundCursor, type CursorBinding } from "@we-the-rebel-alliance/plugin-contract/cursor"
import { SINCE_PATTERN, SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import { refuseInput } from "./shared.ts"

/** An input object with keys this module has already checked. */
export type Input = Readonly<Record<string, unknown>>

/** Check that an input is a JSON object. */
export function inputObject(input: unknown, method: string): Input {
  if (typeof input !== "object" || input === null || Array.isArray(input)) refuseInput([`the input of ${method} must be an object`])
  return input as Input
}

/** Refuse every key the method does not declare. */
export function checkKeys(input: Input, allowed: readonly string[], method: string): void {
  const extra = Object.keys(input).filter((key) => !allowed.includes(key))
  if (extra.length > 0) refuseInput(extra.map((key) => `"${key}" is not an input of ${method}`))
}

/** Check a required text field and its length. */
export function requiredText(input: Input, key: string, min: number, max: number): string {
  const value = input[key]
  if (value === undefined) refuseInput([`"${key}" is required`])
  if (typeof value !== "string") refuseInput([`"${key}" must be text`])
  if (value.length < min || value.length > max) refuseInput([`"${key}" must be ${min} to ${max} characters`])
  return value
}

/** Check an optional text field's type, leaving its meaning to the handler. */
export function optionalText(input: Input, key: string): string | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== "string") refuseInput([`"${key}" must be text`])
  return value
}

/** Check an optional integer field's range, with a default when it is absent. */
export function optionalInteger(input: Input, key: string, min: number, max: number, fallback: number): number {
  const value = input[key]
  if (value === undefined) return fallback
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    refuseInput([`"${key}" must be an integer from ${min} to ${max}`])
  }
  return value
}

/** A trim that leaves a missing value missing. */
export function textOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

/** Cut a text to at most `max` characters. */
export function cutText(value: string, max: number): string {
  return value.length <= max ? value : value.slice(0, max)
}

/** A time bound parsed to inclusive Unix seconds. A bare date is the start of the day for since and the end for until. */
export function timeWindow(input: Input): { readonly since?: number; readonly until?: number } {
  const parse = (key: "since" | "until"): number | undefined => {
    const raw = optionalText(input, key)
    if (raw === undefined) return undefined
    if (!SINCE_PATTERN.test(raw)) refuseInput([`"${key}" must be an ISO date, or an ISO date-time with Z or an offset`])
    const bare = raw.length === 10
    const ms = Date.parse(bare ? `${raw}T00:00:00Z` : raw)
    if (!Number.isFinite(ms)) refuseInput([`"${key}" is not a real date`])
    if (bare) return Math.floor(ms / 1000) + (key === "until" ? 86399 : 0)
    return key === "since" ? Math.ceil(ms / 1000) : Math.floor(ms / 1000)
  }
  const since = parse("since")
  const until = parse("until")
  if (since !== undefined && until !== undefined && since > until) {
    refuseInput(['"since" is after "until"'])
  }
  return {
    ...(since === undefined ? {} : { since }),
    ...(until === undefined ? {} : { until }),
  }
}

/** Check a source name for the two list methods: absent or `chats`. */
export function checkChatsSource(value: string | undefined, method: string): void {
  if (value === undefined) return
  if (value !== "chats") {
    throw new SourceError({
      code: "SOURCE_UNKNOWN",
      what: `"${value}" is not a source of ${method}`,
      next: 'Omit source, or pass "chats".',
    })
  }
}

/** One refusal step for a cursor the read cannot accept. */
function cursorInvalid(what: string): SourceError {
  return new SourceError({
    code: "CURSOR_INVALID",
    what,
    next: "Read again without a cursor.",
  })
}

/** The binding a read cursor carries. */
export function cursorBinding(plugin: string, source: string, account: string): CursorBinding {
  return { plugin, source, account }
}

/** Decode a cursor for its binding, or refuse it with CURSOR_INVALID. Undefined leaves no state. */
export function cursorState(binding: CursorBinding, cursor: string | undefined): Record<string, unknown> | undefined {
  if (cursor === undefined) return undefined
  const decoded = decodeBoundCursor(binding, cursor)
  if (!decoded.ok) {
    throw cursorInvalid(decoded.reason === "foreign" ? "the cursor belongs to another plugin, method or account" : "the cursor is malformed")
  }
  return decoded.state
}

/** Encode a cursor with its state and input digest. */
export function cursorFor(binding: CursorBinding, state: Record<string, unknown>): string {
  return encodeBoundCursor(binding, state)
}

/** A short digest of the inputs other than the cursor that shape a paged read. */
export function inputDigest(parts: {
  readonly chat?: string
  readonly query?: string
  readonly from?: string
  readonly since?: number
  readonly until?: number
}): string {
  const payload = {
    chat: parts.chat ?? null,
    query: parts.query ?? null,
    from: parts.from ?? null,
    since: parts.since ?? null,
    until: parts.until ?? null,
  }
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16)
}

/** Check a cursor's digest against the call's inputs. */
export function checkDigest(state: Record<string, unknown>, digest: string): void {
  if (state.digest !== digest) throw cursorInvalid("the cursor was issued for other input")
}

/** Read the stored port next value from a cursor, refusing a malformed state. */
export function stateNext(state: Record<string, unknown>): string {
  const value = state.next
  if (typeof value !== "string" || value.length === 0) throw cursorInvalid("the cursor has no next page")
  return value
}

/** Read the stored last message id from a cursor, refusing a malformed state. */
export function stateLastId(state: Record<string, unknown>): number {
  const value = state.lastId
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw cursorInvalid("the cursor has no last message id")
  return value
}
