# Telegram

<p class="subtitle">
A conforming OpenCode plugin for a person's own Telegram account: integration accounts, a plain-data port, twelve reads, three events sources and ten previewed actions.
</p>

Telegram is an OpenCode plugin on plugin-contract v0. It works with a person's own Telegram account through one OpenCode
integration per account alias. It declares thirty-two methods: twelve reads (`status`, `accounts_list`, `probe`, and
nine content reads: `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`,
`mentions_list` and `scheduled_list`) and the ten action pairs (`plan_send`, `commit_send`, `plan_reply`, `commit_reply`,
`plan_edit`, `commit_edit`, `plan_delete`, `commit_delete`, `plan_mark_read`, `commit_mark_read`, `plan_draft`,
`commit_draft`, `plan_note`, `commit_note`, `plan_react`, `commit_react`, `plan_schedule`, `commit_schedule`,
`plan_schedule_cancel` and `commit_schedule_cancel`). It declares three private events sources,
`telegram.chats`, `telegram.direct` and `telegram.mentions`, read by `events_list`, `direct_list` and `mentions_list`,
ten actions, `telegram.send`, `telegram.reply`, `telegram.edit`, `telegram.delete`, `telegram.mark-read`,
`telegram.draft`, `telegram.note`, `telegram.react`, `telegram.schedule` and `telegram.schedule-cancel`, and the
content-free `changed` nudge.

The provider is a plain-data port in `src/provider/`. The tests and the recorded conformance fixture use a deterministic
fake port with two synthetic accounts, so they make no network call and carry no phone number. Sign-in arrives with a
later change; until then the real port refuses every alias with `NEEDS_SIGN_IN` and names the alias's integration.

The plugin serves personal accounts only. It has no bot accounts, and it is not for talking to an agent from Telegram.
The [decision record](decisions/0001-personal-accounts-only.md) records that rule.

## Start here

- [Installation](getting-started/installation.md) installs the plugin and starts OpenCode.
- [Quick start](getting-started/quick-start.md) configures aliases, calls the reads and plans and commits every action.
- [Accounts](accounts.md) explains the integration mechanism and how to pick an account.
- [Capabilities](capabilities.md) lists every method, source, action and bus event.
- [Decision record](decisions/0001-personal-accounts-only.md) records why the plugin serves personal accounts only.

## Requirements

- OpenCode `>=2.4.5 <2.6.0`, tested on `2.5.1`.
- Node 24 to build it. An install needs no build, because `dist/index.js` is committed.

## What it is not

Telegram is not a bot gateway, not a chat client and not a second account. It reads the account's content and changes
it only through previewed commits. The plugin declares ten actions, send, reply, edit, delete, mark read, draft, note,
react, schedule and cancel a scheduled message, and the `changed` event, and folder scopes read membership at each call without storing it.
