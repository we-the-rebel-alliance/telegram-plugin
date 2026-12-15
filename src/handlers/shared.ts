/** The shapes, refusals and owner mapping the handlers share. */
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema, Owner } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { cutText } from "../cut.ts"
import { failure } from "../errors.ts"
import type { TelegramUser } from "../provider/port.ts"

/** A method that takes no input. */
export const EMPTY: JsonSchema = { type: "object", properties: {}, additionalProperties: false }

/** The most characters one text message or draft carries, counted as UTF-16 code units. */
export const TEXT_LIMIT = 4096
/** The generous sanity bound for old message text this plugin stores in a plan, counted as UTF-16 code units. */
export const STORED_TEXT_LIMIT = 32768
/** The largest message id Telegram accepts in a chat. */
export const MAX_MESSAGE_ID = 2147483647
/** A canonical signed decimal chat id: one a port or a stored plan may name. */
export const CHAT_ID = /^(?:-?[1-9]\d{0,19})$/
/** A Telegram user id as a decimal string. */
export const USER_ID = /^\d{1,20}$/
/** The largest Unix time in seconds a JavaScript date can hold. */
const MAX_DATE_SECONDS = 8_640_000_000_000

/** A port time in Unix seconds as ISO text with whole seconds, or undefined when a date cannot hold it. */
export function isoTextOf(value: unknown): string | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_DATE_SECONDS) return undefined
  return new Date(Math.floor(value) * 1000).toISOString()
}

/** A port time in Unix seconds as ISO text with whole seconds, refusing one this plugin cannot read. */
export function isoTimeOf(value: unknown): string {
  const text = isoTextOf(value)
  if (text === undefined) {
    throw failure(
      "SCHEMA_VIOLATION",
      "Telegram answered a time this plugin cannot read",
      "Try again later, and tell the person if it repeats.",
    )
  }
  return text
}

/** A stored `send_at` as canonical ISO with whole seconds, or undefined for any other value. */
export function canonicalSendAt(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  if (date.toISOString() !== value || date.getUTCMilliseconds() !== 0) return undefined
  return value
}

/** One party a message reaches, for the preview's `reaches`. */
export const PARTY: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1, maxLength: 320 },
    label: { type: "string", maxLength: 200 },
  },
  required: ["id"],
  additionalProperties: false,
}

/** True when a value is a plain JSON object. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** True when a record holds exactly the named keys and no others. */
export function hasExactKeys(record: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean {
  return Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key))
}

/** Whitespace and invisible format characters removed before checking text. */
export const INVISIBLE = /[\s\u200B-\u200D\u2060\uFEFF]/g

/** The words of one text input, trimmed, or a refusal when they are missing, empty or too long. */
export function wordsOf(
  value: unknown,
  noun: "message" | "draft" | "note" = "message",
  emptyNext = `Pass the ${noun}'s text.`,
): string {
  if (value === undefined) refuseInput(['"text" is required'])
  if (typeof value !== "string") refuseInput(['"text" must be text'])
  if (value.length < 1 || value.length > TEXT_LIMIT) {
    throw failure(
      "INPUT_INVALID",
      `the ${noun}'s text is ${value.length} characters, and Telegram keeps ${TEXT_LIMIT}`,
      `Shorten the ${noun}, then plan it again.`,
    )
  }
  if (value.replace(INVISIBLE, "") === "") {
    throw failure("INPUT_INVALID", `the ${noun}'s text is empty`, emptyNext)
  }
  return value.trim()
}

/** The message id an input names, an integer from 1 to 2147483647. */
export function messageIdOf(value: unknown): number {
  if (value === undefined) refuseInput(['"message" is required'])
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_MESSAGE_ID) {
    refuseInput([`"message" must be an integer from 1 to ${MAX_MESSAGE_ID}`])
  }
  return value
}

/** The scheduled id an input names, an integer from 1 to 2147483647. */
export function scheduledIdOf(value: unknown): number {
  if (value === undefined) refuseInput(['"scheduled" is required'])
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_MESSAGE_ID) {
    refuseInput([`"scheduled" must be an integer from 1 to ${MAX_MESSAGE_ID}`])
  }
  return value
}

/** Refuse an input the contract's parser rejected, in the contract's one form. */
export function refuseInput(problems: readonly string[]): never {
  throw new SourceError({ code: "INPUT_INVALID", what: problems.join("; "), next: "Pass only the input the method's schema describes." })
}

/** Refuse any input for a method that takes none. */
export function checkEmptyInput(input: unknown): void {
  if (typeof input !== "object" || input === null || Array.isArray(input)) refuseInput(["the input must be an object"])
  const keys = Object.keys(input)
  if (keys.length > 0) refuseInput(keys.map((key) => `"${cutText(key, 60)}" is not an input of this method`))
}

/** Refuse a source this plugin does not have. */
export function refuseSource(plugin: string, source: string): never {
  throw new SourceError({
    code: "SOURCE_UNKNOWN",
    what: `${cutText(source, 60)} is not a source of ${plugin}`,
    next: 'Pass "chats", "direct" or "mentions", or omit source to read the owner only.',
  })
}

/** The contract's owner for a Telegram user: the Telegram user id, labelled by trimmed name, @username or id. */
export function ownerOf(user: TelegramUser): Owner {
  const name = user.name.trim()
  const username = user.username?.trim() ?? ""
  const label = name !== "" ? name : username !== "" ? `@${username}` : user.id
  return { id: `telegram:${user.id}`, label }
}
