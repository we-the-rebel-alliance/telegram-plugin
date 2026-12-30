# Changelog

## [0.0.7] - 2026-12-30

- **Unified documentation and release pin:** moves the package version to plain `0.0.7`, updates the install pin in the
  README and installation page from the stale `v0.0.0-beta.5` beta tag to `#v0.0.7`, and keeps the five-tab MkDocs
  navigation with a concise Guides page and Decisions under Development.
- **Accurate v0.8.3 permissions:** rewrites every permission paragraph and skill entry to describe the contract's
  v0.8.3 defaults: `options.access: "all"` allows non-denied methods by default, `ask-changes` prompts before mutating
  methods such as commits and `file_read`, `read-only` refuses mutating methods, and explicit user OpenCode `ask` or
  `deny` rules always apply. Removes the stale `effect: "ask"` fresh-ask and `metadata.required: true` claims.
- **Complete catalogue coverage:** documents all 55 methods, eight declared sources (`chats`, `direct`, `mentions`,
  `saved`, `chats.list`, `inbox`, `folders` and `scheduled`) and eighteen declared actions in the README, docs and both
  skills, and updates the recorded conformance fixture for the new version.

## [0.0.6] - 2026-12-30

- **Contract `v0.8.3` and plain `0.0.6` release:** moves the package version to plain `0.0.6` and pins
  `@we-the-rebel-alliance/plugin-contract` to `v0.8.3` (commit `cccf84a31421717b335bde9f7d06bf86e5a863ec`). Adopts
  v0.8.3 permission defaults: `access: "all"` allows non-denied methods by default, `ask-changes` prompts for mutating
  methods, `read-only` denies mutating methods, and user OpenCode `ask`/`deny` rules and manifest `effect: "deny"`
  always apply.
- **Five new v2 sources (8 total):** adds `telegram.saved` (`saved_list`, events feed over personal Saved Messages),
  `telegram.chats.list` (`chats_snapshot`, contract `table` snapshot of dialogs), `telegram.inbox` (`inbox_snapshot`,
  contract `inbox` snapshot of unread chats and mentions), `telegram.folders` (`folders_snapshot`, contract `list`
  snapshot of dialog folders), and `telegram.scheduled` (`scheduled_snapshot`, contract `list` snapshot of upcoming
  scheduled messages with optional `chat` or `scope.chats` filtering). Keeps `telegram.chats`, `telegram.direct` and
  `telegram.mentions` intact.
- **Six new preview-then-commit actions (18 total):** adds `telegram.forward` (`plan_forward` / `commit_forward`),
  `telegram.pin` (`plan_pin` / `commit_pin`), `telegram.unpin` (`plan_unpin` / `commit_unpin`), `telegram.archive`
  (`plan_archive` / `commit_archive`), `telegram.poll-close` (`plan_poll_close` / `commit_poll_close`), and
  `telegram.file-export` (`plan_file_export` / `commit_file_export`), all wired through the plain-data `TelegramPort`,
  `withLoginCodeGuard` service-chat fence, real `@mtcute/core` adapter, and per-account Read-only enforcement while
  keeping `file_read` and all twelve existing actions intact.

## 0.0.0-beta.5 (2026-12-28)

