# Automations

The manifest declares three private events sources, `telegram.chats`, `telegram.direct` and `telegram.mentions`, so a
host automation can poll each with its read method and keep the page cursor. The plugin itself runs no recurring job. The
table below is generated from the manifest.

<!-- generated:automations -->
| Source | Method | Provider floor | Suggested | Signals |
|---|---|---|---|---|
| `telegram.chats` | `tools.telegram.events_list` | none | 2 min | `bus` |
| `telegram.direct` | `tools.telegram.direct_list` | none | 2 min | `bus` |
| `telegram.mentions` | `tools.telegram.mentions_list` | none | 5 min | `bus` |
<!-- /generated:automations -->

## What exists now

`telegram.chats` is read by `events_list`, `telegram.direct` by `direct_list` and `telegram.mentions` by
`mentions_list`. Their fixed input selects `source: "chats"`, `source: "direct"` and `source: "mentions"`; the suggested
cadences are 2, 2 and 5 minutes, and all three signal `bus`. `events_list` takes `scope.chats` from `chats_list`,
`scope.folders` from `folders_list` or both; a folder means the chats in it at each read. `scope.suggest` lists chats
only, while folder ids come from `folders_list`. `direct_list`, `mentions_list` and `file_read` declare
`effect: "deny"` until a rule allows them, and an RPC call to a denied method stays refused.

The `changed` bus event is a nudge to read again and carries only capability, account and reason. A new message emits
`reason: "message"` for `telegram.chats`, for `telegram.direct` on a private chat and for `telegram.mentions` when it
mentions the signed-in user. The watch opens after the first successful port call for an alias, coalesces notes with a
two second window and at most one emit a second, and carries no message content. Notes are best effort, so an
automation still polls on its cadence as well.

Known limits: a folder scope reads each chat in ascending message id order and merges by effective date, the running
maximum of the dates so far in that chat's read. It reads at most 100 chats that were active since the cursor and
refuses with `TOO_LARGE` beyond that; it holds back messages whose effective date is in the current second, with every
later message of that chat, and a drained cursor keeps a 60 second floor behind the clock. `direct_list` and
`mentions_list` still refuse with `TOO_LARGE` after a long idle, over 50 private chats in the window, more than 20
candidate groups for `mentions_list` or more than 500 mentions since the cursor. `status` and `accounts_list` read every account and so start every account's watch; a watch
stays with the alias and moves to the replacement client after a session changes.

The plugin declares thirty-eight methods: fourteen reads, the twelve plans `plan_send`, `plan_reply`, `plan_edit`,
`plan_delete`, `plan_mark_read`, `plan_draft`, `plan_note`, `plan_react`, `plan_schedule`, `plan_schedule_cancel`,
`plan_poll` and `plan_invite`, and the twelve commits `commit_send`, `commit_reply`, `commit_edit`, `commit_delete`,
`commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule`, `commit_schedule_cancel`,
`commit_poll` and `commit_invite`, which are class `send`, `delete` or `write` with `effect: "ask"`. `file_read` is
class `export` with `effect: "deny"`. It also declares
twelve actions, send, reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message, create
a poll and invite a person to a group, and the `changed` bus event. It never votes in a poll and never creates, joins
or leaves a group. Accounts sign in through their OpenCode integrations with the method `Phone number and login code`,
so sign-in is not a tool method.
