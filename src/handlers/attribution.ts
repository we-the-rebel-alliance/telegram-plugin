/**
 * The line every message the plugin sends carries: an agent wrote it through a person's own Telegram account.
 *
 * Telegram shows the signed-in person's name on a message its session sends, so without a line of its own the message
 * reads as if the person wrote it. The plugin adds the line to the text every preview answers, and the commit sends
 * exactly that text, so an agent cannot drop it by writing its own words. An alias's profile turns it off for that
 * alias alone with `attribution: false`; the profile is part of the account the grant names.
 */
import type { AccountProfile } from "@we-the-rebel-alliance/plugin-contract/accounts"

/** The line the plugin adds: one plain sentence, as the message's last line. The port carries no formatting. */
export const AGENT_LINE = "Sent by an agent on my behalf."

/** The text Telegram sends for `words`: the agent's words and the line, unless the account turned the line off. */
export function postedText(words: string, accounts: readonly AccountProfile[], alias: string): string {
  const profile = accounts.find((entry) => entry.alias === alias)?.profile
  return profile?.["attribution"] === false ? words : `${words}\n\n${AGENT_LINE}`
}

const TRAILING = /[\s\u200B-\u200D\u2060\uFEFF]+$/
const POLL_TRAILING = /[\s\u200B-\u200D\u2060\uFEFF\u00AD]+$/

/**
 * The text an edit stores for `words`: the line is added as for a new message, except when the words already end with
 * it after trailing whitespace and invisible characters are stripped. An agent that edits a message it sent passes the
 * old text back, and the line must not be doubled.
 */
export function editedText(words: string, accounts: readonly AccountProfile[], alias: string): string {
  const stripped = words.replace(TRAILING, "")
  return stripped.endsWith(AGENT_LINE) ? stripped : postedText(words, accounts, alias)
}

/**
 * The question Telegram shows for `words`: the trimmed question, one space, then the agent line, unless the account
 * turned the line off. A poll's question stays on one line, so the separator is a space, not line breaks. The line is
 * not added twice only when, after trailing whitespace and invisible characters including the soft hyphen are stripped,
 * the question ends with the line and the character before the line is whitespace. When attribution is off it answers
 * the trimmed question.
 */
export function pollQuestion(words: string, accounts: readonly AccountProfile[], alias: string): string {
  const question = words.trim()
  const profile = accounts.find((entry) => entry.alias === alias)?.profile
  if (profile?.["attribution"] === false) return question
  const stripped = question.replace(POLL_TRAILING, "")
  const beforeLine = stripped.length - AGENT_LINE.length - 1
  const already =
    stripped.endsWith(AGENT_LINE) && beforeLine >= 0 && /\s/.test(stripped.charAt(beforeLine))
  return already ? stripped : `${question} ${AGENT_LINE}`
}
