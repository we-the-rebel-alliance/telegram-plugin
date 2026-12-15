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
- **`probe`** takes an optional account and an optional `source`. It reads one alias's owner from the Telegram port as
  `{ account, owner: { id, label }, trust: "untrusted" }`. The owner id is `telegram:<Telegram user id>`. It reads no
  content. A `source` must be one of the declared source names, `chats`, `direct` or `mentions`, and is echoed in the
  answer; any other source is refused with `SOURCE_UNKNOWN`.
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
  from a listed event. `scope` accepts `chats`, `folders` or both, with the same 1 to 16 id rules as `events_list`;
  the chats the scope holds are the explicit chats plus every folder's chats at the call. Every chat of the messages the
  page would answer must sit in it, else the refusal is `PERMISSION_DENIED` and names no chat id; an empty scope list
  is `INPUT_INVALID`, while `scope: {}` or no scope stays unrestricted. It refuses a thread whole when it is over
  65,536 bytes or over 500 replies, whichever comes first, with `TOO_LARGE`. Each comment event keeps its own chat id,
  so comments on a channel post carry the discussion group's id. The page's `scope` extra and cursor binding hold the
  scope the call gave when it gave one; otherwise the cursor binds to the thread's chat under `chats.thread`.
- **`events_list`** takes an optional account and lists the messages of `scope.chats` (1 to 16 chat ids from
  `chats_list`, no repeats), `scope.folders` (1 to 16 canonical decimal folder ids from `folders_list`, no repeats),
  or both, after a cursor, oldest first, as a page. It accepts `source: "chats"`, pages with `limit` and `cursor`, and
  starts at `since` or 24 hours before now without a cursor. A folder's chats are resolved at each call and are never
  cached, so a chat that enters the folder is read from the cursor's position on and a chat that leaves is left out;
  confirming a channel does not confirm its linked discussion group. With chats only the cursor keeps the window start
  and one bound per chat, and each chat's run is ordered by the same effective date. With a folder each chat is read in
  ascending message id order: a `since` bound starts at the first message by id dated at or after it, and higher ids
  follow whatever their dates. Each message gets an effective date, the running maximum of the dates so far in that
  chat's read, starting from `position.t` for the cursor's own chat and from the first message's own date otherwise.
  The cursor is a position in the total order of effective date, numeric chat id and message id; effective dates drive
  the hold-back, the merge and the cursor's `t`, while each event keeps its real `occurred_at`. A message whose effective
  date is in the current second or later is held back with every later message of that chat, and a drained read keeps a
  floor 60 seconds behind the clock so a message that becomes visible late is still answered up to 60 seconds after a
  read that drained, not in the middle of paging. A future `since` keeps `t` where it is. A message holding a secret is
  listed in `refused`, not `events`, and the cursor moves past it. `scope.suggest` lists chats, and folder ids come from
  `folders_list`.
- **`direct_list`** takes an optional account and lists the messages of the private chats of kind `user` and `bot`,
  both ways, oldest first, as a page. It takes no scope and accepts `source: "direct"`. Own messages carry
  `actors[0].self: true`; Saved Messages, groups and channels are left out. More than 50 candidate chats, or five chat
  pages that do not reach the window start, is `TOO_LARGE`. It declares `effect: "deny"` until a rule allows it.
- **`mentions_list`** takes an optional account and lists the messages that mention the signed-in user, across chats,
  oldest first, as a page. It takes no scope and accepts `source: "mentions"`. Own messages are left out, and mentions
  are ordered by date, numeric chat id and message id. The cursor keeps that position rather than a list of ids, and a
  mention dated in the current second is held back for the next call. It reads up to five pages of 100 mentions, so
  more than 500 mentions in the window is `TOO_LARGE`. It declares `effect: "deny"` until a rule allows it.
- **Three private events sources.** The manifest declares `telegram.chats` (`events_list`, input `source: "chats"`,
  scope keys `chats` and `folders`, `scope.suggest` `chats_list`, detail `telegram.chats.thread` via `thread_read`),
  `telegram.direct` (`direct_list`, `source: "direct"`) and `telegram.mentions` (`mentions_list`, `source:
  "mentions"`). All three signal `bus`, cost `free`, allow 65,536 bytes a page and belong to the `telegram.messages`
  service; their suggested cadences are 2, 2 and 5 minutes. `scope.suggest` lists chats, and folder ids come from
  `folders_list`.
