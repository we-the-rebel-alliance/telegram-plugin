---
name: telegram
description: >
  Read the Telegram plugin's messages, pick an account and confirm channels. Use for the fake MCP provider's
  message history, and to send one message after previewing it; the provider is fake, so nothing leaves the machine.
---

# Telegram

Use this plugin when a person wants to read the messages their provider's MCP server holds, or to send one message to
one channel. The plugin's provider is fake: every owner, channel and message is invented, and the plugin is the
starting point for a real connector.

## Pick an account

The plugin serves `work` and `personal`; with both configured, pass `account` on every call. Without an account the call
is refused with `ACCOUNT_REQUIRED`. An alias the plugin does not serve is `ACCOUNT_UNKNOWN`; the next step lists the
aliases it does.

## Read

- `tools.telegram.probe` identifies one account and its scopes. It reads no messages.
- `tools.telegram.events_list` lists messages oldest first for one account, within the channels the person confirmed.
  Pass the `cursor` a page returned to read what follows it; a cursor from another account is `CURSOR_INVALID`.
- `tools.telegram.list_channels` lists the channels a person may confirm for the source, and the channels a message can
  be sent to.
- `tools.telegram.status` reports the plugin's version, host, accounts and any next step. It needs no account.

## Send one message

Sending is a preview and then a commit, and the commit takes only the `planId` the preview answered.

1. `tools.telegram.plan_send` previews the message: who it reaches, the exact words and the cost, with nothing posted.
   Pass the channel id `list_channels` answered and the text.
2. Show the preview to the person.
3. `tools.telegram.send_message` commits it with `{ planId }`, posts exactly the planned words and emits `changed`, so
   every app re-reads the feed. The answer names the message id the provider created.

Never commit a plan the person did not see, and never pass different words to the commit: it writes only what the
preview showed.

## Access

`all` runs every read, and asks before the one write: `send_message` declares `effect: "ask"`, so a person confirms it
at every level. `ask-changes` asks the same way. `read-only` refuses the write with `PERMISSION_DENIED` and still runs
every read.

## Errors

- `ACCOUNT_REQUIRED`: pass `account` with one of the aliases.
- `ACCOUNT_UNKNOWN`: use an alias the plugin serves.
- `CURSOR_INVALID`: read again without the cursor; do not reuse another account's cursor.
- `INPUT_INVALID`: the channel is not one this account has, or the text is empty or too long.
- `PLAN_INVALID`: plan the message again, then commit the new `planId`.
- `PLAN_USED`: that plan was already committed; plan the message again.
- `NEEDS_SIGN_IN`: sign in to the MCP server `telegram` or `telegram-<alias>` through OpenCode.
- `SOURCE_UNKNOWN`: this plugin has one source, `messages`; omit `source`.
