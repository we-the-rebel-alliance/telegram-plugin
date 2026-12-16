# Configuration

The options and their defaults, generated from `capabilities.options`.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much the plugin's methods may do. |
| `accounts` | object | none | One profile per account alias. |
| `allowUntestedHost` | boolean | `false` | Start outside the tested OpenCode range. |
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

- `access` is the ceiling. `all` runs every method, `ask-changes` asks before a non-read and `read-only` refuses one.
  Thirteen reads and the twelve plans are class `read`, so every level runs them; `file_read` is class `export` and
  declares `effect: "deny"` until a rule allows it. `commit_send`, `commit_reply`,
  `commit_edit`, `commit_schedule` and `commit_poll` are class `send`, `commit_delete` is class `delete`, and
  `commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule_cancel` and `commit_invite` are
  class `write`, all with `effect: "ask"`, so every commit asks at every access level, even a local action: under `all`
  and `ask-changes` it asks first, and under `read-only` the plugin refuses it.
- `accounts` is one profile per alias. A profile has `access` (`read` or `write`, default `write`) and `attribution`
  (default `true`). A `read` account is Read-only and refuses every plan and commit with `SCOPE_MISSING`; `status`
  lists one shortfall per action for it. `attribution: false` removes the agent line from that account's sends, replies,
  edits and scheduled messages; an edit does not double the line when the words already end with it. A poll carries the
  line on its question after one space unless `attribution` is false, and the question plus the line must fit 255
  characters. Line breaks and repeated spaces in a question or an option become one space. A draft and a note never carry
  the line. The other account keeps its own profile. Each alias signs in separately through OpenCode with the method
  `Phone number and login code`; see [accounts](accounts.md).
- `allowUntestedHost` starts the plugin outside `>=2.4.5 <2.6.0`. Leave it `false`: the plugin refuses an untested host
  with `HOST_UNTESTED` and a next step.

## Environment variables

| Variable | Purpose |
|---|---|
| `TELEGRAM_API_ID` | The api_id of the deployment's shared Telegram registration, 1 to 12 digits. |
| `TELEGRAM_API_HASH` | The api_hash of the deployment's shared Telegram registration, 32 hexadecimal characters. |

The plugin reads these two variables once when it starts. When both are set and valid, every alias signs in with that
shared Telegram registration and the form has no registration fields. When neither is set, each alias uses an own
registration and the form asks the person for the two values from my.telegram.org. When only one is set, `status`
reports "the shared Telegram registration in the environment is incomplete: set both TELEGRAM_API_ID and
TELEGRAM_API_HASH, or neither". When a value is malformed, `status` reports "the shared Telegram registration in the
environment is not valid: TELEGRAM_API_ID must be a number and TELEGRAM_API_HASH 32 hexadecimal characters". Neither
sentence echoes a value. In both cases no shared registration is used and the form asks for an own registration. The
values are trimmed, the id must be positive, and the hash is used in lower case. A shared registration is never stored;
it is used only. An own registration is stored with the session in OpenCode's credential store, and an upper-case hash
is stored in lower case.
