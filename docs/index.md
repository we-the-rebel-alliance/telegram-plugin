# Telegram

<p class="subtitle">
A conforming OpenCode plugin: one MCP account mechanism, one events source and a fake provider.
</p>

Telegram is a working OpenCode plugin on plugin-contract v0. It registers one MCP server per account alias, reads that
alias's messages through the vendor's MCP server, lists the channels a person may confirm, and answers status and probe
without holding a credential. It sends one message, after a preview a person confirms.

The provider is a fake: every owner, channel and message is invented and deterministic, so the tests and the recorded
conformance fixture run with no network and no sign-in. A connector replaces `src/provider/client.ts` with the vendor's
client and keeps the handlers as they are.

## Start here

- [Installation](getting-started/installation.md) installs the plugin and starts OpenCode.
- [Quick start](getting-started/quick-start.md) configures an alias and reads the first page.
- [Read messages](guides/read-messages.md) pages the feed with a cursor.
- [Replace the fake provider](guides/replace-the-provider.md) points the plugin at a real vendor.
- [Capabilities](capabilities.md) lists every method, source, action and bus event.

## Requirements

- OpenCode `>=2.4.5 <2.6.0`, tested on `2.5.1`.
- Node 24 to build it. An install needs no build, because `dist/index.js` is committed.

## What it is not

Telegram is not a chat client and not a second account. It reads what the vendor's MCP server already holds for the
aliases the person signed in to, and it hands back one write: `send_message`, which commits only the message
`plan_send` previewed.
