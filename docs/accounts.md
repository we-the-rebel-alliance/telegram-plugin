# Accounts

Several aliases at once, each signed in separately.

<!-- generated:accounts -->
Accounts are held by the **integration** mechanism: the plugin holds the credentials.

| Field | Type | Required |
|---|---|---|
| `access` | `read` \| `write` | no |
| `attribution` | boolean | no |
<!-- /generated:accounts -->

## Sign in

The mechanism is `integration`: the plugin holds each account's credential in OpenCode. OpenCode registers one
integration per alias, named `telegram` for `default` and `telegram-work` / `telegram-personal` for the other aliases.
Each integration holds its own session, so two aliases are two independent sign-ins.

Sign-in arrives with a later change. Until then each integration registers with no auth method and every alias reports
`needs_sign_in` in `status`. The plugin's real port refuses every read with `NEEDS_SIGN_IN` and names the alias's
integration.

## Picking an account

Pass `account: "<alias>"` on a method that takes one (`probe`). With two aliases and no account, the call is refused
with `ACCOUNT_REQUIRED`, whose next step lists the aliases. An alias the plugin does not serve is `ACCOUNT_UNKNOWN`.
`status` and `accounts_list` take no account.

## Status

`status` lists every alias in the order the options name them, with `ready`, `needs_sign_in` or `error`, its
`integrationID`, and the owner when an alias is ready. A failure's reason never carries an error's own words: a
`SourceError` whose code matches the contract's code form gives `<CODE>: The account could not be read.`, and any other
failure gives `The account could not be read.`. `accounts_list` lists every signed-in alias as
`{ accounts, trust: "untrusted" }`.

## The profile fields

Each alias carries a profile with two fields: `access` is `read` or `write` (default `write`) and `attribution` is a
boolean (default `true`). Sign-in and writes arrive with later changes; the fields are validated now and sit ready for
those calls.
