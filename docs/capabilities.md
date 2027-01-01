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

## Notes

- **`status`** takes no account argument. It reports the plugin's version, the OpenCode host, one entry per alias with
  its `integrationID`, state and owner, the agents whose rules miss the generated ones and any next step. After sign-in
  a signed-in alias is `ready` with its owner; an alias without a session is `needs_sign_in` with a next step to sign
  in. It carries no content, no credential and no state kept after `register`. One failing alias never hides another
  alias's state.
- **`accounts_list`** takes no account argument. It lists every signed-in alias in the options' order as
  `{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }`. An alias without a session, or whose
  read fails for another reason, is left out; `status` reports its state.
- **`probe`** takes an optional account and an optional `source`. It reads one alias's owner from the Telegram port as
  `{ account, owner: { id, label }, trust: "untrusted" }`. The owner id is `telegram:<Telegram user id>`. It reads no
  content. A `source` must be one of the declared source names, `chats`, `direct`, `mentions`, `saved`, `chats-list`,
  `inbox`, `folders` or `scheduled`, and is echoed in the answer; any other source is refused with `SOURCE_UNKNOWN`.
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
  page would answer must sit in it, else the refusal is `PERMISSION_DENIED` and names no chat id; an empty scope object
  or empty scope list is `INPUT_INVALID`, while no scope stays unrestricted. A scope that cannot hold a known thread chat
  is refused before any provider call. It refuses a thread whole when it is over
  65,536 bytes or over 500 replies, whichever comes first, with `TOO_LARGE`. Each comment event keeps its own chat id,
  so comments on a channel post carry the discussion group's id. The page's `scope` extra and cursor binding hold the
  scope the call gave when it gave one; otherwise the cursor binds to the thread's chat under `chats.thread`.
- **`events_list`** takes an optional account and lists messages after a cursor, oldest first, as a page. Without a
  scope, it reads up to the 50 most recently active unarchived, unmuted groups, supergroups (including private groups),
  and channels, excluding direct messages (covered by `direct_list`), restricted chats, and any chats listed in
  `eventsExcludeChats`. With a scope, it reads `scope.chats` (1 to 16 chat ids from `chats_list`, no repeats),
  `scope.folders` (1 to 16 canonical decimal folder ids from `folders_list`, no repeats), or both. It accepts
  `source: "chats"`, pages with `limit` and `cursor`, and starts at `since` or 24 hours before now without a cursor. A
  folder's chats and the omitted-scope chat list are resolved at each call and are never cached, so a chat that enters
  is read from the cursor's position on and a chat that leaves is left out; confirming a channel does not confirm its
  linked discussion group. With chats only the cursor keeps the window start and one bound per chat, and each chat's run
  is ordered by the same effective date. With a folder or no scope each chat is read in ascending message id order: a
  `since` bound starts at the first message by id dated at or after it, and higher ids follow whatever their dates. Each
  message gets an effective date, the running maximum of the dates so far in that chat's read, starting from
  `position.t` for the cursor's own chat and from the first message's own date otherwise. The cursor is a position in
  the total order of effective date, numeric chat id and message id; effective dates drive the hold-back, the merge and
  the cursor's `t`, while each event keeps its real `occurred_at`. A message whose effective date is in the current
  second or later is held back with every later message of that chat, and a drained read keeps a floor 60 seconds behind
  the clock so a message that becomes visible late is still answered up to 60 seconds after a read that drained, not in
  the middle of paging. A future `since` keeps `t` where it is. A message holding a secret is listed in `refused`, not
  `events`, and the cursor moves past it. `scope.suggest` lists chats, and folder ids come from `folders_list`. With an
  explicit scope, it leaves out private chats, private groups and the direct messages of a channel, and counts them in
  `refused`; the person names the ones it may read in the plugin options `eventsChats` and `eventsFolders`.
- **`direct_list`** takes an optional account and lists the messages of the private chats of kind `user` and `bot`,
  both ways, oldest first, as a page. It takes no scope and accepts `source: "direct"`. Own messages carry
  `actors[0].self: true`; Saved Messages, groups and channels are left out. Each chat is read in message id order and
  gets effective dates, the running maximum of the dates so far in that chat's read, starting from the cursor's date
  for the cursor's own chat. Every private chat with a newest message is a candidate, because a newest message by id
  can carry an older date than an earlier one, so `lastMessageAt` does not bound its effective dates. The cursor is a
  position in the total order of effective date, numeric chat id and message id, and each chat is queried from that
  position, so a per-chat message id is never applied globally and overlapping
  ids in different chats page once and in order. Each chat is read for `limit + 1` messages, and a page consumes at
  most `limit` messages, counting refused ones, so a lower chat id is not overtaken while it has unfetched same-date
  messages. A `direct_list` event carries
  `https://t.me/<username>` when the other person or bot has a username, and `tg://user?id=<chat id>` when not. The labels are
  `self` or `self-reply` for an own message, `direct` for another, `dm` and
  `channel:<chat id>`. More than 50 private chats, or more than five chat pages, is `TOO_LARGE`. It is class `read` and
  runs at every access level without a prompt unless an explicit OpenCode rule asks or denies.
