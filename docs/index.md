# Telegram

<p class="subtitle">
A conforming OpenCode plugin for a person's own Telegram account: integration accounts, a plain-data port, fourteen reads, three events sources and twelve previewed actions.
</p>

Telegram is an OpenCode plugin on plugin-contract v0.0.0-beta.2. It works with a person's own Telegram account through one OpenCode
integration per account alias. It declares thirty-eight methods: fourteen reads (`status`, `accounts_list`, `probe`, and
eleven content reads: `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`,
`mentions_list`, `scheduled_list`, `poll_read` and `file_read`, with `file_read` class `export` and `effect: "ask"`) and
the twelve action pairs (`plan_send`, `commit_send`,
`plan_reply`, `commit_reply`, `plan_edit`, `commit_edit`, `plan_delete`, `commit_delete`, `plan_mark_read`,
`commit_mark_read`, `plan_draft`, `commit_draft`, `plan_note`, `commit_note`, `plan_react`, `commit_react`,
`plan_schedule`, `commit_schedule`, `plan_schedule_cancel`, `commit_schedule_cancel`, `plan_poll`, `commit_poll`,
`plan_invite` and `commit_invite`). It declares three private events sources,
`telegram.chats`, `telegram.direct` and `telegram.mentions`, read by `events_list`, `direct_list` and `mentions_list`,
twelve actions, `telegram.send`, `telegram.reply`, `telegram.edit`, `telegram.delete`, `telegram.mark-read`,
`telegram.draft`, `telegram.note`, `telegram.react`, `telegram.schedule`, `telegram.schedule-cancel`, `telegram.poll`
and `telegram.invite`, and the content-free `changed` nudge. It never votes in a poll and never creates, joins or
leaves a group.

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
- [Accounts](accounts.md) explains the integration mechanism and how to pick an account.
- [Capabilities](capabilities.md) lists every method, source, action and bus event.
- [Decision record](decisions/0001-personal-accounts-only.md) records why the plugin serves personal accounts only.

## Requirements

- OpenCode 2.6.7. Another version starts, and `status` reports it as untested. `tested` is empty pending stock binary evidence.
- Node 24 to build it. An install needs no build, because `dist/index.js` is committed.

## What it is not

Telegram is not a bot gateway, not a chat client and not a second account. It reads the account's content and changes
it only through previewed commits. The plugin declares twelve actions, send, reply, edit, delete, mark read, draft,
note, react, schedule, cancel a scheduled message, create a poll and invite a person to a group, and the `changed`
event, and folder scopes read membership at each call without storing it.
