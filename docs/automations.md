# Automations

The manifest declares eight private sources: four events sources (`telegram.chats`, `telegram.direct`,
`telegram.mentions` and `telegram.saved`) and four snapshot sources (`telegram.chats.list`, `telegram.inbox`,
`telegram.folders` and `telegram.scheduled`), so a host automation can poll each with its read method and keep the
page cursor. The plugin itself runs no recurring job. The table below is generated from the manifest.

<!-- generated:automations -->
| Source | Method | Provider floor | Suggested | Signals |
|---|---|---|---|---|
| `telegram.chats` | `tools.telegram.events_list` | none | 2 min | `bus` |
| `telegram.direct` | `tools.telegram.direct_list` | none | 2 min | `bus` |
| `telegram.mentions` | `tools.telegram.mentions_list` | none | 5 min | `bus` |
| `telegram.saved` | `tools.telegram.saved_list` | none | 5 min | `bus` |
<!-- /generated:automations -->

## What exists now

`telegram.chats` is read by `events_list`, `telegram.direct` by `direct_list`, `telegram.mentions` by `mentions_list`
and `telegram.saved` by `saved_list`. Their fixed input selects `source: "chats"`, `source: "direct"`, `source:
"mentions"` and `source: "saved"`; the suggested cadences are 2, 2, 5 and 5 minutes, and all four signal `bus`. The
snapshot sources are read by `chats_snapshot` (`source: "chats-list"`, `telegram.chats.list`), `inbox_snapshot`
(`source: "inbox"`, `telegram.inbox`), `folders_snapshot` (`source: "folders"`, `telegram.folders`) and
`scheduled_snapshot` (`source: "scheduled"`, `telegram.scheduled`); each is a private, free, 65,536-byte snapshot with
`bus` signals. Without a scope, `events_list` reads up to the 50 most recently active unarchived, unmuted groups,
supergroups (including private groups), and channels, excluding direct messages and any chats listed in
`eventsExcludeChats`. With a scope, `events_list` takes `scope.chats` from `chats_list`, `scope.folders` from
`folders_list` or both; a folder means the chats in it at each read. `scope.suggest` lists chats only, while folder ids
come from `folders_list`. `scheduled_snapshot` takes optional `chat` or `scope.chats`, or omits both to aggregate across
up to 20 recent writable chats.

Under plugin-contract v0.8.3, `options.access` defaults to `all`, where non-denied methods are allowed by default.
`ask-changes` prompts before mutating methods such as commits and `file_read`; `read-only` refuses them; and explicit
user OpenCode `ask` or `deny` rules always apply. All class-`read` methods, including the source reads, run at every
access level without a prompt unless an explicit OpenCode rule narrows them.

The `changed` bus event is a nudge to read again and carries only capability, account and reason. A new message emits
`reason: "message"` for `telegram.chats`, for `telegram.direct` on a private chat and for `telegram.mentions` when it
mentions the signed-in user. The watch opens after the first successful port call for an alias (for a bound read, only
after the whole validated read succeeds), coalesces notes with a two second window and at most one emit a second, and
carries no message content. Notes and timer firings recheck the current stored session, so stale watches and queued
timers emit nothing. Notes are best effort, so an automation still polls on its cadence as well. Each commit emits `changed` for `telegram.chats` and, on a private chat
other than Saved Messages, also for `telegram.direct`, with reason `send`, `reply`, `edit`, `delete`, `mark_read`,
`draft`, `note`, `react`, `schedule`, `"schedule_cancel"`, `poll`, `poll_close`, `invite`, `forward`, `pin`, `unpin`,
`archive` or `file_export`.

Known limits: a folder scope reads each chat in ascending message id order and merges by effective date, the running
maximum of the dates so far in that chat's read. It reads at most 100 chats that were active since the cursor and
refuses with `TOO_LARGE` beyond that; it holds back messages whose effective date is in the current second, with every
later message of that chat, and a drained cursor keeps a 60 second floor behind the clock. `direct_list` and
`mentions_list` still refuse with `TOO_LARGE` after a long idle, over 50 private chats, more than 20
candidate groups for `mentions_list` or more than 500 mentions since the cursor. `status` and `accounts_list` read every account and so start every account's watch; each watch,
listener and updates loop is pinned to the exact session entry that established it and fails closed on a session
change or unreadable session, with no replacement watch started.

## Events in a Decisions queue

A feed event's `url` is a Telegram link when one can be built. A message in a public supergroup or channel
opens by `https://t.me/<username>/<message id>` and a message in a private supergroup or channel opens by
`https://t.me/c/<channel>/<message id>`, where `<channel>` is the bare channel id from the chat id. A private user or
bot with a username opens by `https://t.me/<username>`, which opens the chat and not the message. A user or bot with
no username has the documented `tg://user?id=<chat id>` form. A basic group and Saved Messages have `url: null`, and
the plugin never builds a phone link. `mentions_list` holds no chat, so its events carry
`https://t.me/c/<channel>/<message id>` for a supergroup or channel, `tg://user?id=<chat id>` for a positive user or bot
chat id, and `url: null` for a basic group. All four event sources declare `urlSchemes: ["tg"]`, so
`tg://user?id=<chat id>` links are preserved in events.

The `direct` source labels its events `self` or `self-reply` for an own message, `direct` for any other message, then
`dm` and `channel:<chat id>`. The `mentions` source labels its events `mention`, then `direct` and `dm` for a positive
chat id or `group` for a negative one, then `channel:<chat id>`. Events of the `chats` and `saved` sources and
`thread_read` events carry no new label. The existing `chat:<chat id>`, thread, mention and `file:<kind>` labels stay
first.

A feed event's `external_id` is `<chat id>:<message id>`, and `plan_reply` takes it as it is in place of `chat` and
`message`. Marking a row done in a Decisions queue does not mark the message read in Telegram: the plugin's reads
never mark anything read, and only `commit_mark_read` marks a chat read. Decisions today keeps only `http` and `https`
links, so a `tg://` link is dropped there until Decisions changes. `direct_list`, `mentions_list` and a reply ran
once in [the one real run](development/testing.md#the-first-real-run). No link was opened in a Telegram client, no
reply was made by `external_id` in that run, and nothing has run against a running Decisions service.

The plugin declares fifty-five methods: eighteen reads, the eighteen plans `plan_send`, `plan_reply`, `plan_edit`,
`plan_delete`, `plan_mark_read`, `plan_draft`, `plan_note`, `plan_react`, `plan_schedule`, `plan_schedule_cancel`,
`plan_poll`, `plan_invite`, `plan_forward`, `plan_pin`, `plan_unpin`, `plan_archive`, `plan_poll_close` and
`plan_file_export`, and the eighteen commits `commit_send`, `commit_reply`, `commit_edit`, `commit_delete`,
`commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule`, `commit_schedule_cancel`,
`commit_poll`, `commit_invite`, `commit_forward`, `commit_pin`, `commit_unpin`, `commit_archive`, `commit_poll_close`
and `commit_file_export`, which are class `send`, `delete`, `share`, `write` or `export`. `file_read` is class
`export`. It also declares eighteen actions, send, reply, edit, delete, mark read, draft, note, react, schedule, cancel
a scheduled message, create a poll, invite a person to a group, forward a message, pin a message, unpin a message,
archive or unarchive a chat, close a poll and export a file attachment, and the `changed` bus event. It never votes in
a poll and never creates, joins or leaves a group. Accounts sign in through their OpenCode integrations with the method
`Phone number and login code`, so sign-in is not a tool method.
