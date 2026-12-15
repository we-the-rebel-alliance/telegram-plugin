/**
 * The Telegram port the plugin runs with: `createTelegram`.
 *
 * The plugin has no sign-in yet; a later change adds it with the real adapter. Until then no account has a session, so
 * `user` refuses every alias with NEEDS_SIGN_IN and names the alias's integration: `telegram` for `default`,
 * `telegram-<alias>` for every other alias. This file names no Telegram library and no Telegram address.
 */
import { accountName } from "@we-the-rebel-alliance/plugin-contract/accounts"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { TelegramPort, TelegramUser } from "./port.ts"

/** The refusal for an alias that has no session, on the integration the person signs in to. */
export function needsSignIn(alias: string): SourceError {
  const integration = accountName("telegram", alias)
  return new SourceError({
    code: "NEEDS_SIGN_IN",
    what: `the account "${alias}" has no Telegram sign-in (${integration})`,
    next: `Wait for a version of this plugin that offers sign-in, then sign in to ${integration} from OpenCode's sign-in screen.`,
  })
}

/** The Telegram port the plugin runs with. No account has a session until a later change adds sign-in. */
export function createTelegram(): TelegramPort {
  return {
    async user(alias: string): Promise<TelegramUser> {
      throw needsSignIn(alias)
    },
  }
}
