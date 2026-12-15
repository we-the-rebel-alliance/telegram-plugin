# Changelog

## 0.0.0 (unreleased)

The repository becomes the Telegram plugin skeleton.

- **Integration accounts:** `accounts.via` is `integration`, with one OpenCode integration per alias named `telegram`
  for `default` and `telegram-<alias>` for others. The profile declares `access` (`read` or `write`, default `write`)
  and `attribution` (default `true`). Sign-in arrives with a later change; until then each integration registers with no
  auth method and every alias reports `needs_sign_in`.
- **The Telegram port:** `src/provider/port.ts` is a plain-data port with one read, `user(alias, signal)`. `createTelegram`
  refuses every alias with `NEEDS_SIGN_IN` and a next step that names the alias's integration. The fake in
  `test/support/fake.ts` holds two synthetic accounts, `personal` and `work`, and makes no network call. The plugin names
  no Telegram library and no Telegram address.
- **Three reads:** `status` lists each alias in options order with its integration id, state and owner, and gives a
  coded or fixed reason for other failures without echoing error text; `accounts_list` lists signed-in aliases with
  their Telegram user id, name and username and marks the answer untrusted; `probe` answers
  one alias's owner as `{ account, owner, trust: "untrusted" }` and refuses any source with `SOURCE_UNKNOWN`. The
  example events source, send action, `changed` event and their handlers are removed.
- **Fixed terms and a decision:** `AGENTS.md` has the Names table with personal account, Telegram registration (shared or
  own) and account. The decision record in `docs/decisions/0001-personal-accounts-only.md` says the plugin serves
  personal accounts only and that bots belong to another product.
- **Tests, fixture and docs:** the unit, conformance and host suites cover the three methods through the fake with two
  accounts, the provider boundary, the fixed terms and fixture safety. The fixture is recorded from the fake with two
  aliases, `ACCOUNT_REQUIRED`, `ACCOUNT_UNKNOWN`, status and probe. The docs, skill and README describe only the
  skeleton.
