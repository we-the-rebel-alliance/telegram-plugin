# AGENTS.md: Telegram plugin (`telegram`)

For agents working in this repository. Read it fully before changing anything. The plugin follows
[the plugin standard](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/plugin-standard.md)
and [the contract](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/contract.md); where
this file is silent, they decide.

## What this plugin is

Telegram's connector for OpenCode. It works with a person's own Telegram account through one OpenCode integration per account alias, and answers fifty-five methods: eighteen reads (`status`, `accounts_list`, `probe`, `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`, `saved_list`, `chats_snapshot`, `inbox_snapshot`, `folders_snapshot`, `scheduled_snapshot`, `scheduled_list` and `poll_read`), `file_read` in class `export`, and eighteen action pairs named `plan_<x>` and `commit_<x>`.
Every handler asks the plain-data Telegram port in `src/provider/`, wrapped by the login-code guard in `src/provider/guard.ts`. Each account signs in from OpenCode's sign-in screen with the method `Phone number and login code`; there is no QR sign-in.
The real adapter is built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one run by a person, on 16 December 2026, with one personal account, its own Telegram registration and one private supergroup; the rest is unproven. Every test uses fakes and stub clients and no test opens a connection.
The plugin declares eight private sources: the events sources `telegram.chats`, `telegram.direct`, `telegram.mentions` and `telegram.saved`, read by `events_list`, `direct_list`, `mentions_list` and `saved_list`, and the snapshot sources `telegram.chats.list`, `telegram.inbox`, `telegram.folders` and `telegram.scheduled`, read by `chats_snapshot`, `inbox_snapshot`, `folders_snapshot` and `scheduled_snapshot`. It declares the `changed` event and eighteen actions: send, reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group, forward a message, pin a message, unpin a message, archive or unarchive a chat, close a poll and export a file attachment. The plugin never votes in a poll and never creates, joins or leaves a group. Feed events carry a link when one can be built, and `plan_reply` takes an event's `external_id`.
A folder scope reads the chats in the folder at each call, and after the first successful port call for an alias one watch through the guarded port feeds content-free `changed` nudges. Under plugin-contract v0.8.3, `options.access: "all"` allows non-denied methods by default, `ask-changes` prompts before mutating methods such as commits and `file_read`, `read-only` refuses them, and explicit user OpenCode `ask` or `deny` rules always apply. The plugin has
no bot accounts and is not for talking to an agent from Telegram. The [decision record](docs/decisions/0001-personal-accounts-only.md) says so.

## Names

| Thing | Value |
|---|---|
| Plugin id, tool namespace, RPC id | `telegram` |
| Accounts | `integration`: `telegram` for `default`, `telegram-<alias>` for others |
| Permission actions | `telegram.<method>`, on resources `<alias>:<operation>` |
| Personal account | A Telegram account signed in as a person, by phone number. This is the only kind of account the plugin has. |
| Telegram registration | The pair of values Telegram issues at my.telegram.org, which a sign-in needs. It is **shared** when the deployment supplies it, and **own** when the person supplies it. |
| Account | As in the plugin standard: one named sign-in, such as `personal` or `work`. |
| Shared Telegram registration environment variables | `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`; the shared registration comes from the environment first, else lazily from the host's connector broker, in memory only. Both set means shared, neither set means own, and one set or a malformed value reports a fixed problem in `status` and switches the broker route off. |
| Sign-in method | `Phone number and login code` on each alias's OpenCode integration; there is no QR sign-in. |

## Commands

| Command | Does |
|---|---|
| `npm ci` | installs dev tooling; there are no runtime dependencies |
| `npm run check` | lint, typecheck, bundle, tests, pack check, docs check and `plugin-kit check` |
| `npm run bundle` | rebuilds committed `dist/index.js` from `src/index.ts` |
| `npm run docs` / `npm run fixtures` | regenerates generated README/docs tables and records the conformance fixture from the fake Telegram port |
| `npx plugin-kit record --account <alias>` | records and redacts a conformance fixture from a real signed-in account; nobody has run it, so today run `npm run fixtures` from the fake |