- **Sign-in refusals and bounds (#45):** a refused sign-in start now names the checked RPC error, shows a trailing
  `_%d` as `_X`, and, for a 406 answer, waits at most `NOTICE_WAIT_MS` (3000 ms) for a popup service notification and
  quotes its text after `and said:`. The raw notice is first cut to 4096 characters with `cutText`, and the whole
  remaining text is cleaned in order: invisible characters removed; one line; NFKC normalisation with digit marks
  dropped; every double-quote character changed to a single quote; `next step` markers with any run of spaces and colons
  after the words, including U+2236, rewritten without them; secrets screened; long digit-bearing runs replaced by
  `[removed]`; digit sequences of four or more digits replaced by `[number]`; secrets screened again; and cut to 200
  characters. Telegram's `PHONE_NUMBER_INVALID` has its own refusal only at a sign-in start, while finish, calls
  outside sign-in and the local phone check keep `badPhone`. Sign-in start is bounded at `BEGIN_DEADLINE_MS` (30000 ms)
  for opening and sending the code, the attempt is registered synchronously when the code is accepted, abort or dispose
  settles it promptly and closes the client once, the begin signal is detached when `begin` settles, a throw in opening
  handling rejects and closes once, and a sign-in client receives raw server updates with no updates manager or updates
  loop.

## 0.0.0-beta.4 (2026-12-28)

- **Default `telegram.chats` scope:** when `events_list` is called without a scope, it now reads up to the 50 most recently active unarchived, unmuted groups, supergroups (including private groups), and channels, excluding direct messages (`telegram.direct`), Saved Messages, restricted chats, and any chats listed in `eventsExcludeChats`. Explicit `scope: {}`, `scope: { chats: [] }`, or `scope: { folders: [] }` remains `INPUT_INVALID`.
- **Chat exclusions option:** adds `eventsExcludeChats` (`<alias>/<chat id>`, or bare `<chat id>` for single-account setups) and binds a SHA-256 digest of excluded chat ids into omitted-scope cursors so changing exclusions invalidates prior cursors with `CURSOR_INVALID`.
- **Pre-connect notice:** adds a sentence to `presentation.v1.json` explaining what omitted-scope `telegram.chats` reads before connecting.
- **Contract:** moves to `plugin-contract` v0.0.0-beta.7, commit `3a916c63e9f3696ad9be5793f2ce54d6eda71444`. Keeps the plugin entry loaded so dynamic sign-in forms and broker discovery keep full parity.

## 0.0.0-beta.3 (2026-12-27)

- **Secret screening on every read:** adds raw and NUL-stripped secret screening (`secretKindsOf` / `screenedText`) to `chat_read`, `search`, `scheduled_list`, and `poll_read`, and screens full raw message text before `EVENT_LIMITS.text` slicing across `events_list` (including folder scopes), `direct_list`, `mentions_list`, and `thread_read`.
- **Direct read access for pure reads:** removes `effect: "ask"` from the seven pure reads (`chat_read`, `search`, `thread_read`, `direct_list`, `mentions_list`, `scheduled_list`, `poll_read`) while keeping `effect: "ask"` on `file_read` (which writes up to 20 MB to disk) and keeping Telegram service chat `777000` unconditionally hidden.
- **Strict page byte budgets:** replaces the `fitPage` loop across `events_list` (including folder scopes), `direct_list`, and `mentions_list` with `fitPageItems` (reserving 3,072 bytes of envelope headroom) and verifies the complete serialized page stays within 65,536 bytes via `assertPageFits`, refusing with `TOO_LARGE` when the first item does not fit.
- **Card bindings and connection notice:** adds `promptField: "emoji"` to `telegram.react` on `message` events and clarifies in `presentation.v1.json` what connecting reads and exposes, that file downloads still ask each time, and that disconnecting is available anytime.

## 0.0.0-beta.2 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.3, commit `adf52f959f68bab604d8a28c457f7d60a1517986`.
- **Documentation:** adds terminal (`/connect`, `opencode auth login telegram`) and non-terminal sign-in guidance to the README.
- **Fixtures:** marks the synthetic conformance fixture header `accounts.real` as `false` in `scripts/record-fixture.mjs` and `fixtures/conformance.json`.

## 0.0.0-beta.1 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.2, commit `e6eb2d0715665d27fbe5f921171c5de224d2c3bd`.
- **Storage of previews:** the content of a preview is deleted from the local file when its commit ends, or at the next
  preview or start after its 15 minutes if nobody commits it. The answer of a successful commit stays for at least seven
  days, so a repeated commit gets the same answer and nothing runs twice.

## 0.0.0-beta (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.1, commit `db6f0b6c3d407022e0ec8527df9063589a33fc10`.
- **OpenCode 2.6.7 baseline:** sets the supported host to OpenCode `2.6.7`, with `@opencode/plugin` and `@opencode/sdk`
  pinned exactly to `2.6.7` and `tested` empty.
- **Release cleanup:** tightened the namespace and every tool description to the contract limits, removed dead exports
  and unreachable branches, corrected event-link, sign-in and skill documentation, and refreshed the generated
  conformance fixture and bundle.
- **Feed and write fixes:** `direct_list` now orders by effective date, numeric chat id and message id and pages overlapping
  per-chat ids from that position instead of applying one chat's message id globally; every private chat with a newest
  message is a candidate and the chat list is paged to the end within its bounds, so nonmonotone dates no longer drop
  a later chat or the cursor's own chat on a later page; each `direct_list` page counts refused messages toward its
  limit, so it does not consume past that limit or overtake a lower chat id while it has unfetched same-date messages;
  `thread_read` refuses an empty scope object or mis-scoped
  thread before any provider call and `docs/reference/errors.md` says the empty thread scope is `INPUT_INVALID`; `plan_react` names the chat party it reaches and says in
  Saved Messages that only the account sees the reaction and nobody is notified; ambiguous write failures answer a
  redacted uncertain `UNAVAILABLE` refusal without retry advice; every RPC call, including uploads and downloads, is
  clamped to one attempt and no flood sleep; the connection fixtures cover verified granted scopes distinct from
  requested scopes and every target mismatch; and security docs cover verified scopes, host integration
  boundaries, and that user configuration cannot supply a grant or grant verifier. Tests exercise host-signed
  single-use grants through the real register over RPC and prove configuration grants nothing.
- **v2 beta contract (#38):** sets the package version to `0.0.0-beta` and `capabilities.version` to 2. Every source
  now declares category `chat` and keeps `private: true`; actions use `effects` lists and explicit reversibility, with
  `telegram.schedule` reversible through the tested `telegram.schedule-cancel` undo, `note` and `react` not reversible,
  `react` marked `notify`, and `delete` marked `notify` and `irreversible`. The host target is OpenCode `2.6.6` exactly
  with `tested` empty, and `@opencode/plugin` and `@opencode/sdk` are pinned to `2.6.6`. Skills, generated docs, the
  conformance fixture, the connection-screen fixtures and the tests cover personal sources, exact target consent,
  decline and approval, schedule cancellation, account switching, no automatic retry and all twelve confirmation paths.
- Move the `plugin-contract` pin from `v0.10.0` to `v0.0.0-beta`, at commit
  `78e3b630da527a181959529001963477ddd046ba`, in `package.json`, the lockfile, `NOTICE` and the docs, and rebuild
  `dist/index.js`. The pin assertions in `test/unit/docs-drift.test.ts` now accept a prerelease tag, so a pin to a
  prerelease tag passes the same check as a final release. That dependency move alone changed no method, source, event
  or manifest field; the v2 work above sets the manifest fields and the 2.6.6 host target.

## 0.0.3 (2026-12-20)

- Export `presentation.v1.json` and the SVG and PNG icons for neutral and branded hosts.
- Pin `plugin-contract` `v0.10.0`, commit `2b82d278d07186852382fba26b51f974f3529466`.
- Check the connection metadata and exported artwork in the packed plugin.

## 0.0.2 (2026-12-19)

- **OpenCode 2.6.4 and contract pin (`v0.9.0`):** upgrades `@opencode/plugin` and `@opencode/sdk` to `2.6.4`, sets `host.opencode` to `>=2.5.1 <2.7.0` (`tested: ["2.6.4", "2.5.1"]`), and pins `@we-the-rebel-alliance/plugin-contract` (`plugin-contract` v0.9.0) at commit `d4a0d0db5b48e06d883555ab9fb39ba94e6c692a` over `git+https://`.
- **Session-scoped broker registration (src/registration.ts, src/handlers/index.ts):** forwards sessionID into connectorToken("telegram") and isolates cached broker registrations per session.

## 0.0.1 (2026-12-18)

The plugin moves to contract v0.8.0, declares `tg://` event links, and the reply action input names the account.

- **Contract v0.7.0:** the first of this release's two contract moves takes the pin of
  `@we-the-rebel-alliance/plugin-contract` from `v0.6.0` to `v0.7.0`
  (commit `5d923a0523b0aed03313f5882d7735cef458f382`) in `package.json`, the lockfile, `NOTICE` and the docs, and
  `dist/index.js` is rebuilt. After a second consecutive `INPUT_INVALID` for the same method in one session, the
  contract's register adds `If the schema or docs are unclear, you may call report_friction.` to the refusal's next
  step. The plugin has no `report_friction` tool, and whether a host supplies one is not known. When a call is refused
  for keys the method does not declare, the contract's register records the names of those keys, as typed, in the
  refusal event of the local telemetry spool (`events.jsonl` under OpenCode's data folder for the plugin), and records
  no values; a secret typed as a key name would be recorded. Sign-in values never pass through a tool, because the
  phone number, login code and two-step password are typed into OpenCode's sign-in screen. The plugin does not use
  `intent` yet. The contract move changes no method, source, event or manifest field of the
  plugin, the supported OpenCode range is unchanged, and the generated docs are unchanged.
- **Reply names the account:** the `telegram.reply` action input declares an optional `account`, so a consumer can
  fill it from an event's `account` and the input is no longer refused for carrying it. Through the contract's `act`
  the granted account is always the one used, and an `account` in the input never replaces it; a direct `plan_reply`
  call uses the `account` it is given. `plan_reply` already took it, and the other eleven action inputs are unchanged.
  The conformance fixture is rerecorded for the new manifest hash.
- **Shared registration through the connector broker:** the deployment's shared Telegram registration can come from
  the host's connector broker as well as from `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`. The environment comes first as
  the explicit local override, and a half-set or malformed environment pair still switches the broker route off and is
  reported as before. The broker is asked lazily, never in `setup`, with a five-second bound and the
  `registration:read` scope, and only a host-sourced answer counts: a credential from OpenCode's store is never a
  registration, and the access token must parse strictly as the exact compact pair with nothing else and an id from 1
  to 2147483647. The plugin holds the pair in memory only, for at most its stated life and never more than ten minutes,
  then asks again, and remembers a failure for ten seconds. The plugin retries a failed background ask five times, at
  10, 30, 60, 120 and 300 seconds after each failure, and a good answer or dispose cancels the retries and resets the
  list. Only the background chain advances the five retries; a call from outside, such as a sign-in, a client being
  built or a form build, asks on its own after the ten-second memory. A live client and a sign-in attempt in progress
  keep the registration they were built with. An account with an
  own registration always uses its own. Two new `UNAVAILABLE` refusals cover a sign-in without an own registration
  whose shared registration cannot be read and a client whose shared registration cannot be read, which leaves the
  account signed in. A disconnect whose shared registration cannot be read is refused with the could-not-be-reached
  refusal so the host logs it. `status` adds one fixed sentence for a malformed broker answer only; an unavailable
  broker is not a `status` problem. The broker route follows the provisional registration connector class in
  `plugin-contract` (#204) until `principles#238` and the wire shape settle.
- **Host neutrality and lifecycle hardening:** `src/grants.ts` reads the host-neutral `Symbol.for("opencode.action-key")`
  without any legacy action-key symbol; `scripts/brand-guard.mjs` extends its checks to cover all retired product and
  host names; `src/accounts.ts` closes the sign-in attempt and clears `state.password` at once on a Telegram
  wrong-code refusal, while a locally malformed code keeps the attempt for a corrected code; and
  `src/index.ts` disposes created registrations and the Telegram provider in reverse order if `setup` throws.
- **Contract `v0.8.0` and `tg://` event links (`urlSchemes`):** moves the `@we-the-rebel-alliance/plugin-contract` pin
  the second time in this release, from `v0.7.0` to `v0.8.0` (commit `97fdf34a7deb0aebacf364b94174312a9ed41eff`),
  declares `urlSchemes: ["tg"]` on
  `telegram.chats`, `telegram.direct`, and `telegram.mentions`, and passes `urlSchemes: ["tg"]` to `makeEvent` so
  `tg://user?id=...` links are preserved in feed events rather than coerced to `null`.

## 0.0.0 (2026-12-16)

The repository becomes the Telegram plugin with integration accounts and sign-in and disconnect through OpenCode
integrations, the Telegram port, real adapter and login-code guard, reads, file download and send with files, the three
events sources and content-free `changed` nudges, message links with Decisions labels and a reply by event id, and
confirmed send, reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message, create a poll
and invite actions, plus the fixed terms, the decision record, the two skills, tests, the fixture, docs and packaging.

- **Integration accounts:** `accounts.via` is `integration`, with one OpenCode integration per alias named `telegram`
  for `default` and `telegram-<alias>` for others. Each integration holds one sign-in method, `Phone number and login
  code`. The profile declares `access` (`read` or `write`, default `write`) and `attribution` (default `true`). Both
  take effect for writes once the account is signed in: a `read` account is Read-only, and `attribution: false`
  removes the agent line.
- **Sign-in and disconnect:** accounts sign in from OpenCode's sign-in screen with the method `Phone number and login
  code`, and there is no QR sign-in. A shared Telegram registration comes from `TELEGRAM_API_ID` and
  `TELEGRAM_API_HASH`, read once at start; when both are set the form has no registration fields, when neither is set
  the form asks for the person's own `api_id` and `api_hash` from my.telegram.org, and when only one is set or a value
  is malformed `status` reports the fixed problem sentence from `src/registration.ts`. OpenCode's credential store
  holds the session and any own registration; the plugin keeps no credential file. The plugin never stores or logs the
  phone number, login code or two-step password in a file or credential store, and never puts them in an answer. The
  plugin holds the two-step password in memory only for its own sign-in attempt, and never stores or logs it. It clears
  the password at once when the sign-in succeeds, when that attempt ends on any refusal from Telegram including a wrong
  code, when the ten minute limit passes, when the next sign-in for the same account starts and when the plugin is
  disposed. A locally malformed code (empty after trimming, longer than 64 characters or with a control character) is
  refused without calling Telegram and keeps the plugin's own attempt and password live for a corrected code until the
  next sign-in, the ten minute limit, dispose or a refusal from Telegram ends it, so the password can stay in memory
  for up to ten minutes when the person never enters a code or tries only a locally malformed one. An
  attempt lasts ten minutes. The host form has no masked
  field; a code Telegram rejects is refused, OpenCode ends its attempt, the plugin closes its own attempt at once, and
  the person starts the sign-in again, which makes Telegram send a new code. A locally malformed code is refused with
  the same wrong-code refusal, OpenCode ends its attempt, and the plugin keeps its own attempt for a corrected code. A
  wrong two-step password is refused, OpenCode ends the
  attempt, and the plugin closes its own attempt too; the person starts the sign-in again, which makes Telegram send a
  new code. Switching from shared to own registration is not offered while a shared one is set. When the sign-in is
  removed, OpenCode calls the integration's `revoke`, which the plugin implements; it signs the session out at
  Telegram, and OpenCode then removes the stored credential. `revoke` only signs out and is bounded at
  `DISPOSE_WAIT_MS` (5000 ms). If Telegram cannot be reached or does not answer within that bound, `revoke` rejects
  with the fixed could-not-be-reached refusal and OpenCode logs its warning, then removes the stored credential either
  way, and the removal looks the same to the person. Nothing on screen says the sign-out was not confirmed. The
  background sign-out destroys its client when `logOut` settles or after `CANCEL_GRACE_MS` (30000 ms), and the
  sign-in port's `signOut` rejects with the fixed could-not-be-reached refusal at that deadline, so a caller knows the
  session may still be signed in at Telegram; `revoke` consumes that late rejection. After a
  disconnect, check the device list in Telegram's own settings and end the session there if it is still listed. An
  ended session reports `needs_sign_in` again with a next step to sign in.
- **The Telegram port, the real adapter and the login-code guard:** `src/provider/port.ts` is a plain-data port with the
  reads, `download`, `send`, `sendFiles`, `edit`, `remove`, `markRead`, `saveDraft`, `react`, `schedule`, `scheduled`,
  `cancelScheduled`, `createPoll`, `poll`, `invite`, `folderChats` and `watch`, and no member that votes, creates a
  chat, joins a chat or leaves a chat. `createTelegram` wires per-alias connections, the real adapter and the real
  sign-in behind the port; a missing or ended session refuses with `NEEDS_SIGN_IN` and a next step that names the
  alias's integration. History fetches a fixed page of 100, starts at `until`, stops at a short or exhausted page, and
  refuses with `TOO_LARGE` rather than answer short only when its five-page cap stops it with more to read; history and
  search cap at five library pages per port call; mentions reads pinned chats from both the main and archive lists and
  the chat list by recency, searches at most 20 group or supergroup candidate chats in pages of 100 with
  `SearchFilters.MyMention` because global search does not support that filter, skips a chat Telegram refuses as
  unreadable, and merges every chat's messages newest first with an anchor cursor holding the last answered message;
  each file upload and each download is bounded
  by `FILE_DEADLINE_MS` (120000 ms) while the send call after uploads is not deadline-bounded and a caller abort during
  it can answer stopped; one shared chat-list refill per client is stamped only after success, a new client starts with
  none, a caller's abort ends its wait on a shared refill at once, and it resolves `fromId` and invite users too, with a
  missing user refused as a person; failed updates loop state is cleared when an alias is dropped, closed or disposed;
  and a session ends only on the explicit session-gone Telegram answers. The real adapter is built on one bundled
  client library, kept inside `src/provider/`. On 16 December 2026 the plugin ran against Telegram once, driven by a
  person, on an isolated OpenCode host, with one personal account with its own Telegram registration and one chat, a
  private supergroup. These passed: sign-in with phone number and login code on an account with a two-step password;
  `status`, `accounts_list`, `chats_list`, `folders_list`, `chat_read`, `search` in one chat and across chats,
  `thread_read`, `events_list`, `direct_list`, `mentions_list`, `scheduled_list`, `poll_read` and `file_read`; the
  actions send, reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message and create a
  poll; a send with one file, whose fetched copy was byte for byte the same; the login-code service chat stayed hidden;
  a replayed commit answered the first result and sent nothing more; and disconnect removed the stored credential on
  the host. These were not exercised and stay unproven: basic groups, private chats, channels and forum topics; the
  invite action; rate limits; a new message arriving while the plugin watches, so the `changed` nudge from Telegram is
  unproven; a send with two or more files; a folder scope; `probe`; a message link opened in a Telegram client; the
  device list in Telegram's own settings after the disconnect; a shared Telegram registration; and a second account.
  Every test still uses fakes and stub clients, and no test opens a connection. No conformance fixture has been
  recorded from a real account. `messageOf` now gives a direct reply in a supergroup that is not a forum the
  replied message's id as `threadId` when the reply is to a message of the same chat and Telegram leaves
  `reply_to_top_id` out, a rule from the one real run and Telegram's documented `reply_to_top_id` that has not itself
  run against Telegram. `thread_read` entered by such a reply now reads the parent's thread, and what Telegram answers
  when that parent was deleted is unproven. The bundled packages and their licences are in `NOTICE`, and there are no
  runtime dependencies. `withLoginCodeGuard` drops the service
  chat from every answer, poll and schedule queue and refuses every write, download, file send, poll creation, schedule
  queue call and invite in it or with a non-canonical chat id, and an invite of the service user. The fake in
  `test/support/fake.ts` holds two synthetic accounts, `personal` and `work`, records every call, changes per-instance
  copies for writes, holds seeded and sent file bytes, and refuses missing targets, reactions outside its list,
  disallowed polls, files it cannot send, existing members and privacy-refused invites. The plugin source outside
  `src/provider/` names no Telegram library and no Telegram address.
- **Reads:** `status`, `accounts_list`, `probe`, `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`,
  `events_list`, `direct_list`, `mentions_list`, `scheduled_list`, `poll_read` and `file_read`. Reads never mark a chat
  read, list files as metadata only, screen secrets in feeds, bind cursors to their account and scope, and keep the
  login-code service chat out; the adapter binds its stored cursors to alias and operation in process memory, bounded
  to 256 tokens, and a restart makes them `CURSOR_INVALID`. `scheduled_list` reads one chat's whole schedule queue soonest first with scheduled ids
  that are not message ids, and `poll_read` answers one poll's results, leaving voters and totals out when Telegram
  hides them and never voting. `file_read` fetches one file of one message into `telegram-files/` inside the working
  folder, is off until a rule allows it, fetches at most 20 MB, never voice, video, round video, animation or a
  `video/` MIME type, never replaces a file, and treats the file and its name as untrusted data. `direct_list`,
  `mentions_list` and `file_read` declare `effect: "deny"` until a rule allows them.
- **Sources and nudges:** the manifest declares three private events sources, `telegram.chats` read by `events_list`,
  `telegram.direct` read by `direct_list` and `telegram.mentions` read by `mentions_list`. `events_list` and
  `thread_read` accept `scope.chats`, `scope.folders` or both; a folder means the chats in it at each call, confirming a
  channel does not confirm its linked discussion group, and a folder cursor is a bound total-order position. Each chat
  is read in ascending message id order, with an effective date that is the running maximum of the dates so far in that
  chat's read; events keep their real dates. A folder scope reads at most 100 active chats since the cursor, holds back
  messages whose effective date is in the current second with every later message of that chat, and keeps a 60 second
  floor behind the clock on a drained cursor; `direct_list` and `mentions_list` still refuse with `TOO_LARGE` after a
  long idle. After the first successful port call for an alias one guarded watch feeds content-free `changed`
  nudges, coalesced by a two second window; the first watcher starts the client's updates loop and the last watcher or
  dispose stops it, while sign-in clients do not run the loop. A failed loop start is retried on the next successful
  port call while watchers exist, and a start that settles after replacement or dispose stops the loop on the old
  client. `scope.suggest` lists chats, and folder ids come from `folders_list`.
  `probe` accepts a declared source name and refuses any other with `SOURCE_UNKNOWN`.
- **Links, Decisions labels and a reply by event id:** each feed and thread event carries the message's Telegram link in
  `url` when one can be built and `null` otherwise: `https://t.me/<username>/<message id>` for a message in a public
  supergroup or channel, `https://t.me/c/<channel>/<message id>` for a message in a private supergroup or channel, and
  `https://t.me/<username>` for a private chat with a username, which opens the chat and not the message. A user or
  bot with no username has the documented `tg://user?id=<chat id>` form, but the pinned contract keeps only `https` links
  in an event's `url`, so the `tg://` form does not reach an event; a private chat with no username, a basic group and
  Saved Messages get none. Events of the `direct` source add `self` or `self-reply` for the person's own message,
  `direct` for any other message, then `dm` and `channel:<chat id>`; events of the `mentions` source add `mention`,
  then `direct` and `dm` for a positive chat id or `group` for a negative one, then `channel:<chat id>`. `plan_reply`
  takes an event's `external_id`, `"<chat id>:<message id>"`, in place of `chat` and `message`, and exactly one of the
  two forms. No link has been opened in a Telegram client.
- **Send, reply, edit and delete actions:** `telegram.send`, `telegram.reply`, `telegram.edit` and `telegram.delete`
  each pair a read-only plan with a commit. A preview resolves a recipient by chat id or `@username` from `chats_list`,
  never a title, and writes nothing. `plan_send` also takes up to ten files from the session's working folder, with
  links resolved, each a plain non-empty file of at most 20 MB sent as a document; the working folder cannot be the
  filesystem root or the person's home folder, and hidden files and files in hidden folders are refused. The text is the
  caption of the first file, at most 1024 UTF-8 bytes with the line. The preview lists each file by name and size in
  `output.files` and in `changes`, with each attach line's name quoted; the stored plan also keeps each file's relative
  path, size and SHA-256, which only the commit reads. The commit checks them again and sends the bytes it read once
  with `sendFiles`, answering `message_id`, `message_ids` and `sent_at`. The other plans take no files.
  A reply preview reads the message it answers, carries a forum topic only when one
  applies and never copies the replied message's text into the plan. Edit and delete accept only the account's own
  messages, where `out` is true and the sender is the signed-in user, and read the message again at commit; a changed
  message refuses the commit. The previewed text ends with `Sent by an agent on my behalf.` unless the account sets
  `attribution: false`, and an edit does not double the line. A commit takes only `{ planId }`, asks at every access
  level, writes once, checks the signed-in user and emits `changed`.
- **Local actions:** `telegram.mark-read` marks a chat read only up to the newest message id pinned at its preview and
  leaves mentions alone. `telegram.draft` saves one chat's draft and sends nothing. `telegram.note` writes only to the
  account's own Saved Messages. `telegram.react` sets one standard emoji as the account's own reaction, replacing any
  earlier one, or removes it. A draft and a note carry no agent line. These local actions still ask at every access
  level and emit `changed` with their own reason. Plans last 15 minutes and commit once. A Read-only account refuses
  every plan and commit with `SCOPE_MISSING`, and `status` lists one shortfall per action. On `RATE_LIMITED`, the
  refusal carries the wait; ordinary calls never retry, each file upload and each download is bounded by
  `FILE_DEADLINE_MS` (120000 ms), and the send call after uploads is not deadline-bounded, so a caller abort during
  that send can answer stopped.
- **Scheduled messages, polls and invites:** `telegram.schedule` schedules one text message at a time with seconds and a
  time zone, such as `2027-01-05T09:00:00Z`, at least one minute and at most 365 days ahead, and its commit refuses a
  planned time under 30 seconds away; a
  scheduled message carries the agent line as a sent message does. `scheduled_list` lists a chat's own queue, and
  `telegram.schedule-cancel` cancels only the account's own scheduled messages. `telegram.poll` creates a poll with 2 to
  10 different options, a question of at most 255 characters and options of at most 100, anonymous unless asked
  otherwise; the line that says an agent sent it is added to the question after one space unless the account turned it
  off, and the question plus the line must fit 255 characters. Line breaks and repeated spaces in a question or an option
  become one space. `poll_read` reads its results and the plugin never votes.
  `telegram.invite` adds
  one person to one existing group or supergroup, never to a channel and never a bot, and the plugin never creates,
  joins or leaves a group. All three pairs plan first, commit once by `{ planId }`, ask at every access level and emit
  `changed` with reason `schedule`, `schedule_cancel`, `poll` or `invite`.
- **Fixed terms and a decision:** `AGENTS.md` has the Names table with personal account, Telegram registration (shared or
  own) and account. The decision record in `docs/decisions/0001-personal-accounts-only.md` says the plugin serves
  personal accounts only and that bots belong to another product.
- **Tests, fixture and docs:** the unit, conformance and host suites cover sign-in and disconnect, the real adapter
  over stub clients, the reads, the three sources, the watch and all twelve action pairs through the fake with two
  accounts, the provider boundary, the fixed terms, the pinned port members and fixture safety. The fixture is recorded
  from the fake port with `npm run fixtures` and records status, probe, the three sources' pages, probes, detail and
  suggest answers, scheduled list, poll read and file read answers, account cursor refusals, every action's preview and
  commit, the non-local grant cases and the `changed` event. Recording from a real account needs a signed-in account
  with `npx plugin-kit record --account <alias>`; nobody has run it. The docs, skill and README describe only what the
  plugin does now.
- **Two skills, tests and packaging:** `telegram` is the main skill and `telegram-search` is the find and read
  workflow. The skills tests pin both skills' frontmatter and bodies, that both describe plan then commit, the
  recipient rules and the denied feeds, that every `tools.telegram` name and every backticked name shaped like a
  method (`plan_`, `commit_`, `_list`, `_read`, `status`, `probe`, `search`) is declared in the manifest and the main
  skill names every method, and that neither skill holds a contraction or an em or en dash. The host skills test pins
  that both load in a real OpenCode 2.5.1 host, and the pack check expects both skill files.
