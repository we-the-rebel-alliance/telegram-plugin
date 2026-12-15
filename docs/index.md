# Telegram

<p class="subtitle">
A conforming OpenCode plugin for a person's own Telegram account: integration accounts, a plain-data port and eight reads.
</p>

Telegram is an OpenCode plugin on plugin-contract v0. It works with a person's own Telegram account through one OpenCode
integration per account alias. It answers eleven reads: `status`, `accounts_list`, `probe`, and eight content reads:
`chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list` and `mentions_list`.
It declares no source, action or bus event yet, so no source is bound yet.

The provider is a plain-data port in `src/provider/`. The tests and the recorded conformance fixture use a deterministic
fake port with two synthetic accounts, so they make no network call and carry no phone number. Sign-in arrives with a
later change; until then the real port refuses every alias with `NEEDS_SIGN_IN` and names the alias's integration.

The plugin serves personal accounts only. It has no bot accounts, and it is not for talking to an agent from Telegram.
The [decision record](decisions/0001-personal-accounts-only.md) records that rule.

## Start here

- [Installation](getting-started/installation.md) installs the plugin and starts OpenCode.
- [Quick start](getting-started/quick-start.md) configures aliases and calls the reads.
- [Accounts](accounts.md) explains the integration mechanism and how to pick an account.
- [Capabilities](capabilities.md) lists every method, source, action and bus event.
- [Decision record](decisions/0001-personal-accounts-only.md) records why the plugin serves personal accounts only.

## Requirements

- OpenCode `>=2.4.5 <2.6.0`, tested on `2.5.1`.
- Node 24 to build it. An install needs no build, because `dist/index.js` is committed.

## What it is not

Telegram is not a bot gateway, not a chat client and not a second account. It reads the account's content and sends
nothing yet. The plugin declares no source, action or bus event, so no source is bound.