- **Known limits.** A folder scope reads at most 100 chats that were active since the cursor and refuses with
  `TOO_LARGE` beyond that. A folder scope holds back messages whose effective date is in the current second, and every
  later message of that chat. A drained folder cursor keeps a 60 second floor behind the clock. The cursor's own chat
  is always a candidate; any other chat whose newest message by id is dated before the cursor's `t` is skipped, which
  can pass over a chat whose last message carries an old date behind newer ones from imported history. A message that
  becomes visible late is caught for up to 60 seconds only after a read that drained, not in the middle of paging.
  `direct_list` and `mentions_list` still refuse with `TOO_LARGE` after a long idle: over 50 private chats in the
  window, or more than 500 mentions since the cursor. The message watch is best effort, so a consumer still reads on
  its cadence. `status` and `accounts_list` read every account and so start every account's watch; a watch is not
  restarted after a session ends, which belongs with sign-in. `scope.suggest` lists chats, and folder ids come from
  `folders_list`.
- **Feed events carry files as labels only.** `messageEvent` builds one contract event per message: the external id is
  `<chat id>:<message id>`, the thread is the thread key when the message has one, labels name the chat, thread
  position, mention and one `file:<kind>` per distinct file kind. No event carries a file name, size, path or URL, and
  every event's `url` is `null`.
- **Paged reads use bound cursors.** `chats_list`, `chat_read` and `search` bind their cursor to the plugin, method and
  account, and keep a digest of the resolved chat, query, sender and time window. `events_list`, `direct_list` and
  `mentions_list` bind their page cursors to the plugin, source, account and, when given, scope. `thread_read` binds
  its cursor to `chats.thread`, the account and the scope the call gave, or the thread's chat. A cursor from another
  account, method, source, scope or input is refused with `CURSOR_INVALID`. The plugin declares three sources, four
  actions, send, reply, edit and delete, and the `changed` event.
- **Changes are nudges.** After the first successful port call for an alias the plugin opens one watch per account
  through the guarded port. A note carries the chat id, sender id when present and whether it mentions the signed-in
  user, never text, a title or a name. A new message emits `changed` with reason `message` for `telegram.chats`, also
  for `telegram.direct` on a private chat and `telegram.mentions` when mentioned. Per alias and capability a two second
  window coalesces notes, a note in its last second arms one more 1000 millisecond window, emits are at most once a
  second, timers do not keep the process alive, failures are ignored, and dispose stops every watch and clears every
  timer. The event carries only capability, account and reason, and is bound to the bus after `register` returns.
- **Writes are previewed, then committed.** `plan_send` and `plan_reply` take an optional account, write nothing and
  answer a `planId`, the account, the chat, the exact text, who it reaches, changes, cost and trust. The text ends with
  `Sent by an agent on my behalf.` unless the account's profile sets `attribution: false`. A recipient is a chat id or
  an `@username`, never a title, and one send or reply reaches one recipient. `plan_reply` also reads the message it
  answers, sets `topic` only in a forum topic other than General or the message's own top message, and copies none of
  the replied message's text into the plan. `commit_send` and `commit_reply` take only `{ planId }`, check the account is
  still signed in as the same Telegram user, send exactly the planned text once, and emit `changed` with reason `send`
  or `reply` for `telegram.chats` and, on a private chat, `telegram.direct`. Plans last 15 minutes and commit once; a
  completed plan replays its first answer, an unknown or expired plan is `PLAN_INVALID`, and a plan that failed after
  starting is `PLAN_USED`. On `RATE_LIMITED`, the refusal carries `retryAfterSec` and the plugin never retries. A
  Read-only account refuses every plan and commit with `SCOPE_MISSING`, carrying the account and the action's
  shortfall, and `status` lists a shortfall per action, in manifest order.
- **The login-code guard wraps the port.** `withLoginCodeGuard` in `src/provider/guard.ts` drops Telegram's service
  chat from every list, read, search, mention, folder and plan answer and from folder membership, drops service chat
  and service sender notes and notes with a non-canonical chat id, and refuses a send or reply to it, with no option to
  turn it off. Its guarded `newer` reads on from the last raw message id when a full page lost service messages, so a
  short answer still means no more. The handler table wraps the provider before it builds any handler.
- **The provider is a plain-data port.** `createTelegram` in `src/provider/telegram.ts` has no sign-in yet, so every
  method, including `send`, `folderChats` and `watch`, refuses every alias with `NEEDS_SIGN_IN` and names the alias's
  integration. The tests and the conformance fixture use the fake port with two synthetic accounts; see
  [architecture](architecture.md).