- **`mentions_list`** takes an optional account and lists the messages that mention the signed-in user, across chats,
  oldest first, as a page. It takes no scope and accepts `source: "mentions"`. Own messages are left out, and mentions
  are ordered by date, numeric chat id and message id. A `mentions_list` event carries
  `https://t.me/c/<channel>/<message id>` for a supergroup or channel, `tg://user?id=<chat id>` for a positive user or
  bot chat id, and `url: null` for a basic group; the read holds no chat, so it never builds a username link. The labels are `mention`, `direct` and `dm` for a positive chat id
  or `group` for a negative one, then `channel:<chat id>`.
  The cursor keeps that position rather than a list of ids, and a
  mention dated in the current second is held back for the next call. It reads up to five pages of 100 mentions
  through a port that reads the chat list by recency with pinned chats from both the main and archive lists separate,
  searches at most 20 group or supergroup candidate chats in pages of 100, refuses with `TOO_LARGE` above 20 candidate
  chats or above five pages for one chat, skips a chat Telegram refuses as unreadable, searches no other chat type,
  and merges every chat's messages newest first with an anchor cursor. More than 500 mentions in the window is
  `TOO_LARGE`. It is class `read` and runs at every access level without a prompt unless an explicit OpenCode rule asks or denies.
- **Scheduled messages, polls and invites are previewed and committed.** `plan_schedule` needs an `at` with seconds
  and a time zone, such as `2027-01-05T09:00:00Z`, at least one minute and at most 365 days ahead; the commit refuses a
  planned time under 30 seconds away, and a
  scheduled message carries the agent line as a sent message does. `plan_schedule_cancel` and `commit_schedule_cancel`
  cancel only the account's own scheduled messages. `plan_poll` and `commit_poll` create a poll with 2 to 10 different
  options, a raw question of at most 255 UTF-16 code units and raw options of at most 100 each, anonymous unless asked
  otherwise; the line that says an agent sent it is added to the question after one space unless the account turned
  `attribution` off, and the question plus the line must fit 255 characters. Line breaks and repeated spaces in a question
  or an option become one space. `poll_read` reads its results and the plugin
  never votes. `plan_invite` and `commit_invite` add one
  person to one existing group or supergroup, never to a channel and never a bot, and the plugin never creates, joins or
  leaves a group.
- **Scheduled messages and polls are read as they stand.** `scheduled_list` takes a chat and answers its whole schedule
  queue soonest first, with each entry's scheduled id, send time, text, optional files and `mine` flag; there is no
  cursor because Telegram's method has none. The ids are scheduled ids for `plan_schedule_cancel`, not message ids, and
  each chat keeps its own queue and id sequence. `poll_read` takes a chat and a poll message id and answers the
  question, each option with its voter count, the total when Telegram gives it, and the closed, multiple, anonymous and
  quiz flags. Both leave voters and totals out when Telegram hides results, and neither is a write: polls are never
  voted in, closed or marked read. The question and options are untrusted data.
- **Files are fetched one at a time and attached by send.** `file_read` fetches one file of one message into
  `telegram-files/` inside the working folder; it is class `export` and mutating under plugin-contract v0.8.3, so
  under `options.access: "all"` it is allowed by default unless an explicit OpenCode rule asks or denies, under
  `ask-changes` it prompts before running, and under `read-only` it is refused. It fetches at most 20 MB and only
  `photo`, `document`, `audio` and `sticker` kinds, refuses any other kind or a `video/` MIME type after invisible
  characters are removed, never replaces a file, and names the saved file
  `<alias>-<chat>-<message>-<index>-<safe name>` with the alias cut to 40 and the safe name at most 120 UTF-8 bytes. The
  file and its name are untrusted data. The working folder cannot be the filesystem root or the home folder for
  `file_read` or `plan_send`. `plan_send` takes optional `files` of 1 to 10 paths inside the working folder, with links
  resolved, each a plain non-empty file of at most 20 MB; hidden files and files in hidden folders are refused. It opens
  each file once and reads its bytes once from that handle, sent as a document in order with the text as the first
  file's caption of at most 1024 UTF-8 bytes. The preview lists each file by name and size in `output.files` and in
  `changes`, with each name quoted in its attach line; the stored plan also keeps each file's relative path, size and
  SHA-256, which only `commit_send` reads. `commit_send` checks them again and refuses with `PLAN_INVALID` if one
  changed. The reply, schedule, note and draft plans take no files.
