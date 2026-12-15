# Capabilities

Every method, source, action and bus event the manifest declares.

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | none |
| `probe` | read | optional | `example.users.get` |
| `events_list` | read | optional | `example.messages.list`, `example.users.get` |
| `list_channels` | read | optional | `example.channels.list` |
| `plan_send` | read | optional | `example.messages.send`, `example.channels.list` |
| `send_message` | send | optional | `example.messages.send` |

### Sources

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|
| `example.messages` | events | `message` | `events_list` | free |

### Actions

| Action | Effect | Preview | Commit |
|---|---|---|---|
| `example.messages.send` | notify | `plan_send` | `send_message` |

### Bus events

`rpc.example.changed`
<!-- /generated:capabilities -->

## Notes

- **`status`** reads no account. It reports the plugin's version, the OpenCode host, one entry per alias, the agents
  whose rules miss the generated ones and any next step. It carries no content, no credential and no state kept after
  `register`.
- **`probe`** reads one account's owner and the provider sign-in's scopes. It reads no messages.
- **`events_list`** reads the `messages` source for one account, oldest first, within the confirmed channels. A cursor is
  bound to the plugin, source, account and scope; another account's cursor is `CURSOR_INVALID`. One page is bounded by
  the call's `limit` and the source's `maxBytes`.
- **`list_channels`** is the bind-time read behind the source's scope. It lists the channels a person may confirm, each
  `{ id, label }`.
- **The source** is `example.messages`: an events feed of `message` items, private, free, 64 KB per answer. Its URLs are
  on `files.example.com`.
- **One action and one bus event.** `example.messages.send` is the write: `plan_send` previews `output`, `reaches`,
  `changes`, `cost` and `trust`, and `send_message` receives `call.plan`, posts exactly the previewed words and emits
  `changed`. It declares `effect: "ask"`, so a person confirms it under `access: all` and `ask-changes`. The action's
  input schema gives every property a `title`, so a host can render the preview and the commit form without knowing the
  plugin. A commit answers the action's `output` and `trust`, which is the pair `act` checks.
- **The action's words are untrusted data.** The message text is what a person passed; the provider's own events are
  screened by the contract before delivery, and the send answers `trust: "untrusted"` like every other answer.
- **The provider is a fake.** Every owner, channel and message is invented and deterministic; see
  [architecture](architecture.md).
