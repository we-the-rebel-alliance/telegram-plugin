/** Leaf secret-screening helpers shared by message, scheduled-message, poll, and feed handlers. */
import { secretKinds } from "@we-the-rebel-alliance/plugin-contract/events"

/** Secret kinds found in `value`, checked both raw and with NUL bytes removed. */
export function secretKindsOf(value: string): readonly string[] {
  const raw = secretKinds(value)
  if (!value.includes("\u0000")) return raw
  const stripped = secretKinds(value.replaceAll("\u0000", ""))
  return [...new Set([...raw, ...stripped])]
}

/** Redact free text when it carries a possible secret (raw or NUL-split). */
export function screenedText(value: string): string {
  const kinds = secretKindsOf(value)
  return kinds.length === 0 ? value : `[redacted: possible ${kinds[0]}]`
}
