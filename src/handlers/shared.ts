/** The shapes, refusals and owner mapping the handlers share. */
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema, Owner } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { cutText } from "../cut.ts"
import type { TelegramUser } from "../provider/port.ts"

/** A method that takes no input. */
export const EMPTY: JsonSchema = { type: "object", properties: {}, additionalProperties: false }

/** The largest message id Telegram accepts in a chat. */
export const MAX_MESSAGE_ID = 2147483647
/** A canonical signed decimal chat id: one a port or a stored plan may name. */
export const CHAT_ID = /^(?:-?[1-9]\d{0,19})$/
/** A Telegram user id as a decimal string. */
export const USER_ID = /^\d{1,20}$/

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
