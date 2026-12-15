# Quick start

This page starts once the plugin is installed; [installation](installation.md) has the command. The provider is a fake,
so nothing signs in and no network call leaves the machine.

## 1. Add an alias

`opencode.json` holds one profile per account alias. With no profile the plugin serves `default`, and OpenCode registers
the MCP server named `telegram`.

```json
{
  "accounts": {
    "work": { "region": "eu" },
    "personal": { "region": "us" }
  }
}
```

A profile's fields are the vendor's. The fake provider ignores `region`; it is there to show where a real plugin's
per-account settings go. With two aliases configured, a call that takes an account must name one, or it is refused with
`ACCOUNT_REQUIRED`.

## 2. Ask for status

Start OpenCode and ask the agent for the plugin's `status`. It names the version, the OpenCode host, one entry per alias
and the one next step. It needs no account and reads no content.

## 3. Read a page

Ask for `list_channels` for `work`, confirm one of the channels it lists, then ask for `events_list` with that account
and `source: "messages"`:

```json
{
  "source": "messages",
  "account": "work",
  "limit": 20
}
```

The answer holds the page's `events`, oldest first, a `cursor` and `more`. Pass the `cursor` back to read what follows
it. A cursor belongs to the account that issued it: `work`'s cursor under `personal` is `CURSOR_INVALID`.

## 4. Read what comes next

Ask for `probe` to see the owner and the scopes the sign-in holds. Ask for `list_channels` again when a person confirms
another channel. The [read messages guide](../guides/read-messages.md) has the whole recipe, and
[capabilities](../capabilities.md) lists every method.

## 5. Send one message

Ask for `plan_send` with `account`, a channel id from `list_channels`, and the text:

```json
{ "account": "work", "channel": "C2", "text": "The rollout plan is ready for your review." }
```

The answer is a plan: it posts nothing, and it names the exact words, the channel they reach and the `planId` that
commits them. Ask for `send_message` with only that plan id. The [send a message guide](../guides/send-a-message.md) has
the whole recipe, including what each refusal means.
