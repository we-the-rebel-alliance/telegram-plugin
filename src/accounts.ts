/**
 * The account wiring for the `integration` mechanism: one OpenCode integration per alias, through the contract's
 * `accounts` module.
 *
 * OpenCode holds each account's credential. This module registers one integration per alias, named `telegram` for
 * `default` and `telegram-<alias>` for every other alias. The sign-in method arrives with the sign-in ticket; until
 * then each integration registers with no auth method.
 */
import type { Plugin } from "@opencode/plugin"
import { registerAccounts, type AccountsRegistration } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"

/** The context part registration needs: the two transforms a plugin's setup context has. */
export type AccountsContext = Pick<Plugin.Context, "integration" | "mcp">

/** Register one integration per alias and return what was registered, with any problem for `status`. */
export function registerTelegramAccounts(
  context: AccountsContext,
  manifest: Manifest,
  options: Readonly<Record<string, unknown>>,
): Promise<AccountsRegistration> {
  return registerAccounts(context, {
    manifest,
    options,
    // The sign-in method arrives with the sign-in ticket: no auth methods yet.
    auth: () => [],
  })
}
