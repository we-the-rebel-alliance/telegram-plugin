---
name: telegram
description: >
  Read the status of the Telegram plugin's personal accounts, list signed-in accounts and probe an account's owner.
  Use for Telegram accounts; not for talking to an agent from Telegram.
---

# Telegram

Use this plugin to inspect the Telegram plugin's state and its personal accounts. Each account is signed in through its
own OpenCode integration, named `telegram` for `default` and `telegram-<alias>` for others. The plugin is not for talking
to an agent from Telegram, and it has no bot accounts.

The skeleton reads no content and sends nothing. It has three methods: `status`, `accounts_list` and `probe`. Sign-in
arrives with a later change; until then every account reports `needs_sign_in`.

## Pick an account

The plugin serves one account per alias in the `accounts` option, such as `personal` or `work`. With two aliases, pass
`account` on `tools.telegram.probe`; a call that names none is refused with `ACCOUNT_REQUIRED`, and the next step lists
the aliases. An alias the plugin does not serve is `ACCOUNT_UNKNOWN`. `tools.telegram.status` and
`tools.telegram.accounts_list` take no account.

## Methods

- `tools.telegram.status` reads the plugin's version, OpenCode host, every alias with its integration id, state and
  owner, and any next step. It needs no account and reads no content.
- `tools.telegram.accounts_list` lists every signed-in alias in the options' order as
  `{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }`. An alias without a session is left out;
  `status` reports its state.
- `tools.telegram.probe` reads one account's owner as `{ account, owner: { id, label }, trust: "untrusted" }`. It reads
  no content. Pass `account` when the plugin serves several aliases, and omit `source`: the plugin has no source yet, so
  any `source` is refused with `SOURCE_UNKNOWN`.

## Access

All three methods are class `read`, so `access` at every level runs them. The account profiles carry `access` (`read` or
`write`, default `write`) and `attribution` (default `true`) for later sign-in and writes.

## Errors

- `ACCOUNT_REQUIRED`: pass `account` with one of the aliases.
- `ACCOUNT_UNKNOWN`: use an alias the plugin serves.
- `NEEDS_SIGN_IN`: wait for a version that offers sign-in, then sign in to the account's integration, `telegram` or
  `telegram-<alias>`, through OpenCode.
- `INPUT_INVALID`: pass only the input the method's schema describes.
- `SOURCE_UNKNOWN`: omit `source`; the plugin has no source yet.
