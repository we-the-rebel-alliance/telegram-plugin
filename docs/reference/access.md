# Access

`access` is the plugin's ceiling. It has three levels, and the default is `all`.

| Level | Runs a read | Runs a write |
|---|---|---|
| `all` | yes | yes |
| `ask-changes` | yes | asks the person first |
| `read-only` | yes | no |

Under plugin-contract v0.8.3, `options.access` is applied to each method by its class. Under `all`, the default,
non-denied methods are allowed by default. Under `ask-changes`, every mutating method asks before running: any method
whose class is not `read`, which includes every commit and `file_read`. Under `read-only`, mutating methods are
refused. Explicit user OpenCode `ask` or `deny` rules always apply at every level and take precedence over the
generated rules.

The plugin declares fifty-five methods. Thirty-six are class `read`: the eighteen reads (`status`, `accounts_list`,
`probe`, `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`,
`mentions_list`, `saved_list`, `chats_snapshot`, `inbox_snapshot`, `folders_snapshot`, `scheduled_snapshot`,
`scheduled_list` and `poll_read`) and the eighteen plans (`plan_send`, `plan_reply`, `plan_edit`, `plan_delete`,
`plan_mark_read`, `plan_draft`, `plan_note`, `plan_react`, `plan_schedule`, `plan_schedule_cancel`, `plan_poll`,
`plan_invite`, `plan_forward`, `plan_pin`, `plan_unpin`, `plan_archive`, `plan_poll_close` and `plan_file_export`).
`file_read` and `commit_file_export` are class `export`. `commit_send`, `commit_reply`, `commit_edit`,
`commit_schedule`, `commit_poll` and `commit_forward` are class `send`, `commit_delete` is class `delete`,
`commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule_cancel`, `commit_pin`,
`commit_unpin`, `commit_archive` and `commit_poll_close` are class `write`, and `commit_invite` is class `share`.

Under `all`, every class-`read` method and every mutating method runs without a prompt unless an explicit user OpenCode
`ask` or `deny` rule says otherwise. Under `ask-changes`, class-`read` methods run without a prompt while `file_read`
and every commit prompt first. Under `read-only`, class-`read` methods run while `file_read` and every commit are
refused. A Read-only account profile also refuses every plan and commit with `SCOPE_MISSING`. An explicit rule that
allows a method after a generated `ask` or `deny` rule makes `status.unguardedAgents` name that agent while `state`
stays `ready`.

The plugin declares eight private sources: the four events sources `telegram.chats` (read by `events_list`, scope keys
`chats` and `folders`), `telegram.direct` (`direct_list`), `telegram.mentions` (`mentions_list`) and `telegram.saved`
(`saved_list`), and the four snapshot sources `telegram.chats.list` (`chats_snapshot`), `telegram.inbox`
(`inbox_snapshot`), `telegram.folders` (`folders_snapshot`) and `telegram.scheduled` (`scheduled_snapshot`, optional
scope key `chats`). `events_list` and `thread_read` assert `folders.list` beside `account.read`, `chats.list` and
`messages.read` because a folder scope reads folder membership. `commit_poll` asserts `polls.create`, `poll_read`
asserts `polls.read`, `file_read` asserts `files.read`, `commit_send` asserts `messages.send`, and `commit_invite`
asserts `members.invite`. `scope.suggest` names `chats_list` and lists chats; folder ids come from `folders_list`.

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
`<alias>:<operation>`, and their permission actions are `telegram.<method>`. Generated access rules come from
`options.access`; they can be narrowed by explicit user OpenCode rules and are never widened by user configuration.
