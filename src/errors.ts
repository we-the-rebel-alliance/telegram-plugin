/**
 * The plugin's refusals, in the contract's one form (contract §12): `CODE: What happened. Next step: What to do.`
 *
 * Every code is one the contract's table holds; the register maps a thrown `SourceError` to it and redacts both lines.
 * A failure never carries a credential: Telegram's own error code is allowed, its answer is not.
 */
import type { Shortfall } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError, type ErrorCode } from "@we-the-rebel-alliance/plugin-contract/events"

/** What a refusal carries beside its sentence: a rate limit, and on `SCOPE_MISSING` the account and its shortfall. */
export interface FailureDetails {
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
