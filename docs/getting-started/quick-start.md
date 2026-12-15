# Quick start

This page starts once the plugin is installed; [installation](installation.md) has the command. The Telegram port is
plain data, so nothing signs in yet and no network call leaves the machine.

## 1. Add accounts

The plugin options hold one profile per account alias. With no profile the plugin serves `default`, and OpenCode
registers the integration named `telegram`.

```json
{
  "accounts": {
    "work": { "access": "write", "attribution": true },
    "personal": { "access": "read", "attribution": false }
  }
}
```

A profile has `access` (`read` or `write`, default `write`) and `attribution` (default `true`). Sign-in and writes arrive
with later changes. With two aliases configured, a call that takes an account must name one, or it is refused with
`ACCOUNT_REQUIRED`.

## 2. Ask for status

Start OpenCode and ask the agent for the plugin's `status`. It names the version, the OpenCode host, one entry per alias
with its `integrationID`, state and owner, and the one next step. It needs no account and reads no content. Sign-in
arrives with a later change, so until then every alias reports `needs_sign_in`.

## 3. List signed-in accounts

Ask for `accounts_list`. It needs no account and answers every signed-in alias in the options' order as
`{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }`. An alias without a session is left out;
`status` reports its state. Until sign-in arrives no alias is signed in, so the answer is
`{ "accounts": [], "trust": "untrusted" }`.

## 4. Probe one account

Ask for `probe` with an account alias to read its owner and `trust: "untrusted"`. With two aliases, leaving `account`
out is refused with `ACCOUNT_REQUIRED`, and an alias the plugin does not serve is `ACCOUNT_UNKNOWN`. Until sign-in
arrives `probe` refuses with `NEEDS_SIGN_IN` and names the alias's integration. The plugin has no source yet, so omit
`source`.

## 5. Read chats, threads and feeds

When an account is signed in, `chats_list` lists its chats by recency and `folders_list` lists its folders. `chat_read`
reads one chat's messages newest first, and `search` searches one chat or every chat. Pass a chat id, `@username`, `me`
or a title; an ambiguous title returns the candidates.

The four feed reads answer contract pages now. `thread_read` reads a reply thread, forum topic, channel post's comments
or reply chain whole, oldest first. `events_list` lists the messages of the chats in `scope.chats`, oldest first.
`direct_list` lists the private chats both ways with own messages marked `self: true`, and `mentions_list` lists the
mentions of the signed-in user. The three list feeds page with `limit` and `cursor`; `thread_read` has no pages and
refuses a thread whole when it is over 65,536 bytes or over 500 replies, whichever comes first. `direct_list` and
`mentions_list` stay denied until a rule allows them.

The plugin declares no source, action or bus event yet, so no source is bound yet. The login-code service chat is never
listed, read, searched, mentioned or fed. Reads never mark anything read. Files appear as metadata only in message
reads, and as `file:<kind>` labels only in feed and thread events.

[Capabilities](../capabilities.md) lists every method, source, action and bus event.
