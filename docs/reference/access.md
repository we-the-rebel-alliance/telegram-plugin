# Access

`access` is the plugin's ceiling. It has three levels, and the default is `all`.

| Level | Runs a read | Runs a write |
|---|---|---|
| `all` | yes | yes |
| `ask-changes` | yes | asks the person first |
| `read-only` | yes | no |

The plugin declares fifteen methods. Eleven reads (`status`, `accounts_list`, `probe`, `chats_list`, `folders_list`,
`chat_read`, `search`, `thread_read`, `events_list`, `direct_list` and `mentions_list`) and the two plans `plan_send`
and `plan_reply` are class `read`, so they run at all three levels. `commit_send` and `commit_reply` are class `send`
with `effect: "ask"`, so under `all` and `ask-changes` they ask first and under `read-only` they are refused. A
Read-only account profile also refuses every plan and commit with `SCOPE_MISSING`. `direct_list` and `mentions_list`
declare `effect: "deny"` until a rule allows them.

## Account profiles

Each account profile carries two fields:

- `access` is `read` or `write`, default `write`. A `read` account is Read-only and refuses every plan and commit with
  `SCOPE_MISSING`; `status` lists the send and reply shortfalls. Sign-in arrives with a later change.
- `attribution` is a boolean, default `true`. When it is `false`, messages sent or replied through that account carry
  only the person's words, without the agent line.

## Permissions

The plugin declares no OpenCode scope of its own. Its methods assert their declared operations on the resource
`<alias>:<operation>`, and their permission actions are `telegram.<method>`.