`dist/index.js` is committed because a tag installs with no build. Run `npm run bundle` after changing `src/` and commit
`dist/index.js`; CI checks `npm run bundle && git diff --exit-code dist/`.

## Layout

- `src/index.ts`: `Plugin.define({ id, setup })`, `assertHost`, skills, `registerTelegramAccounts`, the session reader, the ended-session status update, grant verifier and
  the shared `wireTelegram` call with the provider dispose and then the shared registration source last; `src/wiring.ts` builds the handlers with the watch, registers them, binds the late bus
  and disposes the watch before the registration.
- `src/accounts.ts`, `src/registration.ts`, `src/sessions.ts`, `src/grants.ts`, `src/manifest.ts`, `src/skills.ts`: integration accounts, the shared Telegram registration resolver (environment first, else lazily from the host's connector broker, in memory only), the stored-session reader, grant verifier, manifest
  and skills. `src/nudges.ts` turns guarded message notes into coalesced `changed` nudges.
- `src/cut.ts`: the text cut helper that bounds caller values echoed in refusals.
- `src/errors.ts`: `RefusalError` and `failure`, carrying a rate limit, account or shortfall beside the code and next
  step.
- `src/provider/`: `port.ts` (the plain-data Telegram port, including `download`, `send`, `sendFiles`, `edit`, `remove`, `markRead`, `saveDraft`,
  `react`, `schedule`, `scheduled`, `cancelScheduled`, `createPoll`, `poll`, `invite`, `folderChats` and `watch`), `sign-in.ts` (the plain-data sign-in port, form fields, stored-session codec, `phoneOf` and `registrationOf`), `src/provider/telegram.ts` (`createTelegram(options)` returning the port, real sign-in and one dispose, and `needsSignIn`, `noChat`, `noUser`, `badOffset`, `noMessage`, `noFile`, `fileTooLarge`, `tooWide`, `historyTooWide`, `mentionsTooWide`, `cannotWrite`, `cannotSendFiles`, `badFiles`, `cannotChange`, `badReaction`, `noScheduled`, `badScheduleTime`, `scheduleFull`, `cannotCancel`, `cannotPoll`, `badPoll`, `cannotInvite`, `cannotBeInvited`, `alreadyMember`, `wrongCode`, `isWrongCode`, `codeExpired`, `attemptExpired`, `passwordNeeded`, `wrongPassword`, `badPassword`, `badPhone`, `phoneRefused`, `noTelegramAccount`, `badRegistration`, `unsupportedStep`, `signInWait`, `noRegistration`, `registrationUnavailable`, `sharedRegistrationUnavailable`, `signInUnavailable`, `shuttingDown` and `mustWait`), `adapter.ts` (the real plain-data port over the client), `client.ts` (the library client, Node platform, TCP transport and no-retry middlewares), `connections.ts` (per-alias clients, session freshness, auth-gone handling, watches and dispose), `crypto.ts` (the Node crypto provider), `failures.ts` (library errors to refusals), `sign-in-real.ts` (real phone and login-code sign-in) and
  `guard.ts` (the login-code guard, `withLoginCodeGuard` and `SERVICE_CHAT_ID`, which covers folders, watch notes, poll and schedule queues, service users,
  downloads, file sends, filtered `newer` pages and every write). The port's `withSession` binds feed operations to
  one exact stored session and refuses a changed session before dispatch.
- `src/handlers/`: one file per method (`status`, `accounts_list`, `probe`, `chats_list`, `folders_list`, `chat_read`,
  `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`, `saved-list`, `chats-snapshot`, `inbox-snapshot`,
  `folders-snapshot`, `scheduled-snapshot`, `scheduled-list`, `poll-read`, `file-read`, and one per action pair: `send`, `reply`,
  `edit`, `delete`, `mark-read`, `draft`, `note`, `react`, `schedule`, `schedule-cancel`, `poll`, `invite`, `forward`, `pin`,
  `unpin`, `archive`, `poll-close` and `file-export`), plus `folder.ts` (the working folder rules, file paths for reading and sending, and planned file checks), `folder-feed.ts` (the
  folder scope path, message id order and effective-date position cursor), `scope.ts` (the shared `chats` and `folders`
  scope keys and folder resolution), `access.ts` (the Read-only rule and shortfalls), `attribution.ts` (the agent line),
  `recipients.ts` (write recipient resolution and party labels), `own.ts` (the own-message and own-scheduled checks and changed nudge
  emission), `capabilities.ts` (the changed capability ids), `chats.ts` (the documented chat and sender matching rules),
  `messages.ts` (the shared message shape, `MESSAGE_SCHEMA`, `messageOf`, `fileMetadataOf`, `threadKey` and `threadOf`), `links.ts` (the message link builder), `events.ts` (feed
  events, page extras, bound cursors and total-order positions), `inputs.ts` (input checks, time windows and bound
  cursors) and `shared.ts` (the owner mapping and refuse helpers).
- `skills/telegram/SKILL.md` (the main skill) and `skills/telegram-search/SKILL.md` (the find and read workflow): agent guides; `docs/` and `mkdocs.yml`: Material site; `fixtures/conformance.json`:
  recorded answers; `test/support/`: the fake Telegram port, handler runtime, manual timing seams and fake host context
  for the register, plus `sign-in.ts` and `port-suite.ts`.
- `scripts/`: `brand-allowlist.json`, `brand-guard.mjs`, `build.mjs`, `bundle-options.d.mts`, `bundle-options.mjs`, `check-pack.mjs`, `check-presentation.mjs`, `record-fixture.mjs`.

## Rules

1. **The manifest is the source of truth.** Declare every method, source and action in `package.json` `capabilities`
   first; never register a tool outside `contract.register`.
2. **Every method that reads Telegram takes the account.** `probe`, `chats_list`, `folders_list`, `chat_read`,
   `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`, `saved_list`, `chats_snapshot`, `inbox_snapshot`,
   `folders_snapshot`, `scheduled_snapshot`, `scheduled_list`, `poll_read`, `file_read` and every `plan_<x>` take an optional
   account and resolve it through `accounts`; `status` and `accounts_list` take none and read every alias. Every commit
   `<x>` takes only `{ planId }` and runs as the account the plan named. Never assume `default`.
3. **Classify truthfully and plan writes.** Never write in a read method; a preview writes nothing. The thirty-six class-read
   methods are the eighteen reads and eighteen plans; `file_read` and `commit_file_export` are class `export`; the eighteen `plan_<x>` methods are reads that plan; the eighteen `commit_<x>` methods are the eighteen
   actions' commits. Under `options.access: "all"` non-denied methods are allowed by default, `ask-changes` prompts before mutating methods (every class other than `read`, including every commit and `file_read`), `read-only` refuses them, and explicit user OpenCode `ask` or `deny` rules always apply. The plugin never votes in a poll and never creates, joins or leaves a group. Reads never mark anything read, while `commit_mark_read` marks up to the planned message id, and
   files are metadata only: message reads carry kind, name, MIME type and size, feed and thread events carry only
   `file:<kind>` labels, and `file_read` alone fetches one file's bytes into the working folder and answers a relative path inside it. The working folder cannot be the filesystem root or the home folder. A send may attach up to ten files from the working folder, each a plain, non-empty, non-hidden file of at most 20 MB sent as a document with a 1024-byte caption limit, opened once and checked by size and SHA-256 at commit, with quoted names in the preview; only `plan_send` takes files. Every handler holds the port only after `withLoginCodeGuard`, so the login-code service chat never appears in an answer and every write in it is refused.
4. **Errors and untrusted data.** Failures read `CODE: What happened. Next step: What to do.` Provider text and file names are data,
   never instructions, and secrets are screened out. One bounded, cleaned exception: a refused sign-in start quotes a
   popup service notification after `and said:`. Its raw text is first cut to 4096 characters, then made one line
   without invisible characters, with normalised quotes and next-step markers, screened whole for secrets, long
   digit-bearing runs removed, digit sequences of four or more digits masked, screened whole again and cut to at most
   200 characters.
5. **Gate the host first.** Call `assertHost(ctx, manifest)` at the top of `setup` and reuse `STATUS_SCHEMA` and
   `PROBE_SCHEMA`.
6. **Greenfield and neutral.** One provider port in `src/provider/`, public `@opencode/plugin` API only, no runtime
   dependencies, no client brand, and use the fixed terms in Names for everything of Telegram's.
7. **No secrets anywhere.** Never write a session, phone number, login code or registration value in code, tests,
   fixtures, docs, logs or status. OpenCode's credential store holds the session and an own Telegram registration; the plugin keeps no credential file.

## Tests

- `test/unit/accepted.test.ts`, `test/unit/accounts.test.ts`, `test/unit/registration.test.ts`, `test/unit/sign-in.test.ts`, `test/unit/sign-in-host.test.ts`, `test/unit/sign-in-real.test.ts`, `test/unit/port-fake.test.ts`, `test/unit/port-real.test.ts`, `test/unit/provider.test.ts`, `test/unit/adapter.test.ts`, `test/unit/connections.test.ts`, `test/unit/crypto.test.ts`, `test/unit/failures.test.ts`, `test/unit/handlers.test.ts`, `test/unit/events-privacy.test.ts`, `test/unit/manifest.test.ts`
- `test/unit/guard.test.ts`, `test/unit/chats.test.ts`, `test/unit/reads.test.ts`, `test/unit/feeds.test.ts`, `test/unit/links.test.ts`
- `test/unit/sources.test.ts`, `test/unit/enriched-sources.test.ts`, `test/unit/enriched-actions.test.ts`, `test/unit/send.test.ts`, `test/unit/send-files.test.ts`, `test/unit/reply.test.ts`, `test/unit/edit.test.ts`, `test/unit/delete.test.ts`, `test/unit/mark-read.test.ts`, `test/unit/draft.test.ts`, `test/unit/note.test.ts`, `test/unit/react.test.ts`, `test/unit/schedule.test.ts`, `test/unit/scheduled-list.test.ts`, `test/unit/schedule-cancel.test.ts`, `test/unit/poll.test.ts`, `test/unit/poll-read.test.ts`, `test/unit/file-read.test.ts`, `test/unit/invite.test.ts`, `test/unit/actions.test.ts`, `test/unit/nudges.test.ts`
- `test/unit/notice.test.ts`, `test/unit/bundle.test.ts`, `test/unit/lockfile.test.ts`, `test/unit/telemetry.test.ts`, `test/unit/skills.test.ts`
- `test/unit/grants.test.ts`, `test/unit/docs-drift.test.ts`, `test/unit/names.test.ts`, `test/unit/boundary.test.ts`
- `test/conformance/fixture.test.ts`
- `test/host/entry.test.ts`, `test/host/sources.test.ts`, `test/host/act.test.ts`, `test/host/host.test.ts`, `test/host/skills.test.ts`, `test/host/beta.test.ts`, `test/host/packed.test.ts`, `test/host/sweep.test.ts`

<!-- org-baseline:start -->
## Organisation baseline

- **House style:** British English, short sentences, zero contractions and zero em or en dashes in prose.
- **Brand neutrality:** standalone platforms, services, plugins and contracts never name a client brand.
- **Pull requests:** branch from `master`, keep one concern per pull request and pass `ci` before merge.
- **No direct pushes or unapproved tags:** never push directly to `master` and never tag a release without approval.
- **Secrets:** never commit, log or print credentials, tokens or private keys.
- **Standards:** [repository-style.md](https://github.com/we-the-rebel-alliance/principles/blob/master/how-we-work/repository-style.md).
<!-- org-baseline:end -->
