/** The Telegram user an account is signed in as. Plain data; it never carries a phone number. */
export interface TelegramUser {
  /** Telegram's user id, as a decimal string. */
  readonly id: string
  /** The person's name as Telegram gives it: first and last name joined. May be empty. */
  readonly name: string
  /** The public username, without `@`, when the person has one. */
  readonly username?: string
}

/** Everything the handlers need from Telegram. Every method takes the account alias. */
export interface TelegramPort {
  /** Who the alias's session is signed in as. Refuses with NEEDS_SIGN_IN when the alias has no session. It reads no content. */
  user(alias: string, signal?: AbortSignal): Promise<TelegramUser>
}
