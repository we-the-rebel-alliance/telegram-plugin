/**
 * The plugin's refusals, in the contract's one form (contract §12): `CODE: What happened. Next step: What to do.`
 *
 * Every code is one the contract's table holds; the register maps a thrown `SourceError` to it and redacts both lines.
 * A failure never carries a credential: Telegram's own error code is allowed, and its answer is not, with one
 * exception. A refused sign-in start may quote the bounded, cleaned and twice-screened text of a popup service
 * notification.
 */
import type { Shortfall } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError, type ErrorCode } from "@we-the-rebel-alliance/plugin-contract/events"

/** What a refusal carries beside its sentence: a rate limit, and on `SCOPE_MISSING` the account and its shortfall. */
interface FailureDetails {
  readonly retryAfterSec?: number
  readonly account?: string
  readonly shortfall?: Shortfall
}

/** A refusal with the contract's extra fields, which `refusalOf` and a host's read failure both read. */
export class RefusalError extends SourceError {
  readonly account?: string
  readonly shortfall?: Shortfall

  constructor(code: ErrorCode, what: string, next: string, details: FailureDetails = {}) {
    super({ code, what, next, ...(details.retryAfterSec === undefined ? {} : { retryAfterSec: details.retryAfterSec }) })
    if (details.account !== undefined) this.account = details.account
    if (details.shortfall !== undefined) this.shortfall = details.shortfall
  }
}

/** One refusal, from a contract code and two one-line sentences. */
export function failure(code: ErrorCode, what: string, next: string, extra: FailureDetails = {}): SourceError {
  return new RefusalError(code, what, next, extra)
}

const UNCERTAIN = Symbol("telegram.uncertain-outcome")

/**
 * The redacted refusal for a write whose dispatch or result is unknown. It names no provider text and never suggests
 * an automatic retry: the plan store reports the plan as used and the person checks Telegram before a new plan.
 */
export function uncertainOutcome(): SourceError {
  const error = failure(
    "UNAVAILABLE",
    "Telegram did not confirm the change, so its outcome is uncertain",
    "Check the chat in Telegram before planning another attempt. The plugin made one attempt and will not retry it.",
  )
  Object.defineProperty(error, UNCERTAIN, { value: true })
  return error
}

/** True when a refusal is the plugin's own fixed uncertain-outcome refusal. */
export function isUncertainOutcome(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as Record<PropertyKey, unknown>)[UNCERTAIN] === true
}
