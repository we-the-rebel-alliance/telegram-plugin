# Telegram

<!-- header:start -->
<!-- header:meta {"title":"Telegram","tagline_1":"Your own Telegram account in OpenCode.","tagline_2":"Personal accounts only, every change confirmed.","strip":"plugin-contract \u00b7 personal accounts \u00b7 integration accounts \u00b7 plain-data port","licence":"MIT","lang":"TypeScript","has_release":false} -->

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
   Personal accounts only, every change confirmed.
```

<div align="center">

**Your own Telegram account in OpenCode. Personal accounts only, every change confirmed.**
plugin-contract · personal accounts · integration accounts · plain-data port

[Docs](https://we-the-rebel-alliance.github.io/telegram-plugin/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/telegram-plugin/security/policy)

</div>

<!-- header:end -->

Telegram is a conforming OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract)
v0.6.0, in skeleton form. It works with a person's own Telegram account: it declares accounts through one OpenCode
integration per alias and answers twelve reads: `status`, `accounts_list`, `probe`, `chats_list`, `folders_list`,
`chat_read`, `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list` and `scheduled_list`. It also
declares ten actions, each previewed and then committed: send, reply, edit, delete, mark read, draft, note, react,
schedule and cancel a scheduled message, with
`plan_send` and `commit_send`, `plan_reply` and `commit_reply`, `plan_edit` and `commit_edit`, `plan_delete` and
`commit_delete`, `plan_mark_read` and `commit_mark_read`, `plan_draft` and `commit_draft`, `plan_note` and
`commit_note`, `plan_react` and `commit_react`, `plan_schedule` and `commit_schedule`, and `plan_schedule_cancel` and
`commit_schedule_cancel`. Every handler asks the plain-data Telegram port in `src/provider/`,
wrapped by the login-code guard. The tests and the conformance fixture use a deterministic fake port with two synthetic
accounts, so they make no network call. Sign-in arrives with a later change, so until then every account reports
`needs_sign_in`. The plugin declares three private events sources, `telegram.chats`, `telegram.direct` and
`telegram.mentions`, the `changed` event and the ten actions. `events_list` reads confirmed chats or folders at each
call, the watch emits content-free `changed` nudges, and `direct_list` and `mentions_list` declare `effect: "deny"`
until a rule allows them.

The plugin serves personal accounts only. It has no bot accounts and it is not for talking to an agent from Telegram;
see the [decision record](docs/decisions/0001-personal-accounts-only.md).

## What it does

- **Says what is running.** `status` reports the plugin's version, the OpenCode host, every alias with its integration
  id, state and owner, and the one next step.
- **Lists signed-in accounts.** `accounts_list` names each signed-in alias in the options' order, with its Telegram user
  id, name and username, and marks the answer `trust: "untrusted"`. Aliases without a session are left out; `status`
  reports their state.
- **Identifies an account.** `probe` reads one alias's owner from the Telegram port and reads no content. It marks the
  answer `trust: "untrusted"`.
- **Lists chats and folders.** `chats_list` lists the account's chats by recency with unread and mention counts, and
  `folders_list` lists its folders. Both mark the answer `trust: "untrusted"`.
- **Reads one chat and searches messages.** `chat_read` reads one chat's messages newest first and `search` searches
  one chat or every chat. Chats match by id, `@username`, `me` or title; an ambiguous title returns the candidates.
  Reads never mark anything read, and files appear as metadata only in message reads.
- **Reads threads and feeds as pages.** `thread_read` reads a reply thread, forum topic, channel post's comments or
  reply chain whole, oldest first. It refuses a thread whole when it is over 65,536 bytes or over 500 replies, whichever
  comes first. `events_list` lists the messages of confirmed chats or folders after a cursor, with folder membership
  resolved at each call; confirming a channel does not confirm its linked discussion group. `direct_list` lists the
  private chats both ways with own messages marked `self: true`, and `mentions_list` lists the mentions of the signed-in
  user. Feed events carry files as `file:<kind>` labels only, screen secrets into `refused`, and bind their cursors to
  the plugin, source, account and scope. A folder scope reads each chat in ascending message id order and merges by
  effective date, the running maximum of the dates so far in that chat's read, while events keep their real dates. It
  reads at most 100 active chats since the cursor, holds back messages whose effective date is in the current second
  with every later message of that chat, and keeps a 60 second floor behind the clock on a drained cursor. `direct_list`
  and `mentions_list` stay denied until a rule allows them and refuse with `TOO_LARGE` after a long idle, over 50
  private chats or 500 mentions. `scope.suggest` lists chats, and folder ids come from `folders_list`.
- **Nudges on new messages.** After the first successful port call for an alias the plugin opens one guarded watch for
  the account. A new message emits `changed` with reason `message` for `telegram.chats`, also `telegram.direct` for a
  private chat and `telegram.mentions` when mentioned. Events carry only capability, account and reason, never message
  text, and a two second window coalesces a burst to at most one emit a second. Notes are best effort, so read on the
  source's cadence as well. `status` and `accounts_list` read every account and so start every account's watch, and a
  watch is not restarted after a session ends, which belongs with sign-in.
- **Sends, replies, edits and deletes with a preview and a commit.** `plan_send`, `plan_reply`, `plan_edit` and
  `plan_delete` write nothing and answer a `planId`, the output, changes, cost and trust; send, reply and edit also name
  who the message reaches. A chat is a chat id or `@username` from `chats_list`, never a title, and one send or reply
  reaches one recipient. Send, reply and edit text ends with `Sent by an agent on my behalf.` unless the account
  turned `attribution` off, and an edit does not double the line when the words already end with it. Edits and deletes
  accept only the account's own messages and read the message again at commit; a changed message refuses the commit.
  A reply carries a forum topic only when one applies and never copies the replied message's text into the plan. The
  commits take only `{ planId }`, ask at every access level, write once, and emit `changed` with reason `send`, `reply`,
  `edit` or `delete`. A plan lasts 15 minutes and commits once. A Read-only account refuses every plan and commit, and
  `status` lists one shortfall per action. On `RATE_LIMITED`, the plugin reports the wait and never retries.
- **Marks read, saves drafts, writes notes and reacts.** `plan_mark_read` pins the newest message id and unread count
  at the preview; the commit marks the chat read only up to that id, leaving later messages unread and mentions as they
  were. `plan_draft` saves one chat's draft and sends nothing; a draft and a note carry no agent line. `plan_note` goes
  only to the account's own Saved Messages and reads no chat. `plan_react` sets one standard emoji as the account's own
  reaction, replacing any earlier one, or removes it with `remove: true`. These four actions are local, still ask at
  every access level, and emit `changed` with reason `mark_read`, `draft`, `note` or `react`.
- **Keeps the login-code chat out.** Telegram's service chat is dropped from every list, read, search, mention, folder,
  feed, watch note and plan answer, and every write in it is refused, with no option to turn that off.
- **Serves several aliases at once.** One OpenCode integration per alias, named `telegram` for `default` and
  `telegram-<alias>` for others: `telegram`, `telegram-work` and `telegram-personal`.
- **Gives the agent one skill.** The `telegram` skill says when to use the plugin, how to pick an account, how to plan
  and commit every action and what each error means.

## Contract

- **For:** a person who wants OpenCode to work with their own Telegram account. This skeleton declares the account
  mechanism, the guarded Telegram port, twelve reads, three private events sources, ten actions, send, reply, edit,
  delete, mark read, draft, note, react, schedule and cancel a scheduled message, and the `changed` nudge; sign-in arrives with a later change.
- **Not for:** bot accounts, or for talking to an agent from Telegram. A bot belongs to the product that owns chat
  channels; see the [decision record](docs/decisions/0001-personal-accounts-only.md).
- **Publishes:** a GitHub Release for each `v<version>` tag with the packed plugin tarball (manifest capabilities
  version 1, on plugin-contract v0), its `conformance.json` and `SHA256SUMS`; nothing to npm.
- **Consumes:** `@we-the-rebel-alliance/plugin-contract` v0.6.0, pinned in `package-lock.json` at commit
  `b3af392c48abf670a85706b13230af0db119d63e`; OpenCode's `@opencode/plugin` and `@opencode/sdk` 2.5.1, pinned exactly
  in `devDependencies`. It has no runtime dependency: the contract modules are bundled into `dist/index.js`.
- **Run by:** the OpenCode hosts that install it; `deploy` does not run it.

## Highlights

- **No runtime dependency.** The contract is bundled into the committed `dist/index.js`, so an install builds nothing.
- **No Telegram library yet.** The port is plain data, so the plugin and its tests depend on no Telegram client and no
  network. The real adapter and its library arrive with the sign-in change.
- **Accounts through integrations.** OpenCode holds each account's credential; the plugin registers one integration per
  alias, with no auth method until sign-in arrives.
- **Three access levels.** `all`, `ask-changes` and `read-only`, wired through the contract. Twelve reads and the ten
  plans are reads; `commit_send`, `commit_reply`, `commit_edit` and `commit_schedule` are sends, `commit_delete` is a
  delete, and `commit_mark_read`, `commit_draft`, `commit_note`, `commit_react` and `commit_schedule_cancel` are writes,
  all with `effect: "ask"`, so every
  commit asks at every access level and `read-only` refuses it. A Read-only account profile refuses writes with
  `SCOPE_MISSING` and lists all ten shortfalls in `status`. `direct_list` and `mentions_list` declare
  `effect: "deny"` until a rule allows them.
- **Untrusted data.** Every content read, feed page, list, preview and commit answer marks its answer
  `trust: "untrusted"`. Status carries no content, and provider text is data, never instructions. A reply plan and a
  react plan never copy the target message's text, feed events screen secrets into `refused`, the `changed` nudge
  carries no content, and the login-code service chat is dropped from every answer and watch note and refused for every
  write.
- **A tested host range.** `>=2.4.5 <2.6.0`, tested on 2.5.1 and checked before anything registers, with
  `HOST_UNTESTED` outside it.
- **Generated docs.** The capability and error tables in this README come from `package.json` `capabilities`.
- **One recorded fixture.** The conformance answers, the three sources' pages, probes, detail and suggest answers, the
  previews and commits for all ten actions and the non-local grant cases replay through the handlers, so an answer
  cannot drift.

## 30-second start

```sh
opencode plugin add github:we-the-rebel-alliance/telegram-plugin
opencode
```

On first use, ask the agent for the plugin's `status`: it names the version, the OpenCode host, each alias, any
shortfalls and the one next step. Sign-in arrives with a later change. The
[quick start](https://we-the-rebel-alliance.github.io/telegram-plugin/getting-started/quick-start/) configures aliases,
calls the reads and plans and commits every action.

## Documentation

- **Getting started:** [installation](https://we-the-rebel-alliance.github.io/telegram-plugin/getting-started/installation/)
  and [quick start](https://we-the-rebel-alliance.github.io/telegram-plugin/getting-started/quick-start/).
- **Reference:** [contract](https://we-the-rebel-alliance.github.io/telegram-plugin/reference/contract/),
  [capabilities](https://we-the-rebel-alliance.github.io/telegram-plugin/capabilities/),
  [configuration](https://we-the-rebel-alliance.github.io/telegram-plugin/configuration/),
  [accounts](https://we-the-rebel-alliance.github.io/telegram-plugin/accounts/),
  [automations](https://we-the-rebel-alliance.github.io/telegram-plugin/automations/),
  [access](https://we-the-rebel-alliance.github.io/telegram-plugin/reference/access/),
  [errors](https://we-the-rebel-alliance.github.io/telegram-plugin/reference/errors/),
  [security](https://we-the-rebel-alliance.github.io/telegram-plugin/security/) and the
  [decision record](https://we-the-rebel-alliance.github.io/telegram-plugin/decisions/0001-personal-accounts-only/).
- **Development:** [architecture](https://we-the-rebel-alliance.github.io/telegram-plugin/architecture/),
  [testing](https://we-the-rebel-alliance.github.io/telegram-plugin/development/testing/),
  [CI](https://we-the-rebel-alliance.github.io/telegram-plugin/development/ci/) and
  [release](https://we-the-rebel-alliance.github.io/telegram-plugin/development/release/).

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

### Sources

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|
| `telegram.chats` | events | `message` | `events_list` | free |
| `telegram.direct` | events | `message` | `direct_list` | free |
| `telegram.mentions` | events | `message` | `mentions_list` | free |

### Actions

| Action | Effect | Preview | Commit |
|---|---|---|---|
| `telegram.send` | notify | `plan_send` | `commit_send` |
| `telegram.reply` | notify | `plan_reply` | `commit_reply` |
| `telegram.edit` | notify | `plan_edit` | `commit_edit` |
| `telegram.delete` | irreversible | `plan_delete` | `commit_delete` |
| `telegram.mark-read` | local | `plan_mark_read` | `commit_mark_read` |
| `telegram.draft` | local | `plan_draft` | `commit_draft` |
| `telegram.note` | local | `plan_note` | `commit_note` |
| `telegram.react` | local | `plan_react` | `commit_react` |
| `telegram.schedule` | notify | `plan_schedule` | `commit_schedule` |
| `telegram.schedule-cancel` | local | `plan_schedule_cancel` | `commit_schedule_cancel` |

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
`git+https://github.com/we-the-rebel-alliance/plugin-contract.git#v0.6.0`: move the pin to the contract's next release
tag, and never follow a branch. [CONTRIBUTING.md](CONTRIBUTING.md) has the layout, the conventions and the pull request
rules, and [AGENTS.md](AGENTS.md) is the working guide.

## Release

A release is a tag. The version and the `CHANGELOG.md` section are prepared in a
`chore(release): prepare vX.Y.Z` pull request. The lead runs `npx plugin-kit release <version>` on a `master` commit that
CI passed, which runs the checks and cuts the tag locally, and the owner pushes the tag. `release.yml` then checks the
tag against `package.json`, packs the package, writes `conformance.json` and bare-filename `SHA256SUMS`, checks the
files against them, and attaches all three to the
[GitHub Release](https://github.com/we-the-rebel-alliance/telegram-plugin/releases). Releases are not published to npm; a
consumer pins `github:<owner>/telegram-plugin#v<version>`. The steps are in
[release](https://we-the-rebel-alliance.github.io/telegram-plugin/development/release/).

## Licence

MIT. See [LICENSE](LICENSE).
