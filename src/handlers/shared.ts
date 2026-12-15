/** The shapes, refusals and owner mapping the handlers share. */
import { redactReason } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema, Owner } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { TelegramUser } from "../provider/port.ts"

/** A method that takes no input. */
export const EMPTY: JsonSchema = { type: "object", properties: {}, additionalProperties: false }

/** Refuse an input the contract's parser rejected, in the contract's one form. */
export function refuseInput(problems: readonly string[]): never {
  throw new SourceError({ code: "INPUT_INVALID", what: problems.join("; "), next: "Pass only the input the method's schema describes." })
}

/** Refuse any input for a method that takes none. */
export function checkEmptyInput(input: unknown): void {
  if (typeof input !== "object" || input === null || Array.isArray(input)) refuseInput(["the input must be an object"])
  const keys = Object.keys(input)
  if (keys.length > 0) refuseInput(keys.map((key) => `"${key}" is not an input of this method`))
}

/** Refuse a source this plugin does not have. */
export function refuseSource(plugin: string, source: string): never {
  throw new SourceError({
    code: "SOURCE_UNKNOWN",
    what: `${source} is not a source of ${plugin}`,
    next: "Omit source: this plugin has no source yet.",
  })
}

/**
 * A status failure reason, cut and redacted once more for the shapes the contract's redaction does not catch: a run of
 * five or more digits, with or without a leading plus, and a word of 20 or more characters from the token set.
 */
export function redactStatusReason(reason: string): string {
  return redactReason(reason)
    .replace(/[A-Za-z0-9+/=_-]{20,}/g, "redacted")
    .replace(/\+?\d{5,}/g, "redacted")
}

/** The contract's owner for a Telegram user: the Telegram user id, labelled by trimmed name, @username or id. */
export function ownerOf(user: TelegramUser): Owner {
  const name = user.name.trim()
  const username = user.username?.trim() ?? ""
  const label = name !== "" ? name : username !== "" ? `@${username}` : user.id
  return { id: `telegram:${user.id}`, label }
}
