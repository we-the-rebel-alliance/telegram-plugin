# Telegram

<!-- header:start -->
<!-- header:meta {"title":"Telegram","tagline_1":"Your own Telegram account in OpenCode.","tagline_2":"Personal accounts only, every change previewed.","strip":"plugin-contract \u00b7 personal accounts \u00b7 integration accounts \u00b7 plain-data port","licence":"MIT","lang":"TypeScript","has_release":false} -->

<div align="center">

[![ci](https://github.com/we-the-rebel-alliance/telegram-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/we-the-rebel-alliance/telegram-plugin/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-mkdocs%20material-blue.svg)](https://we-the-rebel-alliance.github.io/telegram-plugin/)
[![licence](https://img.shields.io/badge/licence-MIT-yellow.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-TypeScript-orange.svg)](#development)

</div>

```text
 _____    _
|_   _|__| | ___  __ _ _ __ __ _ _ __ ___
  | |/ _ \ |/ _ \/ _` | '__/ _` | '_ ` _ \
  | |  __/ |  __/ (_| | | | (_| | | | | | |
  |_|\___|_|\___|\__, |_|  \__,_|_| |_| |_|
                 |___/

   Your own Telegram account in OpenCode.
   Personal accounts only, every change previewed.
```

<div align="center">

**Your own Telegram account in OpenCode. Personal accounts only, every change previewed.**
plugin-contract · personal accounts · integration accounts · plain-data port

[Docs](https://we-the-rebel-alliance.github.io/telegram-plugin/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/telegram-plugin/security/policy)

</div>

<!-- header:end -->

Telegram is a conforming OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract)
v0.8.3. It works with a person's own Telegram account: it declares accounts through one OpenCode integration per alias
and answers fifty-five methods: eighteen reads (`status`, `accounts_list`, `probe`, `chats_list`, `folders_list`,
`chat_read`, `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`, `saved_list`, `chats_snapshot`,
`inbox_snapshot`, `folders_snapshot`, `scheduled_snapshot`, `scheduled_list` and `poll_read`), `file_read` in class
`export`, and eighteen action pairs (`plan_send` and `commit_send`, `plan_reply` and `commit_reply`, `plan_edit` and
`commit_edit`, `plan_delete` and `commit_delete`, `plan_mark_read` and `commit_mark_read`, `plan_draft` and
`commit_draft`, `plan_note` and `commit_note`, `plan_react` and `commit_react`, `plan_schedule` and `commit_schedule`,
`plan_schedule_cancel` and `commit_schedule_cancel`, `plan_poll` and `commit_poll`, `plan_invite` and `commit_invite`,
`plan_forward` and `commit_forward`, `plan_pin` and `commit_pin`, `plan_unpin` and `commit_unpin`, `plan_archive` and
`commit_archive`, `plan_poll_close` and `commit_poll_close`, and `plan_file_export` and `commit_file_export`). Each
account signs in from OpenCode's sign-in screen with the method `Phone number and login code`; there is no QR sign-in.
Every handler asks the plain-data Telegram port in `src/provider/`, wrapped by the login-code guard. The real adapter
is built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one run by a person,
on 16 December 2026, with one personal account, its own Telegram registration and one private supergroup; the rest is
unproven. Every test uses fakes and stub clients and no test opens a connection. The tests and the conformance fixture
use a deterministic fake port with two synthetic accounts, so they make no network call. The plugin declares eight
private sources: four events sources (`telegram.chats`, `telegram.direct`, `telegram.mentions` and `telegram.saved`)
and four snapshot sources (`telegram.chats.list`, `telegram.inbox`, `telegram.folders` and `telegram.scheduled`); the
`changed` bus event; and eighteen actions. `events_list` reads confirmed chats or folders at each call and the watch
emits content-free `changed` nudges. Under plugin-contract v0.8.3, `options.access` defaults to `all`: non-denied
methods are allowed by default, `ask-changes` prompts before mutating methods such as commits and `file_read`,
`read-only` refuses them, and explicit user OpenCode `ask` or `deny` rules always apply.

The plugin serves personal accounts only. It has no bot accounts and it is not for talking to an agent from Telegram;
see the [decision record](docs/decisions/0001-personal-accounts-only.md).

## What it does

- **Says what is running.** `status` reports the plugin's version, the OpenCode host, every alias with its integration
  id, state and owner, any shortfalls and the one next step. After sign-in an alias is `ready` with its owner; an alias
  without a session reports `needs_sign_in` with a next step to sign in, and an ended session reports `needs_sign_in`
  again.
- **Lists signed-in accounts.** `accounts_list` names each signed-in alias in the options' order, with its Telegram user
  id, name and username, and marks the answer `trust: "untrusted"`. Aliases without a session are left out; `status`
  reports their state.
- **Identifies an account.** `probe` reads one alias's owner from the Telegram port and reads no content. Pass a
  declared source name from `chats`, `direct`, `mentions`, `saved`, `chats-list`, `inbox`, `folders` or `scheduled` to
  name it in the answer. It marks the answer `trust: "untrusted"`.
- **Lists chats, folders, Saved Messages and snapshots.** `chats_list` lists the account's chats by recency with unread
  and mention counts, and `folders_list` lists its folders. `chats_snapshot` answers a contract `table` snapshot for
  `telegram.chats.list`, `inbox_snapshot` an `inbox` snapshot of unread chats and mentions for `telegram.inbox`,
  `folders_snapshot` a `list` snapshot for `telegram.folders`, and `scheduled_snapshot` a `list` snapshot of upcoming
  scheduled messages for `telegram.scheduled`. `saved_list` streams the account's personal Saved Messages oldest first
  for `telegram.saved`. All mark the answer `trust: "untrusted"`.
- **Reads one chat and searches messages.** `chat_read` reads one chat's messages newest first and `search` searches
  one chat or every chat. Chats match by id, `@username`, `me` or title; an ambiguous title returns the candidates.
  Reads never mark anything read. Message reads and feeds carry files as metadata only; `file_read` alone fetches one
  file's bytes into `telegram-files` inside the working folder and answers a path inside the working folder. Under
  `options.access: "all"` it is allowed by default unless an explicit OpenCode rule asks or denies, under `ask-changes`
  it prompts before running, and under `read-only` it is refused. The saved name is
  `<alias>-<chat>-<message>-<index>-<safe name>`, with the alias cut to 40 and the safe name at most 120 UTF-8 bytes.
  It fetches at most 20 MB and only photo, document, audio and sticker kinds, refuses any other kind or a `video/` MIME
  type after invisible characters are removed, never replaces an existing file, and treats the file and its name as
  untrusted data that must never be run or followed. A working folder that is the filesystem root or the person's home
  folder is refused, and a send with files refuses hidden files and files in hidden folders.
- **Reads threads and feeds as pages.** `thread_read` reads a reply thread, forum topic, channel post's comments or
  reply chain whole, oldest first. It refuses a thread whole when it is over 65,536 bytes or over 500 replies, whichever
  comes first. `events_list` lists the messages of confirmed chats or folders after a cursor, with folder membership
  resolved at each call; confirming a channel does not confirm its linked discussion group. It runs without a question,
  so it leaves out private chats, private groups and the direct messages of a channel, and counts them in `refused`; the
  person names the ones it may read in the plugin options `eventsChats` and `eventsFolders`. `direct_list` lists the
  private chats both ways with own messages marked `self: true`, `mentions_list` lists the mentions of the signed-in
  user, and `saved_list` lists personal Saved Messages. Feed and thread events carry a Telegram `url` when one can be
  built: `events_list`, `direct_list` and `thread_read` events carry `https://t.me/<username>/<message id>` for a
  supergroup or channel with a username, `https://t.me/c/<channel>/<message id>` for a supergroup or channel with no
  username, `https://t.me/<username>` for a private chat whose other person or bot has a username, which opens the chat
  and not the message, and `tg://user?id=<chat id>` for a user or bot with no username; a basic group and Saved
  Messages have `url: null`. A `mentions_list` event carries `https://t.me/c/<channel>/<message id>` for a supergroup
  or channel, `tg://user?id=<chat id>` for a positive user or bot chat id, and `url: null` for a basic group; the read
  holds no chat, so it never builds a username link. The `direct` and `mentions` sources add the Decisions labels
  `self`, `self-reply`, `direct`, `dm`, `group` and `channel:<chat id>` as they apply, files stay `file:<kind>` labels
  only, secrets are screened into `refused`, and cursors bind to the plugin, source, full account alias, the
  provider-reported current Telegram owner digest and scope. A cursor from another owner, account, source or scope, or
  a legacy cursor issued without an owner binding, is refused with `CURSOR_INVALID` before any event is read; read
  again without a cursor and pass `since`. Each feed operation stays bound to the exact session that verified the
  owner; a watch starts only after the whole validated feed read succeeds, and a session change before, during or
  after an awaited call is refused with `ACCOUNT_MISMATCH` before any result returns. A selected Saved Messages chat
  uses the safe `self` cursor token, and the Saved Messages cursor keeps only its time, message id and owner digest,
  never the owner's chat id. A Saved Messages chat that cannot be read, including an explicit or mixed scope chat
  whose history lookup fails, refuses safely without the owner id. A folder scope
  reads each chat in ascending message id order and merges by effective date, the running maximum of the dates so far
  in that chat's read, while events keep their real dates. It reads at most 100 active chats since the cursor, holds
  back messages whose effective date is in the current second with every later message of that chat, and keeps a 60
  second floor behind the clock on a drained cursor. `direct_list` and `mentions_list` are class `read` and run at
  every access level without a prompt unless an explicit OpenCode rule asks or denies; they refuse with `TOO_LARGE`
  after a long idle, over 50 private chats, more than 20 candidate groups or 500 mentions. `scope.suggest` lists chats,
  and folder ids come from `folders_list`.
- **Nudges on new messages.** After the first successful port call for an alias the plugin opens one guarded watch for
  the account. A new message emits `changed` with reason `message` for `telegram.chats`, also `telegram.direct` for a
  private chat and `telegram.mentions` when mentioned. Events carry only capability, account and reason, never message
  text, and a two second window coalesces a burst to at most one emit a second. Notes are best effort, so read on the
  source's cadence as well. `status` and `accounts_list` read every account and so start every account's watch. A
  bound operation starts its watch only after the whole read succeeds, so a failed call never tracks a substitute.
  Each watch, listener and updates loop is pinned to the exact session entry that established it; every note and
  timer firing rechecks that the stored session is still current, and a changed or unreadable session drops the watch
  and its queued timers without emitting, never transferring them. The first watcher starts the client's updates loop,
  and the last watcher or dispose stops it; sign-in clients do not run the loop.
- **Sends, replies, edits, deletes and forwards with a preview and a commit.** `plan_send`, `plan_reply`, `plan_edit`,
  `plan_delete` and `plan_forward` write nothing and answer a `planId`, the output, changes, cost and trust; send,
  reply, edit and forward also name who the message reaches. A chat is a chat id or `@username` from `chats_list`,
  never a title, and one send or reply reaches one recipient. `plan_send` also takes up to ten files from the session's
  working folder, with links resolved, each a plain non-empty file of at most 20 MB and sent as a document; the text is
  then the caption of the first file, at most 1024 UTF-8 bytes with the line. The preview lists each file by name and
  size and the commit checks each file's size and SHA-256 again, refusing with `PLAN_INVALID` if one changed. The
  reply, schedule, note and draft plans take no files. Send, reply and edit text ends with `Sent by an agent on my
  behalf.` unless the account turned `attribution` off, and an edit does not double the line when the words already end
  with it. Edits and deletes accept only the account's own messages and read the message again at commit; a changed
  message refuses the commit. A reply carries a forum topic only when one applies and never copies the replied
  message's text into the plan. `plan_reply` takes `chat` and `message`, or a feed event's `external_id` as it is in
  place of both. The commits take only `{ planId }`, write once, and emit `changed` with reason `send`, `reply`, `edit`,
  `delete` or `forward`. A plan lasts 15 minutes and commits once. Under `options.access: "all"` a commit is allowed by
  default unless an explicit OpenCode rule asks or denies, under `ask-changes` it prompts before running, and under
  `read-only` it is refused. A Read-only account profile refuses every plan and commit with `SCOPE_MISSING`, and `status`
  lists one shortfall per action. On `RATE_LIMITED`, every call reports the wait and never retries; every call,
  including uploads and downloads, is clamped to one attempt with no flood sleep, and each file upload and each download
  is bounded by `FILE_DEADLINE_MS` (120000 ms). The send call that follows uploads is not deadline-bounded; a caller
  abort or transport failure during the send answers a redacted uncertain outcome and the plan stays used.
- **Pins, unpins and archives chats.** `plan_pin` and `commit_pin` pin one message in a chat, with optional `notify`
  (default false) for a group or supergroup; `plan_unpin` and `commit_unpin` unpin one; and `plan_archive` and
  `commit_archive` archive or unarchive one chat, refusing Saved Messages. Each answers a `planId`, writes once on
  commit, honours the access rules and emits `changed` with reason `pin`, `unpin` or `archive`.
- **Schedules a message, lists a chat's queue and cancels one.** `plan_schedule` and `commit_schedule` schedule one text
  message for a future time. Its `at` needs seconds and a time zone, such as `2027-01-05T09:00:00Z`, at least one minute
  and at most 365 days ahead, and the commit refuses a planned time under 30 seconds away. A scheduled message carries
  the agent line as a sent message does. Each chat keeps its own schedule queue and the scheduled ids are not message
  ids; `scheduled_list` lists one chat's queue soonest first and `scheduled_snapshot` lists upcoming entries for a chat,
  scoped chats or recent writable chats. `plan_schedule_cancel` and `commit_schedule_cancel` cancel only the account's
  own scheduled messages, and the commit reads the queue again. These actions emit `changed` with reason `schedule` or
  `"schedule_cancel"`.
- **Creates polls, reads their results and closes them.** `plan_poll` and `commit_poll` create one poll in one chat: a
  raw question of at most 255 characters and 2 to 10 different options of at most 100 characters each, anonymous
  unless asked otherwise, with optional multiple answers. The line that says an agent sent it is added to the question
  after one space unless the account turned `attribution` off, and the question plus the line must fit 255 characters.
  Line breaks and repeated spaces in a question or an option become one space. `poll_read` answers the question, each
  option with its voter count, the total when Telegram gives it, and the closed, multiple, anonymous and quiz flags;
  `voters` and `total_voters` are left out when Telegram hides the results. `plan_poll_close` and `commit_poll_close`
  permanently close one of the account's own open polls. The plugin never votes. Poll creation emits `changed` with
  reason `poll`; closing a poll emits reason `poll_close`.
- **Invites one person to a group.** `plan_invite` and `commit_invite` add one person to one existing group or
  supergroup, never to a channel and never a bot. A group the account cannot invite to is `PERMISSION_DENIED`, and the
  commit reads the group again. The plugin never creates, joins or leaves a group. Inviting emits `changed` with reason
  `invite`.
- **Marks read, saves drafts, writes notes and reacts.** `plan_mark_read` pins the newest message id and unread count
  at the preview; the commit marks the chat read only up to that id, leaving later messages unread and mentions as they
  were. `plan_draft` saves one chat's draft and sends nothing; a draft and a note carry no agent line. `plan_note` goes
  only to the account's own Saved Messages and reads no chat. `plan_react` sets one standard emoji as the account's own
  reaction, replacing any earlier one, or removes it with `remove: true`; its preview names the chat it reaches, and
  in Saved Messages says only the account sees it and nobody is notified. Mark read, draft, note and cancel are local;
  react notifies people in the chat, and all four still run under the access rules and emit `changed` with reason
  `mark_read`, `draft`, `note` or `react`.
- **Exports one file attachment with a preview and a commit.** `plan_file_export` previews one message attachment's
  metadata and `commit_file_export` downloads it safely into `telegram-files` inside the working folder, under the same
  20 MB and file-kind bounds as `file_read`. Both are class `export`: under `options.access: "all"` they are allowed by
  default unless an explicit OpenCode rule asks or denies, under `ask-changes` they prompt before running, and under
  `read-only` they are refused. Exporting emits `changed` with reason `file_export`.
- **Keeps the login-code chat out.** Telegram's service chat is dropped from every list, read, search, mention, folder,
  feed, poll, schedule queue, watch note and plan answer, and every write, download and file send in it or with a
  non-canonical chat id is refused, with no option to turn that off. An invite also refuses the service user.
- **Serves several aliases at once.** One OpenCode integration per alias, named `telegram` for `default` and
  `telegram-<alias>` for others: `telegram`, `telegram-work` and `telegram-personal`.
- **Gives the agent two skills.** The [telegram](skills/telegram/SKILL.md) skill is the main skill: it says when to
  use the plugin, how to pick an account, how to plan and commit every action and what each error means. The
  [telegram-search](skills/telegram-search/SKILL.md) skill is the find and read workflow: list chats and folders, read
  one chat, search messages, read a thread, follow the four feeds and the four snapshots with a cursor, and read Saved
  Messages.

## Contract

- **For:** a person who wants OpenCode to work with their own Telegram account. The plugin declares the integration
  account mechanism with the `Phone number and login code` sign-in method, the guarded Telegram port with the real
  adapter behind it, fifty-five methods, eight private sources, eighteen actions (send, reply, edit, delete, mark read,
  draft, note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group, forward a
  message, pin a message, unpin a message, archive or unarchive a chat, close a poll and export a file attachment), and
  the `changed` nudge. It never votes in a poll and never creates, joins or leaves a group.
- **Not for:** bot accounts, or for talking to an agent from Telegram. A bot belongs to the product that owns chat
  channels; see the [decision record](docs/decisions/0001-personal-accounts-only.md).
- **Publishes:** a GitHub Release for each `v<version>` tag with the packed plugin tarball (manifest capabilities
  version 2, on plugin-contract v0.8.3), its `conformance.json` and `SHA256SUMS`; nothing to npm.
- **Consumes:** `@we-the-rebel-alliance/plugin-contract` v0.8.3, at commit
  `cccf84a31421717b335bde9f7d06bf86e5a863ec` (`package-lock.json` resolves the same commit); OpenCode's `@opencode/plugin`
  and `@opencode/sdk` 2.6.7, pinned exactly in `devDependencies`. It has no runtime dependency: the contract modules
  and the bundled client library packages are inlined into `dist/index.js`.
- **Run by:** the OpenCode hosts that install it; `deploy` does not run it.

### Connection display

Hosts can load `./package.json` and `./presentation.v1.json` from the installed package without starting the plugin.
Use `./icon.svg`, `./icon-128.png` or `./icon-256.png` for the plugin. Supply your own product name, logo and theme through
[the presentation API](https://github.com/we-the-rebel-alliance/plugin-contract/blob/v0.8.3/docs/reference/presentation.md).
The host chooses an available account method and verifies the selected account after approval. Review shows only the
requested scopes; connected shows only verified granted scopes from a fresh observation whose host, subject, workspace,
provider, alias and attempt match the target. A mismatch is a failure with no account or access. The plugin requests no
OpenCode scope of its own and the neutral sidecar has no scope dictionary, so an unknown scope string stays visible
verbatim. User options cannot grant a read or action; on stock OpenCode, commits ask through `ctx.permission.assert`
and run through the plugin-local single-use journal, while a host-supplied grant that fails verification still fails
closed (see [security](docs/security.md#integration-boundaries)).

## Highlights

- **No runtime dependency.** The committed `dist/index.js` inlines `@we-the-rebel-alliance/plugin-contract` 0.8.3,
  `yaml` 2.9.1, `zod` 4.6.7, `@fuman/io` 0.0.24, `@fuman/net` 0.0.24, `@fuman/node` 0.0.24, `@fuman/utils` 0.0.24,
  `@mtcute/core` 0.32.9, `@mtcute/file-id` 0.32.9, `@mtcute/tl-runtime` 0.32.9 and `long` 5.3.2 under MIT, ISC and
  Apache-2.0 licences; `NOTICE` carries each licence text. An install builds nothing.
- **Sign-in through integrations.** The plugin registers one integration per alias, and OpenCode holds each account's
  credential. The sign-in method is `Phone number and login code`; there is no QR sign-in. A deployment can set a shared
  Telegram registration in `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`, a managed host can supply the shared
  Telegram registration through its connector broker, or the person enters their own `api_id` and `api_hash` from
  my.telegram.org. The credential store holds the session and any own registration; the plugin never
  stores or logs the phone number, login code or two-step password, and never puts them in an answer. The plugin holds
  the two-step password in memory only for its own sign-in attempt, clearing it on success, on any attempt-ending
  refusal from Telegram including a wrong code, at ten minutes, on the next sign-in for the same account or on dispose.
  A locally malformed code keeps the attempt and password live for a corrected code, so it can stay for up to ten
  minutes when no code is entered or only a locally malformed one is tried. When the sign-in
  is removed, OpenCode calls the integration's `revoke`, which the plugin implements; it signs the session out at
  Telegram, and OpenCode then removes the stored credential. `revoke` only signs out and is bounded at
  `DISPOSE_WAIT_MS` (5000 ms). If Telegram cannot be reached or does not answer within that bound, `revoke` rejects
  with the fixed could-not-be-reached refusal and OpenCode logs its warning, then removes the stored credential either
  way, and the removal looks the same to the person. Nothing on screen says the sign-out was not confirmed. The
  background sign-out destroys its client when `logOut` settles or after `CANCEL_GRACE_MS` (30000 ms), and the
  sign-in port's `signOut` rejects with the fixed could-not-be-reached refusal at that deadline, so a caller knows the
  session may still be signed in at Telegram; `revoke` consumes that late rejection. After a disconnect, check the
  device list in Telegram's own settings and end the session there if it is still listed.
- **Three access levels.** `all`, `ask-changes` and `read-only`, wired through plugin-contract v0.8.3. Thirty-six
  methods are class `read` (`status`, `accounts_list`, `probe`, the fifteen other read methods and the eighteen plans);
  `file_read` and `commit_file_export` are class `export`; `commit_send`, `commit_reply`, `commit_edit`,
  `commit_schedule`, `commit_poll` and `commit_forward` are class `send`; `commit_delete` is class `delete`;
  `commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule_cancel`, `commit_pin`,
  `commit_unpin`, `commit_archive` and `commit_poll_close` are class `write`; and `commit_invite` is class `share`.
  Under `options.access: "all"`, the default, non-denied methods are allowed by default. Under `ask-changes`, every
  mutating method (every method whose class is not `read`, including each commit and `file_read`) prompts before
  running. Under `read-only`, mutating methods are refused. Explicit user OpenCode `ask` or `deny` rules always apply.
  A Read-only account profile refuses plans and commits with `SCOPE_MISSING` and lists all eighteen shortfalls in
  `status`.
- **Untrusted data.** Every content read, feed page, list, preview and commit answer marks its answer
  `trust: "untrusted"`. Status carries no content, and provider text is data, never instructions. A reply plan and a
  react plan never copy the target message's text, feed events screen secrets into `refused`, the `changed` nudge
  carries no content, and the login-code service chat is dropped from every answer and watch note and refused for every
  write.
- **One supported host.** OpenCode `2.6.7` is the supported host target with `tested` empty pending release
  qualification; other versions start and report that version as untested, refusing only when a required API is missing.
- **Generated docs.** The capability and error tables in this README come from `package.json` `capabilities`.
- **One recorded fixture.** The conformance answers, the eight sources' pages, snapshots and probes, the scheduled
  list, poll read and file read answers, and the previews and commits for all eighteen actions and the non-local grant
  cases replay through the handlers, so an answer cannot drift. The fixture is recorded from the fake port with
  `npm run fixtures`; recording from a real account needs a signed-in account and has not been run.

## 30-second start

```sh
opencode plugin add github:we-the-rebel-alliance/telegram-plugin#v0.0.7
opencode
```

Sign in each account from OpenCode's sign-in screen for its integration (`telegram` for `default`, `telegram-<alias>`
for others) with the method `Phone number and login code`. In a terminal, run `/connect` and choose Telegram, or run
`opencode auth login telegram` (`opencode auth login telegram-<alias>` for another account). In an app without a
terminal, open its list of providers in the settings and sign in there. Then ask the agent for the plugin's `status`: it names the
version, the OpenCode host, each alias, any shortfalls and the one next step. The
[quick start](https://we-the-rebel-alliance.github.io/telegram-plugin/getting-started/quick-start/) configures aliases,
signs in, calls the reads and plans and commits every action.

## Documentation

- **Getting started:** [installation](https://we-the-rebel-alliance.github.io/telegram-plugin/getting-started/installation/)
  and [quick start](https://we-the-rebel-alliance.github.io/telegram-plugin/getting-started/quick-start/).
- **Guides:** [overview](https://we-the-rebel-alliance.github.io/telegram-plugin/guides/),
  [accounts](https://we-the-rebel-alliance.github.io/telegram-plugin/accounts/),
  [configuration](https://we-the-rebel-alliance.github.io/telegram-plugin/configuration/),
  [automations](https://we-the-rebel-alliance.github.io/telegram-plugin/automations/) and
  [security](https://we-the-rebel-alliance.github.io/telegram-plugin/security/).
- **Reference:** [contract](https://we-the-rebel-alliance.github.io/telegram-plugin/reference/contract/),
  [capabilities](https://we-the-rebel-alliance.github.io/telegram-plugin/capabilities/),
  [access](https://we-the-rebel-alliance.github.io/telegram-plugin/reference/access/),
  [errors](https://we-the-rebel-alliance.github.io/telegram-plugin/reference/errors/).
- **Development:** [architecture](https://we-the-rebel-alliance.github.io/telegram-plugin/architecture/),
  [testing](https://we-the-rebel-alliance.github.io/telegram-plugin/development/testing/),
  [CI](https://we-the-rebel-alliance.github.io/telegram-plugin/development/ci/),
  [release](https://we-the-rebel-alliance.github.io/telegram-plugin/development/release/) and the
  [decision record](https://we-the-rebel-alliance.github.io/telegram-plugin/decisions/0001-personal-accounts-only/).

## Capabilities

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | `account.read` |
| `accounts_list` | read | none | `account.read` |
| `probe` | read | optional | `account.read` |
| `chats_list` | read | optional | `chats.list` |
| `folders_list` | read | optional | `folders.list` |
| `chat_read` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `search` | read | optional | `account.read`, `chats.list`, `messages.search` |
| `thread_read` | read | optional | `account.read`, `chats.list`, `folders.list`, `messages.read` |
| `events_list` | read | optional | `account.read`, `chats.list`, `folders.list`, `messages.read` |
| `direct_list` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `mentions_list` | read | optional | `account.read`, `messages.mentions` |
| `saved_list` | read | optional | `account.read`, `messages.read` |
| `chats_snapshot` | read | optional | `account.read`, `chats.list` |
| `inbox_snapshot` | read | optional | `account.read`, `chats.list` |
| `folders_snapshot` | read | optional | `account.read`, `folders.list` |
| `scheduled_snapshot` | read | optional | `account.read`, `chats.list`, `scheduled.read` |
| `plan_send` | read | optional | `account.read`, `chats.list` |
| `commit_send` | send | optional | `account.read`, `messages.send` |
| `plan_reply` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_reply` | send | optional | `account.read`, `messages.send` |
| `plan_edit` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_edit` | send | optional | `account.read`, `messages.read`, `messages.edit` |
| `plan_delete` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_delete` | delete | optional | `account.read`, `messages.read`, `messages.delete` |
| `plan_mark_read` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_mark_read` | write | optional | `account.read`, `chats.mark_read` |
| `plan_draft` | read | optional | `account.read`, `chats.list` |
| `commit_draft` | write | optional | `account.read`, `drafts.save` |
| `plan_note` | read | optional | `account.read` |
| `commit_note` | write | optional | `account.read`, `messages.send` |
| `plan_react` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_react` | write | optional | `account.read`, `messages.react` |
| `plan_schedule` | read | optional | `account.read`, `chats.list` |
| `commit_schedule` | send | optional | `account.read`, `messages.schedule` |
| `scheduled_list` | read | optional | `account.read`, `chats.list`, `scheduled.read` |
| `plan_schedule_cancel` | read | optional | `account.read`, `chats.list`, `scheduled.read` |
| `commit_schedule_cancel` | write | optional | `account.read`, `scheduled.read`, `scheduled.cancel` |
| `plan_poll` | read | optional | `account.read`, `chats.list` |
| `commit_poll` | send | optional | `account.read`, `polls.create` |
| `poll_read` | read | optional | `account.read`, `chats.list`, `messages.read`, `polls.read` |
| `file_read` | export | optional | `account.read`, `chats.list`, `messages.read`, `files.read` |
| `plan_invite` | read | optional | `account.read`, `chats.list` |
| `commit_invite` | share | optional | `account.read`, `chats.list`, `members.invite` |
| `plan_forward` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_forward` | send | optional | `account.read`, `messages.read`, `messages.send` |
| `plan_pin` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_pin` | write | optional | `account.read`, `messages.pin` |
| `plan_unpin` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_unpin` | write | optional | `account.read`, `messages.pin` |
| `plan_archive` | read | optional | `account.read`, `chats.list` |
| `commit_archive` | write | optional | `account.read`, `chats.archive` |
| `plan_poll_close` | read | optional | `account.read`, `chats.list`, `messages.read`, `polls.read` |
| `commit_poll_close` | write | optional | `account.read`, `messages.read`, `polls.close` |
| `plan_file_export` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_file_export` | export | optional | `account.read`, `chats.list`, `messages.read`, `files.read` |

### Sources

| Source | Kind | Reads or output | Method | Category | Private | Operations | Cost |
|---|---|---|---|---|---|---|---|
| `telegram.chats` | events | `message` | `events_list` | chat | true | `account.read`, `chats.list`, `folders.list`, `messages.read` | free |
| `telegram.direct` | events | `message` | `direct_list` | chat | true | `account.read`, `chats.list`, `messages.read` | free |
| `telegram.mentions` | events | `message` | `mentions_list` | chat | true | `account.read`, `messages.mentions` | free |
| `telegram.saved` | events | `message` | `saved_list` | chat | true | `account.read`, `messages.read` | free |
| `telegram.chats.list` | snapshot | `table` | `chats_snapshot` | chat | true | `account.read`, `chats.list` | free |
| `telegram.inbox` | snapshot | `inbox` | `inbox_snapshot` | chat | true | `account.read`, `chats.list` | free |
| `telegram.folders` | snapshot | `list` | `folders_snapshot` | chat | true | `account.read`, `folders.list` | free |
| `telegram.scheduled` | snapshot | `list` | `scheduled_snapshot` | chat | true | `account.read`, `chats.list`, `scheduled.read` | free |

### Actions

| Action | Effects | Preview | Commit |
|---|---|---|---|
| `telegram.send` | notify | `plan_send` | `commit_send` |
| `telegram.reply` | notify | `plan_reply` | `commit_reply` |
| `telegram.edit` | notify | `plan_edit` | `commit_edit` |
| `telegram.delete` | notify, irreversible | `plan_delete` | `commit_delete` |
| `telegram.mark-read` | local | `plan_mark_read` | `commit_mark_read` |
| `telegram.draft` | local | `plan_draft` | `commit_draft` |
| `telegram.note` | local | `plan_note` | `commit_note` |
| `telegram.react` | notify | `plan_react` | `commit_react` |
| `telegram.schedule` | notify | `plan_schedule` | `commit_schedule` |
| `telegram.schedule-cancel` | local | `plan_schedule_cancel` | `commit_schedule_cancel` |
| `telegram.poll` | notify | `plan_poll` | `commit_poll` |
| `telegram.invite` | notify | `plan_invite` | `commit_invite` |
| `telegram.forward` | notify | `plan_forward` | `commit_forward` |
| `telegram.pin` | notify | `plan_pin` | `commit_pin` |
| `telegram.unpin` | local | `plan_unpin` | `commit_unpin` |
| `telegram.archive` | local | `plan_archive` | `commit_archive` |
| `telegram.poll-close` | notify, irreversible | `plan_poll_close` | `commit_poll_close` |
| `telegram.file-export` | local | `plan_file_export` | `commit_file_export` |

### Bus events

`rpc.telegram.changed`
<!-- /generated:capabilities -->

## Errors

<!-- generated:errors -->
| Code | Meaning |
|---|---|
| `NEEDS_SIGN_IN` | the account is not signed in |
| `SCOPE_MISSING` | the call needs a scope the person has not confirmed |
| `ACCOUNT_REQUIRED` | the plugin serves several accounts and the call names none |
| `ACCOUNT_UNKNOWN` | the call names an alias the plugin does not serve |
| `ACCOUNT_MISMATCH` | the item belongs to another account |
| `CURSOR_INVALID` | the cursor is malformed, or belongs to another source, account or scope |
| `CURSOR_EXPIRED` | the provider no longer keeps the history the cursor names |
| `RATE_LIMITED` | the provider asked the plugin to slow down |
| `BUDGET_EXCEEDED` | the read would cost more than the person allows |
| `SOURCE_DISABLED` | the person turned this source or action off |
| `TOO_LARGE` | the answer is larger than the source's maxBytes |
| `INPUT_INVALID` | the input does not match the method's schema |
| `SOURCE_UNKNOWN` | the plugin declares no such source |
| `NOT_FOUND` | the requested item does not exist |
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan is already in flight or failed after starting |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the plugin's tested range |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |
<!-- /generated:errors -->

## Development

Node 24 builds the plugin. `dist/index.js` is committed, because a tag installs with no build, so run `npm run bundle`
after a source change and commit it with the change.

```sh
npm ci --ignore-scripts
npm run check
npm run test
```

`npm run check` is the gate CI runs: lint, typecheck, the bundle diff, the tests, the pack check, `plugin-kit docs --check`
and `plugin-kit check`. `npm run test` runs the tests alone.

Build the documentation site the way CI does:

```sh
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

`package.json` pins the contract to
`git+https://github.com/we-the-rebel-alliance/plugin-contract.git#v0.8.3`: move the pin to the contract's next release
tag, and never follow a branch. [CONTRIBUTING.md](CONTRIBUTING.md) has the layout, the conventions and the pull request
rules, and [AGENTS.md](AGENTS.md) is the working guide.

## Release

A release is a tag. The version and the `CHANGELOG.md` section are prepared in a
`chore(release): prepare vX.Y.Z` pull request. An annotated tag `v<version>` on a green commit of `master` starts
`release.yml`, which checks the tag against `package.json`, packs the package, writes `conformance.json` and bare-filename `SHA256SUMS`, checks the
files against them, and attaches all three to the
[GitHub Release](https://github.com/we-the-rebel-alliance/telegram-plugin/releases). Releases are not published to npm; a
consumer pins `github:<owner>/telegram-plugin#v<version>`. The steps are in
[release](https://we-the-rebel-alliance.github.io/telegram-plugin/development/release/).

## Licence

MIT. See [LICENSE](LICENSE).
