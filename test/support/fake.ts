/**
 * The two synthetic Telegram accounts the tests and the conformance fixture use: `personal` and `work`.
 *
 * Every user is invented and has no phone number. The fake answers the Telegram port with fixed plain data and no
 * network. Telegram's documentation says a user's id is a 64-bit integer with at most 52 significant bits, so it is
 * safe as a number and the port carries it as a decimal string; first name, last name, username and phone are all
 * optional. One fake user has a username and the other has none. These facts were read from those pages on
 * 15 December 2026; nothing here was checked against a live account.
 * Sources: https://core.telegram.org/constructor/user and https://core.telegram.org/api/bots/ids.
 */
import type { TelegramPort, TelegramUser } from "../../src/provider/port.ts"
import { needsSignIn } from "../../src/provider/telegram.ts"

/** The synthetic user behind the `personal` account. */
export const PERSONAL_USER: TelegramUser = { id: "1000001", name: "Ana Example", username: "anaexample" }

/** The synthetic user behind the `work` account. */
export const WORK_USER: TelegramUser = { id: "1000002", name: "Bo Example" }

const USERS: Readonly<Record<string, TelegramUser>> = { personal: PERSONAL_USER, work: WORK_USER }

/** What a test can change in the fake: aliases without a session, and another failure for one alias. */
export interface FakeTelegramOptions {
  /** Aliases with no session: their reads refuse with NEEDS_SIGN_IN, as the real port does. */
  readonly signedOut?: readonly string[]
  /** Another failure for one alias, thrown from its reads. */
  readonly failures?: Readonly<Record<string, Error | string>>
}

/** One read the fake received. */
export interface TelegramCall {
  readonly alias: string
  readonly signal: AbortSignal | undefined
}

/** The fake port, with the reads it received. */
export interface FakeTelegram extends TelegramPort {
  readonly calls: readonly TelegramCall[]
  user(alias: string, signal?: AbortSignal): Promise<TelegramUser>
}

/** A deterministic Telegram port for tests: `personal` and `work` hold two synthetic users, with no network. */
export function fakeTelegram(options: FakeTelegramOptions = {}): FakeTelegram {
  const calls: TelegramCall[] = []
  return {
    calls,
    async user(alias, signal) {
      calls.push({ alias, signal })
      if (options.signedOut?.includes(alias) === true) throw needsSignIn(alias)
      const failure = options.failures?.[alias]
      if (failure !== undefined) throw typeof failure === "string" ? new Error(failure) : failure
      const found = USERS[alias]
      if (found === undefined) throw needsSignIn(alias)
      return found
    },
  }
}