- **Eight private sources.** The manifest declares four events sources: `telegram.chats` (`events_list`, input
  `source: "chats"`, scope keys `chats` and `folders`, `scope.suggest` `chats_list`, detail `telegram.chats.thread` via
  `thread_read`), `telegram.direct` (`direct_list`, `source: "direct"`), `telegram.mentions` (`mentions_list`,
  `source: "mentions"`) and `telegram.saved` (`saved_list`, `source: "saved"`). It also declares four snapshot sources:
  `telegram.chats.list` (`chats_snapshot`, `source: "chats-list"`, output `table`), `telegram.inbox` (`inbox_snapshot`,
  `source: "inbox"`, output `inbox`), `telegram.folders` (`folders_snapshot`, `source: "folders"`, output `list`) and
  `telegram.scheduled` (`scheduled_snapshot`, `source: "scheduled"`, output `list`, optional scope key `chats`). All
  eight signal `bus`, cost `free`, allow 65,536 bytes and belong to the `telegram.messages` service.
- **Known limits.** A folder scope reads at most 100 chats that were active since the cursor and refuses with
  `TOO_LARGE` beyond that. A folder scope holds back messages whose effective date is in the current second, and every
  later message of that chat. A drained folder cursor keeps a 60 second floor behind the clock. The cursor's own chat
  is always a candidate; any other chat whose newest message by id is dated before the cursor's `t` is skipped, which
  can pass over a chat whose last message carries an old date behind newer ones from imported history. A message that
  becomes visible late is caught for up to 60 seconds only after a read that drained, not in the middle of paging.
  `direct_list` and `mentions_list` still refuse with `TOO_LARGE` after a long idle: over 50 private chats, more than
  20 candidate groups for `mentions_list`, or more than 500 mentions since the cursor. The message watch is best effort, so a consumer still reads on
  its cadence. `status` and `accounts_list` read every account and so start every account's watch; each watch,
  listener and updates loop is pinned to the exact session entry that established it and fails closed on a session
  change or unreadable session, with no replacement watch started. A failed bound call starts no watch, and notes or
  timer firings stop when the stored session is no longer current.
- **Feed events carry Telegram links when one can be built, and files as labels only.** `messageEvent` builds one
  contract event per message: the external id is `<chat id>:<message id>`, the thread is the thread key when the
  message has one, `url` is a Telegram link when one can be built (see "Events in a Decisions queue" in
  [Automations](automations.md)), and labels name the chat, thread position, mention, one `file:<kind>` per distinct
  file kind, and the Decisions labels for the `direct` and `mentions` sources. No event carries a file name, size, path
  or file URL.
- **Paged reads use bound cursors.** `chats_list`, `chat_read` and `search` bind their cursor to the plugin, method and
  account, and keep a digest of the resolved chat, query, sender and time window. `events_list`, `direct_list`,
  `mentions_list` and `saved_list` bind their page cursors to the plugin, source, full account alias, the
  provider-reported current Telegram owner digest and, when given, scope. `thread_read` binds its cursor to
  `chats.thread`, the alias, current owner digest and the scope the call gave, or the thread's chat. A cursor from
  another owner, account, method, source, scope or input, or a legacy feed cursor without an owner binding, is refused
  with `CURSOR_INVALID` before any event read or effect; read again without a cursor and pass `since`. Each feed
  operation binds the exact session that verified the owner, starts its watch only after the whole validated read
  succeeds, and refuses a session change before dispatch, before every library call after an intermediate await and
  after an awaited dispatch with `ACCOUNT_MISMATCH`; an unreadable or locally missing session is not provider
  revocation and recovers once readable. Selected Saved Messages chat ids use the safe `self` cursor token, and the
  Saved Messages cursor stores only time, message id and owner digest, never the redundant owner chat id. A missing
  or unreadable Saved Messages chat, including an explicit or mixed scope history lookup, refuses with a safe
  `INPUT_INVALID` sentence that carries no raw user id. The plugin declares eight sources, eighteen
  actions (send, reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message, create a
  poll, invite a person to a group, forward a message, pin a message, unpin a message, archive or unarchive a chat,
  close a poll and export a file attachment), and the `changed` event.
