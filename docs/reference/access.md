# Access

`access` is the plugin's ceiling. It has three levels, and the default is `all`.

| Level | Runs a read | Runs a write |
|---|---|---|
| `all` | yes | yes |
| `ask-changes` | yes | asks the person first |
| `read-only` | yes | no |

The plugin declares thirty-eight methods. Thirteen reads (`status`, `accounts_list`, `probe`, `chats_list`,
`folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`, `scheduled_list`
and `poll_read`) and the twelve plans `plan_send`, `plan_reply`, `plan_edit`, `plan_delete`, `plan_mark_read`,
`plan_draft`, `plan_note`, `plan_react`, `plan_schedule`, `plan_schedule_cancel`, `plan_poll` and `plan_invite` are
class `read`, and `file_read` is class `export`. They run at all three levels; `chat_read`, `search`, `thread_read`, `direct_list`, `mentions_list`, `scheduled_list`, `poll_read` and `file_read` declare `effect: "ask"`, so they ask freshly every time while `read-only` refuses `file_read` as a change. `commit_send`,
`commit_reply`, `commit_edit`, `commit_schedule` and `commit_poll` are class `send`, `commit_delete` is class `delete`,
and `commit_mark_read`, `commit_draft`, `commit_note`, `commit_react` and
`commit_schedule_cancel` are class `write` and `commit_invite` is class `share`, all with `effect: "ask"`, so
under `all` and `ask-changes` they ask first and under `read-only` they are refused. A Read-only account profile also refuses every plan and commit with
`SCOPE_MISSING`. `chat_read`, `search`, `thread_read`, `direct_list`, `mentions_list`, `scheduled_list`, `poll_read` and `file_read` declare `effect: "ask"`, so they ask freshly every time with
`metadata.required: true` and no saved answer; `read-only` refuses `file_read` as a change. An allowing rule added to an agent after the
generated rules does not skip that question; `status.unguardedAgents` names that agent while `state` stays `ready`.

The plugin declares three private events sources, `telegram.chats`, `telegram.direct` and `telegram.mentions`.
`telegram.chats` is read by `events_list` and declares the scope keys `chats` and `folders`, so `events_list` and
`thread_read` also assert `folders.list` beside `account.read`, `chats.list` and `messages.read`. `direct_list` and
`mentions_list` assert the operations their sources declare. `commit_poll` asserts `polls.create`, `poll_read` asserts
`polls.read`, `file_read` asserts `files.read`, `commit_send` asserts `messages.send`, and
`commit_invite` asserts `members.invite`. `scope.suggest` names
`chats_list` and lists chats; folder ids come from `folders_list`.

## Account profiles

Each account profile carries two fields:

- `access` is `read` or `write`, default `write`. A `read` account is Read-only and refuses every plan and commit with
  `SCOPE_MISSING`; `status` lists one shortfall per action. The profile does not change how the alias signs in: each
  integration uses `Phone number and login code` from OpenCode's sign-in screen.
- `attribution` is a boolean, default `true`. When it is `false`, messages sent, replied, edited or scheduled through
  that account carry only the person's words, without the agent line, and a poll's question goes without the line too.
  When it is `true`, a poll adds the line to its question after one space, and the question plus the line must fit 255
  characters. Line breaks and repeated spaces in a question or an option become one space. A draft and a note never carry
  the line. A send with files adds the line to its caption in the same way, and the caption must fit 1024 UTF-8 bytes
  with the line.

## Permissions

The plugin declares no OpenCode scope of its own. Its methods assert their declared operations on the resource
`<alias>:<operation>`, and their permission actions are `telegram.<method>`.
