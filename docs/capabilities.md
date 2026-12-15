# Capabilities

Every method, source, action and bus event the manifest declares.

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
| `thread_read` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `events_list` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `direct_list` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `mentions_list` | read | optional | `account.read`, `messages.mentions` |
| `plan_send` | read | optional | `account.read`, `chats.list` |
| `commit_send` | send | optional | `account.read`, `messages.send` |
| `plan_reply` | read | optional | `account.read`, `chats.list`, `messages.read` |
| `commit_reply` | send | optional | `account.read`, `messages.send` |

### Sources

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|

### Actions

| Action | Effect | Preview | Commit |
|---|---|---|---|
| `telegram.send` | notify | `plan_send` | `commit_send` |
| `telegram.reply` | notify | `plan_reply` | `commit_reply` |

### Bus events

`rpc.telegram.changed`
<!-- /generated:capabilities -->

## Notes

- **`status`** reads no account. It reports the plugin's version, the OpenCode host, one entry per alias with its
  `integrationID`, state and owner, the agents whose rules miss the generated ones and any next step. It carries no
  content, no credential and no state kept after `register`. One failing alias never hides another alias's state.
- **`accounts_list`** reads no account. It lists every signed-in alias in the options' order as
  `{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }`. An alias without a session, or whose
  read fails for another reason, is left out; `status` reports its state.
- **`probe`** takes an optional account. It reads one alias's owner from the Telegram port as
  `{ account, owner: { id, label }, trust: "untrusted" }`. The owner id is `telegram:<Telegram user id>`. It reads no
  content. The plugin has no source yet, so any `source` is refused with `SOURCE_UNKNOWN`.
- **`chats_list`** takes an optional account and lists that account's chats by recency as
  `{ options: [{ id, label, kind, username?, unread, mentions, lastMessageAt? }], next?, trust: "untrusted" }`. It
  reads no message. `source`, when given, must be `chats`.
- **`folders_list`** takes an optional account and lists its folders as
  `{ options: [{ id, label }], trust: "untrusted" }`. `source`, when given, must be `chats`.
- **`chat_read`** takes an optional account and reads one chat's messages newest first as
  `{ chat: { id, kind, title, username? }, messages, next?, trust: "untrusted" }`. The chat is matched by id,
  `@username`, `me` or title under the documented matching rules; an ambiguous title is refused with its candidates.
  `since` and `until` limit a UTC window and `from` filters one sender. It reads `limit + 1` messages to learn whether
  an older page exists, and it never marks the chat read. Files appear as metadata only: kind, name, MIME type and
  size.
- **`search`** takes an optional account and searches messages inside one chat or across chats newest first as
  `{ messages, next?, trust: "untrusted" }`. `from` needs `chat`. Files are metadata only.
- **`thread_read`** takes an optional account and reads one reply thread, forum topic, channel post's comments or reply
  chain whole, oldest first, as a page with `more: false`. Enter with `chat` and `message`, or with `fields.thread`
  from a listed event. When `scope.chats` is given, every chat of the messages the page would answer must sit in it,
  else the refusal is `PERMISSION_DENIED` and names no chat id; an empty `scope.chats` list is `INPUT_INVALID`, while
  `scope: {}` or no scope stays unrestricted. It refuses a thread whole when it is over 65,536 bytes or over 500
  replies, whichever comes first, with `TOO_LARGE`. Each comment event keeps its own chat id, so comments on a channel
  post carry the discussion group's id. The page's `scope` extra and cursor binding hold the scope the call gave when it
  gave one; otherwise the cursor binds to the thread's chat under `chats.thread`.
- **`events_list`** takes an optional account and lists the messages of `scope.chats` (1 to 16 chat ids, no repeats)
  after a cursor, oldest first, as a page. It accepts `source: "chats"`, pages with `limit` and `cursor`, and starts
  at `since` or 24 hours before now without a cursor. A message holding a secret is listed in `refused`, not `events`,
  and the cursor moves past it.
- **`direct_list`** takes an optional account and lists the messages of the private chats of kind `user` and `bot`,
  both ways, oldest first, as a page. It takes no scope and accepts `source: "direct"`. Own messages carry
  `actors[0].self: true`; Saved Messages, groups and channels are left out. More than 50 candidate chats, or five chat
  pages that do not reach the window start, is `TOO_LARGE`. It declares `effect: "deny"` until a rule allows it.
- **`mentions_list`** takes an optional account and lists the messages that mention the signed-in user, across chats,
  oldest first, as a page. It takes no scope and accepts `source: "mentions"`. Own messages are left out, and mentions
  are ordered by date, numeric chat id and message id. The cursor keeps that position rather than a list of ids, and a
  mention dated in the current second is held back for the next call. It declares `effect: "deny"` until a rule allows
  it.
- **Feed events carry files as labels only.** `messageEvent` builds one contract event per message: the external id is
  `<chat id>:<message id>`, the thread is the thread key when the message has one, labels name the chat, thread
  position, mention and one `file:<kind>` per distinct file kind. No event carries a file name, size, path or URL, and
  every event's `url` is `null`.
- **Paged reads use bound cursors.** `chats_list`, `chat_read` and `search` bind their cursor to the plugin, method and
  account, and keep a digest of the resolved chat, query, sender and time window. `events_list`, `direct_list` and
  `mentions_list` bind their page cursors to the plugin, source, account and, when given, scope. `thread_read` binds
  its cursor to `chats.thread`, the account and the thread's chat. A cursor from another account, method, source, scope
  or input is refused with `CURSOR_INVALID`. The plugin declares two actions, send and reply, and the `changed` event;
  it declares no source yet, so the three sources and their rules are not bound yet.
- **Writes are previewed, then committed.** `plan_send` and `plan_reply` take an optional account, write nothing and
  answer a `planId`, the account, the chat, the exact text, who it reaches, changes, cost and trust. The text ends with
  `Sent by an agent on my behalf.` unless the account's profile sets `attribution: false`. A recipient is a chat id or
  an `@username`, never a title, and one send or reply reaches one recipient. `plan_reply` also reads the message it
  answers, sets `topic` only in a forum topic other than General or the message's own top message, and copies none of
  the replied message's text into the plan. `commit_send` and `commit_reply` take only `{ planId }`, check the account is
  still signed in as the same Telegram user, send exactly the planned text once, and emit `changed` with reason `send`
  or `reply` for `telegram.chats` and, on a private chat, `telegram.direct`. Plans last 15 minutes and commit once; a
  completed plan replays its first answer, an unknown or expired plan is `PLAN_INVALID`, and a plan that failed after
  starting is `PLAN_USED`. On `RATE_LIMITED` the refusal carries `retryAfterSec` and the plugin never retries. A
  Read-only account refuses every plan and commit with `SCOPE_MISSING`, carrying the account and the action's
  shortfall, and `status` lists a shortfall per action, in manifest order.
- **The login-code guard wraps the port.** `withLoginCodeGuard` in `src/provider/guard.ts` drops Telegram's service
  chat from every list, read, search, mention and plan answer and refuses a send or reply to it, with no option to turn
  it off. The handler table wraps the provider before it builds any handler.
- **The provider is a plain-data port.** `createTelegram` in `src/provider/telegram.ts` has no sign-in yet, so every
  method, including `send`, refuses every alias with `NEEDS_SIGN_IN` and names the alias's integration. The tests and
  the conformance fixture use the fake port with two synthetic accounts; see [architecture](architecture.md).