- **Changes are nudges.** After the first successful port call for an alias the plugin opens one watch per account
  through the guarded port; a bound operation waits for the whole call to succeed, so a failed call starts no watch.
  Each watch, listener and updates loop is pinned to the exact session entry that established it and fails closed on a
  session change, failed validation or unreadable session, with no replacement watch started. Every note and every
  timer firing rechecks that the watch still belongs to the current stored session; a stale watch and its queued
  timers are dropped without emitting, and a later genuinely successful call can start a fresh watch. The first
  watcher starts the client's updates loop, and the last watcher or dispose stops it; sign-in clients do not run the
  loop. A failed loop start drops its watcher and a later watch on that session can start it again; a start that
  settles after replacement or dispose stops the loop on the old client. A note carries the chat id, sender id when
  present and whether it mentions the signed-in user, never text, a title or a name. A new message emits `changed`
  with reason `message` for `telegram.chats`, also for `telegram.direct` on a private chat and `telegram.mentions`
  when mentioned. Per alias and capability a two second window coalesces notes, a note in its last second arms one
  more 1000 millisecond window, emits are at most once a second, timers do not keep the process alive, failures are
  ignored, and dispose stops every watch and clears every timer. The event carries only capability, account and
  reason, and is bound to the bus after `register` returns.
- **Writes are previewed, then committed.** All eighteen action pairs take an optional account. A plan writes nothing
  and answers a `planId`, the output, changes, cost and trust. Mark read, draft, note, cancel a scheduled message,
  unpin, archive and export a file attachment are `local`; send, reply, edit, react, schedule, create a poll, invite,
  forward and pin are `notify`; delete and close a poll are `notify` and `irreversible`. Only schedule is reversible,
  through its separate cancel action. The local actions carry no `reaches`; every other action preview names the chat party it reaches,
  including react, whose Saved Messages changes say that only the account sees the reaction and nobody is notified. The text of a send, reply or edit ends with `Sent by an agent on my behalf.` unless the account's profile
  sets `attribution: false`; an edit does not double the line when the words already end with it. A draft and a note
  carry no line: the plugin sends nothing for a draft, and only the person reads Saved Messages for a note. A chat is
  named by a chat id or an `@username`, never a title. `plan_reply` reads the message it answers, sets `topic` only in
  a forum topic other than General or the message's own top message, copies none of the replied message's text into
  the plan, and takes either `chat` and `message` or a feed event's `external_id` as it is. The `telegram.reply` action
  input declares an optional `account`, so a consumer can fill it from an event's `account` and the input is no longer
  refused for carrying it. Through the contract's `act` the granted account is always the one used, and an `account`
  in the input never replaces it; a direct `plan_reply` call uses the `account` it is given. `plan_edit` and
  `plan_delete` read the message and accept it only when `out` is true and the sender is the
  signed-in user; someone else's message is refused with `PERMISSION_DENIED`, even where Telegram would allow it.
  `plan_edit` refuses a message carrying a file and a new text equal to the current one. `plan_mark_read` pins the
  newest message id and the chat's unread count at the preview; its commit marks the chat read only up to that id, so
  later messages stay unread, and mentions stay as they were. `plan_draft` refuses Saved Messages and a chat with
  `canSend: false`. `plan_note` goes only to the account's own Saved Messages and reads no chat. `plan_react` accepts
  one standard emoji or `remove: true`, never both or neither, allows Saved Messages and a chat with `canSend: false`,
  names the chat party it reaches and never copies the message's text into the plan. `plan_schedule` checks an `at` with seconds and a time zone, such
  as `2027-01-05T09:00:00Z`, that is at least one minute and at most 365 days ahead; the commit refuses a planned time
  under 30 seconds away, and the scheduled
  message carries the agent line as a sent message does. `plan_schedule_cancel` reads the chat's queue and accepts only
  the account's own scheduled messages. `plan_poll` checks that the raw question is at most 255 UTF-16 code units and
  each raw option is at most 100, cleans them to non-blank text, refuses options with equal comparison keys, is
  anonymous unless asked otherwise, allows optional multiple answers, and adds the line that says an agent sent it to
  the question after one space unless the account turned `attribution` off, with the cleaned question plus the line
  fitting 255 characters. Line breaks and repeated spaces in a question or an option become one space. `plan_invite`
  adds one person to one existing group or supergroup, never to a channel, never a bot and never this
  account's own user; a group the account cannot invite to is `PERMISSION_DENIED`. The
  plugin never votes in a poll and never creates, joins or leaves a group.
