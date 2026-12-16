# 0001: Personal accounts only

## Status

Accepted, 15 December 2026.

## Context

Telegram has two kinds of account: a person's own account, signed in by phone number, and a bot account, created with a
bot token from BotFather. A person may also want to write to their OpenCode agent from Telegram, and that is a separate
job.

This plugin connects OpenCode to a person's own Telegram account so an agent can read and change that account as the
person. It is not a channel for talking to an agent from Telegram.

## Decision

The plugin serves personal accounts only. It has no bot accounts.

A bot belongs to the product that owns chat channels, the one that lets a person write to their agent from a chat. This
plugin is not for talking to an agent from Telegram, and it carries no bot token.

## Consequences

- Every account is a person's own account. A signed-in session is the whole account, so every change is previewed and
  confirmed before it runs.
- There is no bot token anywhere in the plugin: the sign-in method asks for no bot token, no configuration holds one and no
  fixture or answer carries one.
- A person who wants a chat channel to their agent uses the product that owns chat channels, not this plugin.
