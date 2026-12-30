# Configuration

The options and their defaults, generated from `capabilities.options`.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much the plugin's methods may do. |
| `accounts` | object | none | One profile per account alias. |
| `allowUntestedHost` | boolean | `false` | Accepted and has no effect; another OpenCode version starts and is reported as untested by status. |
| `eventsChats` | array | `[]` | Private chats and private groups that events_list may read without asking, each as <alias>/<chat id>, such as work/2100101; the id alone is enough with one account. |
| `eventsFolders` | array | `[]` | Folders whose private chats and private groups events_list may read without asking, each as <alias>/<folder id>, such as work/2; the id alone is enough with one account. |
| `eventsExcludeChats` | array | `[]` | Chats or groups to leave out when events_list reads without a scope, each as <alias>/<chat id>, such as work/-1001234567890; the id alone is enough with one account. |
<!-- /generated:configuration -->

## Configure two accounts

```json
{
  "access": "ask-changes",
  "accounts": {
    "work": { "access": "write", "attribution": true },
    "personal": { "access": "read", "attribution": false }
  },
  "allowUntestedHost": false
}
```

- `access` is the ceiling. Under `all`, the default, non-denied methods are allowed by default. Under `ask-changes`,
  every mutating method asks before running: any method whose class is not `read`, which includes every commit and
  `file_read`. Under `read-only`, mutating methods are refused. Explicit user OpenCode `ask` or `deny` rules always
  apply. Thirty-six methods are class `read`: the eighteen reads and the eighteen plans. `file_read` and
  `commit_file_export` are class `export`; `commit_send`, `commit_reply`, `commit_edit`, `commit_schedule`,
  `commit_poll` and `commit_forward` are class `send`; `commit_delete` is class `delete`; `commit_mark_read`,
  `commit_draft`, `commit_note`, `commit_react`, `commit_schedule_cancel`, `commit_pin`, `commit_unpin`,
  `commit_archive` and `commit_poll_close` are class `write`; and `commit_invite` is class `share`.
- `accounts` is one profile per alias. A profile has `access` (`read` or `write`, default `write`) and `attribution`
  (default `true`). A `read` account is Read-only and refuses every plan and commit with `SCOPE_MISSING`; `status`
  lists one shortfall per action for it. `attribution: false` removes the agent line from that account's sends, replies,
  edits and scheduled messages; an edit does not double the line when the words already end with it. A poll carries the
  line on its question after one space unless `attribution` is false, and the question plus the line must fit 255
  characters. Line breaks and repeated spaces in a question or an option become one space. A draft and a note never carry
  the line. The other account keeps its own profile. Each alias signs in separately through OpenCode with the method
  `Phone number and login code`; see [accounts](accounts.md).
- `eventsChats` and `eventsFolders` name the private chats, private groups and folders that `events_list` may read
  without a question when an explicit scope is given, each as `<alias>/<id>`, such as `work/2100101` or `work/2`. The
  id alone is enough with one account. Both are empty by default, and an explicit scope in `events_list` then leaves out
  private chats, private groups and the direct messages of a channel, and counts them in `refused`. Channels and groups
  with a public username are read as before.
- `eventsExcludeChats` lists chats or groups to omit when `events_list` runs without a scope, each as `<alias>/<id>`,
  such as `work/-1001234567890` (or the id alone with one account). Changing this list invalidates previous
  omitted-scope cursors.
- Another OpenCode version starts, and `status` reports it as untested; only a missing required host API is refused
  by name. `allowUntestedHost` is accepted and has no effect.

## Environment variables

| Variable | Purpose |
|---|---|
| `TELEGRAM_API_ID` | The api_id of the deployment's shared Telegram registration, 1 to 12 digits. |
| `TELEGRAM_API_HASH` | The api_hash of the deployment's shared Telegram registration, 32 hexadecimal characters. |

The shared Telegram registration comes from one of two routes: the environment variables or the host's connector
broker. The environment comes first, as the explicit local override. The plugin reads these two variables once when it
starts. When both are set and valid, every alias signs in with that shared Telegram registration and the broker is
never asked. When neither is set, the plugin asks the host's connector broker lazily, never in `setup`, with the
`registration:read` scope, and the form has no registration fields when the shared Telegram registration is available.
When only one variable is set, `status` reports "the shared Telegram registration in the environment is incomplete:
set both TELEGRAM_API_ID and TELEGRAM_API_HASH, or neither". When a value is malformed, `status` reports "the shared
Telegram registration in the environment is not valid: TELEGRAM_API_ID must be a number and TELEGRAM_API_HASH 32
hexadecimal characters". Neither sentence echoes a value. A half-set or malformed environment pair still switches the
broker route off: no shared registration is used and the form asks for an own registration. The plugin trims both
values, requires a positive id and stores the hash in lower case.

The contract helper finds the host's connector broker through the host's bridge, the environment variable
`OPENCODE_CONNECTOR_TOKEN_URL` (with `OPENCODE_CONNECTOR_TOKEN_AUTH`), or the plugin options `connectorTokenEndpoint`
and `connectorTokenAccessor`. The plugin sets none of them itself.

The broker ask is bounded at five seconds. Only a host-sourced answer counts: an answer from any other source is
treated as absent, and only a host answer whose access token fails the parse is malformed. The plugin refuses anything
in what the helper hands it that is not the exact compact pair, with an id from 1 to 2147483647 and a 32 character
lower-case hash; the helper trims outer whitespace before the plugin sees the token. The plugin holds the pair in
memory only, for at most its stated life and never more than ten minutes, then drops it and asks again the next time it
needs it. A failed ask is remembered for ten seconds. When the last answer said no shared registration is expected, the
plugin retries in the background five times, at 10, 30, 60, 120 and 300 seconds after each failure; a good answer or
dispose cancels the retries and resets the list. Only the background chain advances the five retries; a call from
outside, such as a sign-in, a client being built or a form build, asks on its own after the ten-second memory. A live
client and a sign-in attempt in progress keep the registration
they were built with. The form is rebuilt after `setup` has finished when the broker's answer changes. When the last
broker answer was malformed, `status` reports "the shared Telegram registration from the host's connector broker is not
valid, so no shared Telegram registration is used", and a later good, absent or unavailable answer clears that
sentence; an unavailable broker is not a `status` problem.

A shared registration is never stored; it is used only. An own registration is stored with the session in OpenCode's
credential store, and an upper-case hash is stored in lower case. The broker route follows the provisional registration
connector class in `plugin-contract` until its wire shape settles.