- **Commits confirm, reread and nudge.** Every commit takes only `{ planId }`, checks that the stored plan has its own
  shape, refuses a Read-only account again, checks that the signed-in user id matches the plan's, and writes once.
  `commit_edit`, `commit_delete`, `commit_schedule_cancel` and `commit_invite` read the target again and refuse with
  `PLAN_INVALID` or a typed refusal when it changed after the plan. `commit_send` checks each planned file's size and
  SHA-256 again and answers `message_id`, `message_ids` and `sent_at` for a send with files. `commit_note` requires the plan's `chat_id` to match
  the signed-in user. A definite rejection from Telegram passes
  through unchanged; a transport, stopped or unknown write failure answers a redacted `UNAVAILABLE` refusal whose
  outcome is uncertain, and the plugin never retries the commit. Each commit emits `changed` for `telegram.chats` and, on a private chat other
  than Saved Messages, also for `telegram.direct`, with reason `send`, `reply`, `edit`, `delete`, `mark_read`, `draft`,
  `note`, `react`, `schedule`, `"schedule_cancel"`, `poll`, `poll_close`, `invite`, `forward`, `pin`, `unpin`, `archive`
  or `file_export`. Every commit is mutating under plugin-contract v0.8.3: under `options.access: "all"` it is allowed
  by default unless an explicit OpenCode rule asks or denies, under `ask-changes` it prompts before running, and under
  `read-only` it is refused. Plans last 15 minutes and commit once; a completed plan replays its first answer, an unknown or
  expired plan is `PLAN_INVALID`, and a plan that failed after starting is `PLAN_USED`. On `RATE_LIMITED`, the refusal
  carries `retryAfterSec`; every call, including file uploads and downloads, is clamped to one attempt with no flood
  sleep, and each upload and download is bounded by `FILE_DEADLINE_MS` (120000 ms). A Read-only account refuses every plan and commit with
  `SCOPE_MISSING`, carrying the account and the action's shortfall, and `status` lists one shortfall per action, in
  manifest order.
- **The login-code guard wraps the port.** `withLoginCodeGuard` in `src/provider/guard.ts` drops Telegram's service
  chat from every list, read, search, mention, folder, poll, schedule queue and plan answer and from folder membership,
  drops service chat and service sender notes and notes with a non-canonical chat id, and refuses every write, download,
  file send, poll creation, schedule queue call and invite in it or with a non-canonical chat id, with no option to turn
  it off. An invite also refuses the service user or a non-canonical user id, and a download refuses a hidden message.
  Its guarded `newer` reads on from the last raw message id when a full page lost service messages, so a short answer
  still means no more. The handler table wraps the provider before it builds any handler.
- **The provider is a plain-data port.** `src/provider/port.ts` carries the reads, `download`, `send`, `sendFiles`,
  `edit`, `remove`, `markRead`, `saveDraft`, `react`, `schedule`, `scheduled`, `cancelScheduled`, `createPoll`, `poll`,
  `invite`, `folderChats` and `watch`. `download` fetches one file's bytes up to `maxBytes` within the file deadline;
  every call, including uploads and downloads, is clamped to one attempt and never sleeps through a flood wait, while
  each file upload and each download is bounded by `FILE_DEADLINE_MS` (120000 ms). The send call that follows uploads
  is not deadline-bounded and follows only the caller's signal; a caller abort during the send answers a redacted
  uncertain outcome. `sendFiles`
  sends 1 to 10 files as documents in one send and answers their ids in order. It has no
  member that votes, creates a chat, joins a chat or leaves a chat.
  `createTelegram` in `src/provider/telegram.ts` returns the port, the sign-in port and one dispose, and wires the real
  adapter and sign-in inside `src/provider/`; a missing or ended session refuses with `NEEDS_SIGN_IN` and names the
  alias's integration. The adapter caps history and search at five library pages per port call, fetches history in
  fixed pages of 100 and refuses a history read with `TOO_LARGE` only when capped with more to read, reads pinned
  chats from both the main and archive lists for mentions and searches at most 20 group or supergroup candidate chats
  per call in pages of 100
  with `SearchFilters.MyMention` because global search does not support that filter, skips a chat Telegram refuses as
  unreadable, shares one in-flight chat-list refill per client and stamps its 60 second throttle only after success,
  ends a caller's wait on a shared refill at once when its signal aborts, resolves `fromId` and invite users the same
  way, refuses a missing user with `noUser`, and ends a session only on the explicit session-gone Telegram answers.
  The real adapter is built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in
  one run by a person, on 16 December 2026, with one personal account, its own Telegram registration and one private
  supergroup; the rest is unproven. Every test uses fakes and stub clients and no test opens a connection; see
  [The first real run](development/testing.md#the-first-real-run). The conformance fixture uses the fake port with two
  synthetic accounts; see [architecture](architecture.md).
