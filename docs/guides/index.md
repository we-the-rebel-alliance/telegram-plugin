# Guides

These guides show how to use the Telegram plugin day to day. The
[quick start](../getting-started/quick-start.md) walks through every method and the
[reference](../reference/contract.md) states the contract.

- [Accounts](../accounts.md) explains the integration per alias, sign-in and how to pick an account.
- [Configuration](../configuration.md) lists the options, environment variables and shared Telegram registration.
- [Automations](../automations.md) explains the eight declared sources, polling and the `changed` nudge.
- [Security](../security.md) describes what leaves the machine, the login-code guard and the permission boundaries.

## Reading

`chats_list` and `folders_list` find chats and folders, `chat_read` reads one chat, `search` searches messages and
`thread_read` reads a whole thread. The four event feeds are `events_list` (`telegram.chats`), `direct_list`
(`telegram.direct`), `mentions_list` (`telegram.mentions`) and `saved_list` (`telegram.saved`). The four snapshots are
`chats_snapshot` (`telegram.chats.list`), `inbox_snapshot` (`telegram.inbox`), `folders_snapshot` (`telegram.folders`)
and `scheduled_snapshot` (`telegram.scheduled`). `scheduled_list` reads one chat's schedule queue, `poll_read` reads one
poll's results and `file_read` fetches one attachment into `telegram-files` inside the working folder.

The `telegram-search` skill is the find and read workflow for an agent.

## Changing Telegram

Every change is a preview with `plan_<x>` and a commit with `commit_<x>` by `planId` alone. The eighteen actions are
send, reply, edit, delete, mark read, draft, note, react, schedule, schedule-cancel, poll, invite, forward, pin, unpin,
archive, poll-close and file-export. A write recipient is a chat id or an `@username` from `chats_list`, never a title.

Under `options.access: "all"`, the default, non-denied methods are allowed by default. Under `ask-changes`, every
mutating method, including every commit and `file_read`, prompts before running. Under `read-only`, mutating methods are
refused. Explicit user OpenCode `ask` or `deny` rules always apply. A per-account profile with `access: "read"` refuses
every plan and commit with `SCOPE_MISSING`.

The `telegram` skill is the main agent guide for accounts, every method, the preview and commit rules and errors.
