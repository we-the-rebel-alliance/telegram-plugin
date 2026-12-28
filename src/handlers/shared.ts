/** The shapes, refusals and owner mapping the handlers share. */
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema, Owner } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { cutText, oneLine } from "../cut.ts"
import { failure, isUncertainOutcome, uncertainOutcome } from "../errors.ts"
import type { TelegramChat, TelegramUser } from "../provider/port.ts"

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

/**
 * The refusal a commit raises when its port write fails. A definite refusal passes through; a transport, stopped or
 * unknown failure becomes the fixed redacted uncertain-outcome refusal because the write may already have left.
 */
export function writeRefusal(error: unknown): SourceError {
  if (error instanceof SourceError) {
    if (isUncertainOutcome(error)) return error
    if (error.code === "UNAVAILABLE" && (error.what === "Telegram could not be reached" || error.what === "the call was stopped")) {
      return uncertainOutcome()
    }
    return error
  }
  return uncertainOutcome()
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

/** Warning added to message previews when text contains an HTTP(S) link. */
export const LINK_PREVIEW_LINE = "Telegram may add a preview card for the link in this message."

const HTTP_LINK = /\bhttps?:\/\/\S+/i

/** True when message text contains an HTTP(S) link. */
export function hasLink(text: string): boolean {
  return HTTP_LINK.test(text)
}

const CHANGE_LINE_LIMIT = 500
const MAX_MESSAGE_LINES = 4

/**
 * Up to four `changes` entries (each at most 500 chars) for a message: the first carries the recipient label and
 * total character count, later entries carry more text, and if text remains the last entry ends with
 * `… and N more characters`.
 */
export function messageChangeLines(prefix: string, text: string): string[] {
  const countLabel = ` (${text.length} ${text.length === 1 ? "char" : "chars"})`
  const maxPrefix = CHANGE_LINE_LIMIT - countLabel.length - 2
  const safeHead = `${cutText(oneLine(prefix, maxPrefix), maxPrefix)}${countLabel}: `
  const flat = oneLine(text, text.length)
  const lines: string[] = []
  let offset = 0
  for (let index = 0; index < MAX_MESSAGE_LINES; index += 1) {
    const linePrefix = index === 0 ? safeHead : ""
    const budget = CHANGE_LINE_LIMIT - linePrefix.length
    const remaining = flat.slice(offset)
    if (remaining.length === 0) {
      if (index === 0) lines.push(linePrefix.trimEnd())
      break
    }
    if (remaining.length <= budget) {
      lines.push(`${linePrefix}${remaining}`)
      offset = flat.length
      break
    }
    if (index === MAX_MESSAGE_LINES - 1) {
      let chunk = cutText(remaining, Math.max(0, budget - 28))
      const suffixOf = (shown: string): string => {
        const left = remaining.length - shown.length
        return `… and ${left} more ${left === 1 ? "character" : "characters"}`
      }
      let suffix = suffixOf(chunk)
      while (linePrefix.length + chunk.length + suffix.length > CHANGE_LINE_LIMIT && chunk.length > 0) {
        chunk = cutText(chunk, chunk.length - 1)
        suffix = suffixOf(chunk)
      }
      lines.push(`${linePrefix}${chunk}${suffix}`)
      offset += chunk.length
      break
    }
    const chunk = cutText(remaining, budget)
    if (chunk.length === 0) break
    lines.push(`${linePrefix}${chunk}`)
    offset += chunk.length
  }
  return lines
}

/** True when a chat is a broadcast channel or a group/supergroup with a public username. */
export function isPublicOrChannel(chat: TelegramChat): boolean {
  if (chat.restricted === true) return false
  if (chat.kind === "channel") return true
  if (chat.kind === "group" || chat.kind === "supergroup") {
    return typeof chat.username === "string" && chat.username.trim() !== ""
  }
  return false
}

/** True when an option list names an id for this account: `<alias>/<id>`, or the id alone for the configured single account. */
export function namedForEvents(
  list: readonly string[] | undefined,
  accounts: number,
  account: string,
  id: string,
  bareAccount?: string,
): boolean {
  if (list === undefined) return false
  if (list.includes(`${account}/${id}`)) return true
  const bareAllowed = bareAccount !== undefined ? account === bareAccount : accounts === 1
  return bareAllowed && list.includes(id)
}

/** One contract `refused` entry summarizing private chats or groups omitted by `events_list`. */
export function privateChatsRefusal(count: number): { readonly external_id: string; readonly reason: "owner"; readonly detail: string } {
  return {
    external_id: "private-chats",
    reason: "owner",
    detail: `${count} private ${count === 1 ? "chat or group" : "chats or groups"} left out; use direct_list or name them in eventsChats or eventsFolders.`,
  }
}

/** Validate `options.eventsChats`, `options.eventsFolders`, and `options.eventsExcludeChats` from plugin options. */
export function eventsOptionsOf(options: Readonly<Record<string, unknown>>): {
  readonly eventsChats: readonly string[]
  readonly eventsFolders: readonly string[]
  readonly eventsExcludeChats: readonly string[]
} {
  const readList = (key: "eventsChats" | "eventsFolders" | "eventsExcludeChats"): readonly string[] => {
    const raw = options[key]
    if (raw === undefined) return []
    if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
      throw new Error(`OPTIONS_INVALID: options.${key} must be a list of non-empty strings. Next step: fix the plugin's ${key} option.`)
    }
    return raw.map((entry) => (entry as string).trim())
  }
  return {
    eventsChats: readList("eventsChats"),
    eventsFolders: readList("eventsFolders"),
    eventsExcludeChats: readList("eventsExcludeChats"),
  }
}
