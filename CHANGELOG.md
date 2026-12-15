# Changelog

## 0.0.0 (unreleased)

The repository becomes the Telegram plugin skeleton with reads and confirmed send and reply actions.

- **Integration accounts:** `accounts.via` is `integration`, with one OpenCode integration per alias named `telegram`
  for `default` and `telegram-<alias>` for others. The profile declares `access` (`read` or `write`, default `write`)
  and `attribution` (default `true`). Both take effect for writes: a `read` account is Read-only, and
  `attribution: false` removes the agent line. Sign-in arrives with a later change; until then each integration
  registers with no auth method and every alias reports `needs_sign_in`.
- **The Telegram port and the login-code guard:** `src/provider/port.ts` is a plain-data port with the reads and
  `send(alias, { chat, text, replyToId?, topicId? }, signal)`. `createTelegram` refuses every method with
  `NEEDS_SIGN_IN` and a next step that names the alias's integration. `withLoginCodeGuard` drops the service chat
  from every answer and refuses a send or reply to it. The fake in `test/support/fake.ts` holds two synthetic accounts,
  `personal` and `work`, records every call, keeps sent messages per instance and refuses a missing reply target. The
  plugin names no Telegram library and no Telegram address.
- **Reads:** `status`, `accounts_list`, `probe`, `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`,
  `events_list`, `direct_list` and `mentions_list`. Reads never mark a chat read, list files as metadata only, screen
  secrets in feeds, bind cursors to their account and scope, and keep the login-code service chat out.
  `direct_list` and `mentions_list` declare `effect: "deny"` until a rule allows them.
- **Sources and nudges:** the manifest declares three private events sources, `telegram.chats` read by `events_list`,
  `telegram.direct` read by `direct_list` and `telegram.mentions` read by `mentions_list`. `events_list` and
  `thread_read` accept `scope.chats`, `scope.folders` or both; a folder means the chats in it at each call, confirming a
  channel does not confirm its linked discussion group, and a folder cursor is a bound total-order position. Each chat
  is read in ascending message id order, with an effective date that is the running maximum of the dates so far in that
  chat's read; events keep their real dates. A folder scope reads at most 100 active chats since the cursor, holds back
  messages whose effective date is in the current second with every later message of that chat, and keeps a 60 second
  floor behind the clock on a drained cursor; `direct_list` and `mentions_list` still refuse with `TOO_LARGE` after a
  long idle. After the first successful port call for an alias one guarded watch feeds content-free `changed`
  nudges, coalesced by a two second window, and `scope.suggest` lists chats while folder ids come from `folders_list`.
  `probe` accepts a declared source name and refuses any other with `SOURCE_UNKNOWN`.
- **Send and reply actions:** `plan_send` and `commit_send` form `telegram.send`; `plan_reply` and `commit_reply` form
  `telegram.reply`. A preview resolves one recipient by chat id or `@username` from `chats_list`, never a title, and
  writes nothing. A reply preview reads the message it answers, carries a forum topic only when one applies and never
  copies the replied message's text into the plan. The previewed text ends with `Sent by an agent on my behalf.` unless
  the account sets `attribution: false`, and both actions enforce the 4096-character limit. A commit takes only
  `{ planId }`, asks at every access level, sends once, checks the signed-in user and emits `changed` with reason
  `send` or `reply`. Plans last 15 minutes and commit once. A Read-only account refuses every plan and commit with
  `SCOPE_MISSING`, and `status` lists one shortfall per action. On `RATE_LIMITED`, the refusal carries the wait and
  the plugin never retries.
- **Fixed terms and a decision:** `AGENTS.md` has the Names table with personal account, Telegram registration (shared or
  own) and account. The decision record in `docs/decisions/0001-personal-accounts-only.md` says the plugin serves
  personal accounts only and that bots belong to another product.
- **Tests, fixture and docs:** the unit, conformance and host suites cover the reads, the three sources, the watch and
  both action pairs through the fake with two accounts, the provider boundary, the fixed terms and fixture safety. The
  fixture records status, probe, the three sources' pages, probes, detail and suggest answers, account cursor refusals,
  the send and reply previews and commits, their grant cases and the `changed` event. The docs, skill and README
  describe only what the plugin does now.
