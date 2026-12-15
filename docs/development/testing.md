# Testing

The tests are the plugin's evidence: every answer, every refusal and the host gate. They need no network, no credential
and no sign-in, because the Telegram port is a fake in tests.

## Run them

```sh
npm ci --ignore-scripts
npm test
```

`npm test` runs every file under `test/` with Node's own test runner. `npm run check` adds lint, typecheck, the bundle,
the pack check, the docs check and the conformance check.

## What each test proves

| Suite | Proves |
|---|---|
| `test/unit/accounts.test.ts` | one OpenCode integration per alias, the default integration, no MCP server, and a bad alias refused |
| `test/unit/provider.test.ts` | `createTelegram` refuses every alias with `NEEDS_SIGN_IN` and names the right integration |
| `test/unit/handlers.test.ts` | `status`, `accounts_list`, `probe` and malformed input for every method through the fake with two accounts, including one without a session, coded and fixed error reasons and output schemas |
| `test/unit/guard.test.ts` | the login-code guard on every port method: the service chat is absent from chats, chat, history, newer, message, thread, search, mentions, poll, schedule queue and folder chats, service chat and service sender watch notes are dropped, every write, poll creation, schedule queue call and invite in it or with a non-canonical chat id is refused before the inner port, an invite also refuses the service user and non-canonical user ids, and the inner port is not called for the service chat id |
| `test/unit/chats.test.ts` | every documented chat matching rule: `me`, id, `@username`, exact then unique part of a title, ambiguous candidates, empty, numeric references and the guarded service chat |
| `test/unit/reads.test.ts` | `chats_list`, `folders_list`, `chat_read` and `search`: exact answers, output schemas, cursors, time windows, sender filters, account separation, files as metadata only, unchanged unread counts and the absent service chat |
| `test/unit/feeds.test.ts` | `thread_read`, `events_list`, `direct_list` and `mentions_list`: exact events and owners, oldest-first paging across same-second messages, message id order and effective dates for folder scopes, cursor bindings and refusals, scopes, time windows, secret screening, files as labels only, thread limits and whole answers, account separation, unchanged unread counts and the absent service chat |
| `test/unit/sources.test.ts` | the three declared sources `telegram.chats`, `telegram.direct` and `telegram.mentions`: the manifest declarations, each source method's answer under its source name, deny evaluation and a later allow rule changing only one method, `probe` accepting each declared source and refusing an unknown one, and the service chat absent from feeds and folder cursors |
| `test/unit/nudges.test.ts` | the message watch and its `changed` nudges: one watch per alias after the first successful call including `probe` and `commit_send`, contract-shaped content-free events, capability selection, coalescing boundaries, pending-watch concurrency, service chat drops, account separation, watch retries, emit failures and rejections, disposal and unchanged send nudges |
| `test/unit/send.test.ts` | `plan_send` and `commit_send`: exact previews by id and `@username`, recipient refusals, the guarded service chat, attribution and its per-account switch, the 4096 limit, exact once-only sends, `changed` nudges, invalid plans, account mismatch, Read-only accounts and their twelve status shortfalls, waits, signed-out accounts, account separation, and the party label rules for one member and untitled groups and channels |
| `test/unit/reply.test.ts` | `plan_reply` and `commit_reply`: exact previews for a private chat, a group, a supergroup thread and a forum topic, no `topic` for General or a topic's own top message, reply refusals, the guarded service chat, attribution and the 4096 limit, exact once-only sends with `replyToId` and `topicId`, visibility through `chat_read` and `thread_read`, `changed` nudges, invalid plans including a `plan_send` answer, account mismatch, Read-only shortfall, waits, signed-out accounts and the fake's missing-message refusal |
| `test/unit/edit.test.ts` | `plan_edit` and `commit_edit`: exact previews for an own message in a private chat, a group, a supergroup and Saved Messages, own-message refusals, bad recipients and keys, the guarded service chat, attribution and its per-account switch, the 4096 limit, exact once-only edits, visibility through `chat_read`, rereads at commit, `changed` nudges, invalid plans, account mismatch, the twelve Read-only status shortfalls, waits, Telegram refusals, signed-out accounts and account separation |
| `test/unit/delete.test.ts` | `plan_delete` and `commit_delete`: exact previews for an own message in a private chat, a group, a supergroup and Saved Messages, own-message refusals, bad recipients and keys, the guarded service chat, exact once-only deletions, disappearance from `chat_read`, rereads at commit, `changed` nudges, invalid plans, account mismatch, Read-only shortfall, waits, Telegram refusals, signed-out accounts, account separation, a restricted chat and a message carrying a file |
| `test/unit/mark-read.test.ts` | `plan_mark_read` and `commit_mark_read`: exact previews for a private chat, a group, a supergroup and Saved Messages, pinned `up_to` keeping a later arrival unread, unread counts through `chats_list` with mentions unchanged, bad recipients and keys, an empty chat, the guarded service chat, exact once-only mark-read calls, `changed` nudges, invalid plans, account mismatch, the twelve Read-only status shortfalls, waits, signed-out accounts and a chat with `canSend: false` |
| `test/unit/draft.test.ts` | `plan_draft` and `commit_draft`: exact previews for a private chat, a group and a supergroup, no agent line under either attribution setting, the 4096 limit, Saved Messages and a read-only channel refused, blank text refused, exact once-only drafts, replacement through `draftOf`, `changed` nudges, invalid plans, account mismatch, Read-only shortfall, waits, Telegram refusals and signed-out accounts |
| `test/unit/note.test.ts` | `plan_note` and `commit_note`: exact Saved Messages previews for both accounts that read no chat, no agent line under either attribution setting, the 4096 limit, bad text and keys refused, exact once-only notes, visibility through `chat_read`, a forged `chat_id` refused, `changed` nudges, invalid plans, account mismatch, Read-only shortfall, waits and signed-out accounts |
| `test/unit/react.test.ts` | `plan_react` and `commit_react`: exact previews for a private chat, a group, a supergroup, Saved Messages and a chat with `canSend: false`, no message text copied into the plan, one-grapheme emoji validation, both and neither of `emoji` and `remove` refused, set, replace and remove through `ownReaction`, fake reaction refusals with one call and nothing stored, `changed` nudges, invalid plans, account mismatch, Read-only shortfall, waits and signed-out accounts |
| `test/unit/schedule.test.ts` | `plan_schedule` and `commit_schedule`: exact previews for a private chat, a group and a supergroup, offset times, invalid times and the one minute and 365 day bounds, recipient refusals, attribution and its per-account switch, the 4096 limit, exact once-only scheduled calls, queue entries through `queueOf`, time too near at commit, `changed` nudges, invalid plans, account mismatch, Read-only accounts and their twelve status shortfalls, waits, planted Telegram refusals, signed-out accounts and the fake's schedule helpers |
| `test/unit/scheduled-list.test.ts` | `scheduled_list`: an empty queue, soonest-first order with `mine` and files, chat lookup by id, `@username`, title and `me`, refusals for unknown and service chats without calling the port, signed-out accounts, Read-only accounts, bad keys and unchanged unread counts |
| `test/unit/schedule-cancel.test.ts` | `plan_schedule_cancel` and `commit_schedule_cancel`: exact previews for own entries in a private chat, a group, Saved Messages and a restricted chat, own-entry and id refusals, the end-to-end schedule, list and cancel flow, queue rereads for gone, changed and no-longer-own entries, `changed` nudges, invalid plans, account mismatch, Read-only accounts, waits, planted Telegram refusals, signed-out accounts and account separation |
| `test/unit/poll.test.ts` | `plan_poll` and `commit_poll`: exact previews for a group, a supergroup and a private chat, defaults and public or multiple choices, option and question bounds and duplicate refusals, once-only poll creation, zero voters through `poll_read`, the agent line on the question after one space under either attribution setting, the 255 limit with the line, `changed` nudges, invalid plans, account mismatch, Read-only accounts and their twelve status shortfalls, waits, planted poll refusals, signed-out accounts and unchanged sends |
| `test/unit/poll-read.test.ts` | `poll_read`: a seeded poll with votes, a poll with hidden results, a closed poll and a quiz, chat lookup by id, `@username`, title and `me`, non-poll and missing messages, unknown and service chats without calling the poll port, bad message ids and keys, signed-out and Read-only accounts and no write calls |
| `test/unit/invite.test.ts` | `plan_invite` and `commit_invite`: exact previews for a basic group and a supergroup, `canInvite: false` at plan and commit, non-group chats, titles, names, this account, bots, groups, unknown chats and users, once-only invites with `memberIdsOf`, port refusals for an existing member, privacy, cannotInvite and waits, gone or changed groups at commit, `changed` nudges, invalid plans, account mismatch, Read-only accounts and signed-out accounts |
| `test/unit/actions.test.ts` | every write is the commit of a declared action, all twelve actions pair a read-only `plan_<x>` with `commit_<x>`, every input property has a title and description, and every commit asks at every access level |
| `test/unit/manifest.test.ts` | the package name, integration accounts, profile fields, the thirteen read methods and the twelve plans and commits, the three declared source ids, the twelve actions and their schemas, the `changed` event, the denied feed effects, the handler table matching `capabilities.methods`, no vote, join, leave or group-creation method and the pinned port members |
| `test/unit/notice.test.ts` | every package inlined into the bundle has its licence in `NOTICE` |
| `test/unit/lockfile.test.ts` | no installed `cross-spawn` below the advisory's floor, and the override that keeps it there |
| `test/unit/telemetry.test.ts` | one sign-in event for a ready account, and none when the state repeats |
| `test/unit/skills.test.ts` | every skill file parses, its frontmatter is folded or literal as YAML says, a malformed file is refused, and `registerSkills` adds each one, with the description the skill tests pin |
| `test/unit/grants.test.ts` | the grant verifier's published key, its older-name fallback, and the single-use ledger |
| `test/unit/docs-drift.test.ts` | every page names the tested OpenCode release, the contract release and commit, and the version the release marks, links resolve, and each suite is on this page |
| `test/unit/names.test.ts` | `AGENTS.md` has the Names table with the three fixed terms, and no tracked text file uses the forbidden product word for Telegram |
| `test/unit/boundary.test.ts` | no file under `src/` outside `src/provider/` names a Telegram address or client library |
| `test/conformance/fixture.test.ts` | the recorded status, probe, source pages, source probes, details with their consumer scope, suggest answers through the declared suggest method, scheduled list and poll read and cursor refusals replay through the handlers, the recorded previews and commits for all twelve actions and the non-local grant cases replay, exactly `changed` is declared, and the fixture holds nothing shaped like a phone number, session or registration value, the service chat id or a secret inside a cursor |
| `test/host/act.test.ts` | all twelve action pairs, through the real `register`: the planId, the permission gate at each access level, unknown, used and expired plans, a plan of another action, and a Read-only account's `SCOPE_MISSING` |
| `test/host/entry.test.ts` | `setup` from `src/index.ts` registers the integration accounts, answers through the real `register`, refuses missing and unknown aliases for `probe`, each read that resolves an account, all twelve plans, registers all twelve commits, asserts the register denies `direct_list` and `mentions_list` before resolving an account, emits `changed` through the shared wiring and disposes the watch and registration |
| `test/host/sources.test.ts` | the sources through the real `register`: `direct_list` and `mentions_list` stay denied for tools before a rule and for RPC before and after a rule at every access level, a later allow rule runs the tool call alone, `status.unguardedAgents` names the agent while `state` stays `ready`, a fake arrival emits `changed` through the RPC registration, and `events_list` needs its scope and reads chats and folders |
| `test/host/host.test.ts` | the host gate: a tested host starts, an untested one is refused, `allowUntestedHost` starts it |
| `test/host/skills.test.ts` | every skill loads in a real OpenCode 2.5.1 host, with the description it wrote |

`test/support/` holds the fake Telegram port, the runtime and call a handler test drives, and the fake host context for
the `register` tests, so a test builds one call and not a whole plugin.

## The recorded fixture

`fixtures/conformance.json` is the plugin's evidence to the conformance kit. The fixture is recorded from the fake
Telegram port with `npm run fixtures` today, and `test/conformance/fixture.test.ts` replays it. Recording from two real
accounts with `npx plugin-kit record --account <alias>` comes with a later change that adds sign-in.

## The real host

`test/host/skills.test.ts` registers every skill with the real `@opencode/plugin` 2.5.1 host, not a stub, so a skill
OpenCode would reject fails the test. CI's `install` job goes further: it installs OpenCode 2.5.1 and the pushed commit
with OpenCode's own installer, then proves the installed package carries `dist/index.js`.
