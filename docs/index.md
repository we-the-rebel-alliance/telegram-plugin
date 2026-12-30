# Telegram

<p class="subtitle">
A conforming OpenCode plugin for a person's own Telegram account: integration accounts, a plain-data port, eight
sources, fifty-five methods and eighteen previewed actions.
</p>

Telegram is an OpenCode plugin on plugin-contract v0.8.3. It works with a person's own Telegram account through one OpenCode
integration per account alias. It declares fifty-five methods: eighteen reads (`status`, `accounts_list`, `probe`,
`chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`,
`saved_list`, `chats_snapshot`, `inbox_snapshot`, `folders_snapshot`, `scheduled_snapshot`, `scheduled_list` and
`poll_read`), `file_read` in class `export`, and the eighteen action pairs (`plan_send`, `commit_send`, `plan_reply`,
`commit_reply`, `plan_edit`, `commit_edit`, `plan_delete`, `commit_delete`, `plan_mark_read`, `commit_mark_read`,
`plan_draft`, `commit_draft`, `plan_note`, `commit_note`, `plan_react`, `commit_react`, `plan_schedule`,
`commit_schedule`, `plan_schedule_cancel`, `commit_schedule_cancel`, `plan_poll`, `commit_poll`, `plan_invite`,
`commit_invite`, `plan_forward`, `commit_forward`, `plan_pin`, `commit_pin`, `plan_unpin`, `commit_unpin`,
`plan_archive`, `commit_archive`, `plan_poll_close`, `commit_poll_close`, `plan_file_export` and `commit_file_export`).
It declares eight private sources: four events sources (`telegram.chats`, `telegram.direct`, `telegram.mentions` and
`telegram.saved`) and four snapshot sources (`telegram.chats.list`, `telegram.inbox`, `telegram.folders` and
`telegram.scheduled`); eighteen actions (`telegram.send`, `telegram.reply`, `telegram.edit`, `telegram.delete`,
`telegram.mark-read`, `telegram.draft`, `telegram.note`, `telegram.react`, `telegram.schedule`,
`telegram.schedule-cancel`, `telegram.poll`, `telegram.invite`, `telegram.forward`, `telegram.pin`, `telegram.unpin`,
`telegram.archive`, `telegram.poll-close` and `telegram.file-export`); and the content-free `changed` nudge. It never
votes in a poll and never creates, joins or leaves a group.

Under plugin-contract v0.8.3, `options.access` defaults to `all`: non-denied methods are allowed by default,
`ask-changes` prompts before mutating methods such as commits and `file_read`, `read-only` refuses them, and explicit
user OpenCode `ask` or `deny` rules always apply.

The provider is a plain-data port in `src/provider/`. Each account signs in from OpenCode's sign-in screen with the
method `Phone number and login code`; there is no QR sign-in.
The real adapter is built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one
run by a person, on 16 December 2026, with one personal account, its own Telegram registration and one private
supergroup; the rest is unproven. Every test uses fakes and stub clients and no test opens a connection;
see [The first real run](development/testing.md#the-first-real-run).
The tests and the recorded conformance fixture use a deterministic fake port with two synthetic accounts, so they make
no network call and carry no phone number.

The plugin serves personal accounts only. It has no bot accounts, and it is not for talking to an agent from Telegram.
The [decision record](decisions/0001-personal-accounts-only.md) records that rule.

## Start here

- [Installation](getting-started/installation.md) installs the plugin and starts OpenCode.
- [Quick start](getting-started/quick-start.md) configures aliases, calls the reads and plans and commits every action.
- [Guides](guides/index.md) explains reading, changing and the options day to day.
- [Accounts](accounts.md) explains the integration mechanism and how to pick an account.
- [Capabilities](capabilities.md) lists every method, source, action and bus event.
- [Decision record](decisions/0001-personal-accounts-only.md) records why the plugin serves personal accounts only.

## Requirements

- OpenCode 2.6.7. Another version starts, and `status` reports it as untested. `tested` is empty pending stock binary evidence.
- Node 24 to build it. An install needs no build, because `dist/index.js` is committed.

## What it is not

Telegram is not a bot gateway, not a chat client and not a second account. It reads the account's content and changes
it only through previewed commits. The plugin declares eighteen actions, send, reply, edit, delete, mark read, draft,
note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group, forward a message, pin a
message, unpin a message, archive or unarchive a chat, close a poll and export a file attachment, and the `changed`
event, and folder scopes read membership at each call without storing it.
