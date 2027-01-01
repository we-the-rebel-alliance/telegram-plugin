# Architecture

## Layers

| Layer | Files | Does |
|---|---|---|
| Entry | `src/index.ts`, `src/wiring.ts` | `Plugin.define({ id, setup })`, `assertHost`, the skills, the account wiring and the shared `wireTelegram` call |
| Accounts | `src/accounts.ts` | one OpenCode integration per alias, through the contract's `accounts` module |
| Manifest | `src/manifest.ts` | reads `package.json` `capabilities` and checks it with the contract's validator |
| Skills | `src/skills.ts` | reads every `skills/<name>/SKILL.md` (the `telegram` main skill and the `telegram-search` find and read workflow), parses its YAML frontmatter (including `>` and `|` block scalars), checks it and registers it with `ctx.skill.transform` |
| Handlers | `src/handlers/` | one handler per method: the input, the answer schema, the description and the work; `schedule.ts`, `schedule-cancel.ts` and `scheduled-list.ts` hold the scheduled message handlers, `poll.ts`, `poll-read.ts` and `invite.ts` hold the poll and invite handlers, `file-read.ts` holds the file read and `folder.ts` the working folder rules for reading and sending files; `chats.ts` holds the documented matching rules, `messages.ts` builds the shared message shape, file metadata and thread keys, `events.ts` builds feed events, page cursors and total-order positions, `links.ts` builds a message's Telegram link, `scope.ts` parses and resolves the shared `chats` and `folders` scope keys, `folder-feed.ts` reads folder scopes, `inputs.ts` holds input and cursor checks, `access.ts` enforces the Read-only rule and builds shortfalls, `attribution.ts` adds the agent line, `recipients.ts` resolves write recipients and labels parties, `own.ts` checks own messages and scheduled messages and emits changed nudges, and `capabilities.ts` names the changed capabilities |
| Nudges | `src/nudges.ts` | turns guarded message watch notes into coalesced `changed` nudges on the late-bound bus |
| Provider | `src/provider/port.ts`, `src/provider/sign-in.ts`, `src/provider/telegram.ts`, `src/provider/adapter.ts`, `src/provider/client.ts`, `src/provider/connections.ts`, `src/provider/crypto.ts`, `src/provider/failures.ts`, `src/provider/sign-in-real.ts`, `src/provider/guard.ts` | the plain-data Telegram port, including `download`, `send`, `sendFiles`, `edit`, `remove`, `markRead`, `saveDraft`, `react`, `schedule`, `scheduled`, `cancelScheduled`, `createPoll`, `poll`, `invite`, `folderChats` and `watch`; `createTelegram`, which wires the per-alias connections, the real adapter and the real sign-in and returns the port, the sign-in port and one dispose, with its `noChat`, `noUser`, `noMessage`, `noFile`, `fileTooLarge`, `tooWide`, `historyTooWide`, `mentionsTooWide`, `cannotWrite`, `cannotSendFiles`, `badFiles`, `cannotChange`, `badReaction`, `noScheduled`, `badScheduleTime`, `scheduleFull`, `cannotCancel`, `cannotPoll`, `badPoll`, `cannotInvite`, `cannotBeInvited`, `alreadyMember`, `mustWait` and sign-in refusals; and `withLoginCodeGuard`, which drops the login-code service chat from every answer, folder membership, poll, schedule queue and watch note, refuses a download of a message the guard hides, and refuses every write, download, file send, poll creation, schedule queue call and invite to it or with a non-canonical chat id, and an invite of the service user, with no option to turn it off |

The entry is deliberately thin. `assertHost` refuses a host outside the manifest's range before anything registers.
`register` from the contract wires doors 1 to 3: one agent tool per method in the `telegram` namespace, the same tools
in Code Mode, one RPC registration under `telegram`, the permission assertions on `<alias>:<operation>`, and the access
rules inserted into every agent. This repository never calls `ctx.tool`, `ctx.rpc` or `ctx.permission` itself.

## The call path

1. OpenCode loads `dist/index.js` through the package's `./server` export and calls `setup(ctx)`.
2. `assertHost` starts on any OpenCode version and refuses only when a required host function is missing, which it names. `status` reports a version other than the tested ones as untested.
3. The account wiring in `src/accounts.ts` adds one integration per alias through `ctx.integration.transform`, named
   `telegram` or `telegram-<alias>`, with one auth method, `Phone number and login code`, whose form asks for the phone
   number, the two-step password when the account has one and the person's own Telegram registration when neither
   the environment nor the host's connector broker supplies a shared one; the form is rebuilt when the broker's answer
   changes.
4. `wireTelegram` builds the handler table with the guarded port observed by the message watch, calls `register`, then
   binds the returned bus to the watch. `register` checks the handler table against `capabilities.methods`, resolves the
   accounts from the options, generates the access rules into every agent, and registers the tools and the single RPC
   id.
5. `src/skills.ts` registers each `skills/<name>/SKILL.md` (the `telegram` main skill and the `telegram-search` find
   and read workflow) through `ctx.skill.transform`, because OpenCode does not discover a plugin's `skills/` directory
   on its own.
6. A call resolves the account, validates the input against the handler's schema, asserts the method's operations,
   runs the handler against the Telegram port, checks the answer and maps a failure to the contract's error table.
7. Disposing the plugin stops the skills, disposes the message watch before the registration, closes the accounts'
   sign-in attempts, cancels its timers, disposes the provider and disposes the shared registration source last.

## The provider

`src/provider/port.ts` is the one interface the handlers know. It answers plain data with no phone number: the signed-in
user, chats by recency, one chat, a chat's history and newer messages, one message, search, a thread, mentions,
folders, the chats one folder shows at the call, a watch of new-message notes, `download`, `send`, `sendFiles`, `edit`,
`remove`, `markRead`, `saveDraft`, `react`, `schedule`, `scheduled`, `cancelScheduled`, `createPoll`, `poll` and
`invite`. `download` answers one
file's bytes as a copy, at most `maxBytes`, and never answers a part of a larger file; `send` sends one text
message to one chat, optionally with a reply target and forum topic, and answers its id and time in Unix seconds;
`sendFiles` sends 1 to 10 files as documents in one send, with the caption on the first file, and answers their ids in
order and the time; `edit`
replaces one message's text and answers the edit time; `remove` deletes one message; `markRead` marks messages up to a
maximum id as read and says nothing about mentions; `saveDraft` replaces one chat's draft and sends nothing; `react`
sets or removes the signed-in user's own reaction on one message; `schedule` puts one text message in a chat's schedule
queue and answers its scheduled id and send time; `scheduled` answers one chat's whole schedule queue soonest first;
`cancelScheduled` takes one message out of the queue; `createPoll` sends one poll and answers its message id and time;
`poll` answers one message's poll and results as they stand, without voters or totals when Telegram hides them; and
`invite` adds one user to one existing group. The port has no member that votes, creates a chat, joins a chat or leaves
a chat. A note carries only chat id, sender id when present and whether
the message mentions the signed-in user; it has no text, title or name by type. `download` is the only member that
answers a file's bytes; a message still carries only metadata. `src/provider/telegram.ts` exports `createTelegram`, the
provider the plugin runs with, which returns the port, the sign-in port and one dispose. It also exports `noChat` for
a chat id the account cannot see, `noUser` for a person id the account cannot see, `noMessage` for a message a chat
does not have, `noFile` for a file position a message does not have, `fileTooLarge` for a file over the fetch limit,
`tooWide`, `historyTooWide` and `mentionsTooWide` for a read whose page cap ran out before its window, `badOffset` for
a page offset the port did not issue, `cannotWrite` for a chat the user may not write in, `cannotSendFiles` for a chat
the user may not send a file
in, `badFiles` for files Telegram does not accept, `cannotChange` for a message the user may not change, `badReaction`
for a reaction Telegram does not accept in a chat, `noScheduled` for a scheduled id a queue does not have,
`badScheduleTime` for a time Telegram does not accept, `scheduleFull` for a full schedule queue, `cannotCancel` for a
scheduled message the user may not cancel, `cannotPoll` for a chat that refuses a poll, `badPoll` for a question or
options Telegram does not accept, `cannotInvite` for a chat the user may not add members to, `cannotBeInvited` for a
user whose privacy settings refuse the add, `alreadyMember` for a user already in the group, `mustWait` for a wait
Telegram asked for, and the sign-in refusals in the same file. A missing session, an ended session or a missing shared
Telegram registration refuses with `NEEDS_SIGN_IN` and a next step that names the alias's integration; an unavailable or
malformed shared registration from the broker refuses with `UNAVAILABLE` and leaves the account signed in. The real adapter
in `src/provider/adapter.ts` answers every port method through the client assembled in `src/provider/client.ts`, with
per-alias connections in `src/provider/connections.ts`, the Node crypto provider in `src/provider/crypto.ts`, library
error mapping in `src/provider/failures.ts` and the real phone and login-code sign-in in `src/provider/sign-in-real.ts`.
A chat-addressed call resolves its chat through the client first; `search` with `fromId` and `invite` with a user
resolve that peer the same way. On the library's peer-not-found answer one shared refill per client reads the chat list
once with `iterDialogs` (up to 300 entries, keeping nothing from it), stamps the 60 second throttle only after the read
succeeds, and retries the resolve once; a new client starts with no refill and no stamp, a caller's abort ends only its
own wait on a shared refill, a failed read goes through `failureOf`, the library's peer-not-found error maps to
`INPUT_INVALID` (a chat id to `noChat`, a user id to `noUser`), and a write is never retried. History and search make at
most five library pages per port call; history fetches a fixed page of 100, starts at `until`, stops when a page's oldest
message is older than `since`, a page is empty, a page is shorter than 100 or the limit is met, and refuses with
`historyTooWide` (`TOO_LARGE`) only when capped with more to read; search answers a cursor for the rest. Mentions reads
the chat list by recency with pinned chats excluded and reads pinned chats from both the main and archive lists, stops
at the first unpinned chat older than `since`, skips a chat with no last message, searches at most 20 group or
supergroup candidate chats once each with `searchMessages` and `SearchFilters.MyMention` in pages of 100 because
global search does not support that filter, skips a chat Telegram refuses as unreadable, refuses with `mentionsTooWide`
(`TOO_LARGE`) when more than 20 candidate chats or a chat's page cap runs out, follows short pages while their total
says more remain, and merges every chat's messages into one newest-first order with an anchor cursor holding the last
answered message. On continuation it bounds each chat's search by the anchor's date and reads only messages older than
the anchor. A message is never answered twice; a newer arrival is left to the next read, and no older mention is
skipped. Each file is uploaded with `uploadFile` before the send call, and a
download uses a library-valid limit; each file upload and each download is bounded by `FILE_DEADLINE_MS` (120000 ms)
with an abort signal, while the send call that follows uploads is not deadline-bounded and follows only the caller's
signal. The first RPC middleware clamps the library's per-call `maxRetryCount` and `floodSleepThreshold` to zero for
every call, so uploads and downloads make one attempt per part or chunk, never retry and never sleep through a flood
wait; a flood wait reaches the caller as `RATE_LIMITED`. A transport, stopped or unknown failure during a write reports
a redacted uncertain outcome and the plan stays used, without an automatic retry. Only the explicit session-gone
Telegram answers end a session, any other 401 or 406 answer goes through the ordinary table, and a late session-gone
answer from an old client leaves the replacement client alone.
The real adapter is built on one bundled client library, kept inside `src/provider/`. On 16 December 2026 the plugin
ran against Telegram once, driven by a person, on an isolated OpenCode host, with one personal account with its own
Telegram registration and one chat, a private supergroup. These passed: sign-in with phone number and login code on an
account with a two-step password; `status`, `accounts_list`, `chats_list`, `folders_list`, `chat_read`, `search` in one
chat and across chats, `thread_read`, `events_list`, `direct_list`, `mentions_list`, `scheduled_list`, `poll_read` and
`file_read`; the actions send, reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message
and create a poll; a send with one file, whose fetched copy was byte for byte the same; the login-code service chat
stayed hidden; a replayed commit answered the first result and sent nothing more; and disconnect removed the stored
credential on the host. These were not exercised and stay unproven: basic groups, private chats, channels and forum
topics; the invite action; rate limits; a new message arriving while the plugin watches, so the `changed` nudge from
Telegram is unproven; a send with two or more files; a folder scope; `probe`; a message link opened in a Telegram
client; the device list in Telegram's own settings after the disconnect; a shared Telegram registration; and a second
account. Every test still uses fakes and stub clients, and no test opens a connection. No conformance fixture has been
recorded from a real account.

`src/provider/guard.ts` exports `withLoginCodeGuard`, which wraps any port and drops Telegram's service chat from every
list, read, search, mention, folder, poll and schedule queue path and from folder membership, drops watch notes whose
chat or sender is the service chat or whose chat id is not canonical, and refuses every write, download, file send,
poll creation, schedule queue call and invite whose chat is the service chat or is not a canonical id, with no option to
turn it off. An invite also refuses the service user or a non-canonical user id, and a download also refuses a hidden
message such as one from the service user. It is idempotent. `handlersFor` wraps `runtime.provider` before building
any handler, so no handler holds an unguarded port. The guard rejects the service chat id like an unknown chat, drops
any message whose chat or sender is the service chat, and refuses a send, file send, edit, removal, mark read, draft,
reaction, schedule, scheduled queue read or cancellation, poll creation, poll read, download or invite in the service
chat before the inner port is called. Its guarded `newer` keeps the port's promise that fewer than `limit`
messages means no more: when a full raw page lost service messages, it reads on from the last raw message id until it
holds `limit` visible messages or the port answers fewer than it was asked for.

The tests and the conformance fixture answer the same port with `test/support/fake.ts`: two synthetic accounts,
`personal` and `work`, with fixed users, invented chats, messages, files, folders and folder membership, and no phone
number. A test can give an alias no session, make a read fail with another error, make any write fail with another
error, make a download or file send fail with `downloadFailures` or `sendFilesFailures`, give a chat no allowed
reactions with `noReactions` or no polls with `noPolls`, seed polls, file bytes, member ids and private users, change
folder membership with `setFolderChats`, or make a message arrive with `arrive`. The fake records every call it
received. The fake itself does not hide the service
chat; the guard does. Reads never change its data, so unread counts stay true, and each chat's `lastMessageAt` comes
from its newest message. A download answers a copy of the seeded bytes for one file index, refuses an unknown chat or
message, a missing file index, bytes over `maxBytes` and a planted `downloadFailures` error, and records the call. A
file send records the call with copies of the bytes, refuses a signed-out alias, an unknown chat, a chat that cannot
send or cannot send files, no files, more than ten files and a zero-byte file, and otherwise appends one document
message per file in order with the caption on the first and keeps the bytes for `download`.
Writes change a per-instance
copy: a send appends a message and tells watchers one note; an edit replaces a message's text and records `editedAt`; a
removal takes the message out; a mark read sets the chat's unread count from messages above the maximum id that are not
outgoing and leaves mentions alone; a draft replaces the chat's one draft; a reaction sets, replaces or clears the
signed-in user's own reaction, accepting only the exported `FAKE_REACTIONS` outside a `noReactions` chat; a schedule adds
one entry to that chat's own queue with its own id sequence; a cancellation removes one own entry from the queue; a poll
creation appends an empty-text message and stores the poll with zero voters; and an invite adds one user id to the
group's member list and raises its member count when it has one. `arrive` appends a message and tells each listener
one note; `watch` records the call, keeps the listener and returns a stop function that removes it and is recorded too.
The helpers `downloads`, `fileSends`, `sends`, `edits`, `removals`, `markReads`, `drafts`, `reactionCalls`, `schedules`,
`cancels`, `pollCalls` and `inviteCalls` read the recorded calls, and `draftOf`, `ownReaction`, `queueOf` and
`memberIdsOf` read the per-instance state.

## Reads

`chats_list` and `folders_list` read options only. `chats_list` reads on across an empty guarded page while the port
gives a `next`, up to five calls. `chat_read` matches a chat by id, `@username`, `me` or title under the documented
matching rules, then asks for `limit + 1` messages to learn whether an older page exists. A sender filter takes `me`, a
positive numeric user id passed to the port unchanged, or an `@username` resolved with `port.chat`. `search` searches
one chat or all chats. Every content read shapes messages with `messageOf` in `src/handlers/messages.ts`, marks the
answer `trust: "untrusted"`, and message reads and feeds report files as metadata only. Paged reads bind their cursors
to the plugin, method, account and a digest of the other inputs. No read marks a chat read. `scheduled_list` reads one
chat's whole schedule queue soonest first, with scheduled ids that are not message ids. `poll_read` reads one message's
poll and results as they stand, leaving voters and totals out when Telegram hides them, and never votes or closes the
poll. `file_read` fetches one file of one message into `telegram-files` in the working folder, fetches only `photo`,
`document`, `audio` and `sticker` kinds, refuses any other kind or a `video/` MIME type after invisible characters are
removed, and refuses a declared size over 20 MB. It never replaces an existing file or follows a link, and answers a
relative path inside the working folder as `telegram-files/<alias>-<chat>-<message>-<index>-<safe name>`. It is class
`export` and mutating under plugin-contract v0.8.3, so under `options.access: "all"` it is allowed by default unless
an explicit OpenCode rule asks or denies, under `ask-changes` it prompts before running, and under `read-only` it is
refused. The file and its name are untrusted data, and `folder.ts` resolves the working folder, refuses
the filesystem root and the home folder, and checks that every file path stays inside it.

The four feed reads answer contract pages with `messageEvent` and `eventsListResult` from the contract's events module.
Every page names the plugin, the account, the owner, `asOf` from the clock and the scope when the call named one. Each
event carries a Telegram link (`https` or `tg://user?id=...`) when the read can build one, and the `direct` and
`mentions` sources add the labels Decisions keys on. A
message holding a secret is screened out into `refused` and the cursor moves past it. `events_list` with chats only
reads the chats in `scope.chats`, asking each chat for `limit + 1` messages after its own bound, gives each message
the same effective date the folder path uses, and orders by effective date, scope order and message id. `events_list`
with a folder resolves the scope's explicit chats and each folder's chats through `folderChats` at every call and
never caches membership: a chat that enters is read from the cursor position on, a chat that leaves is left out, and
two folders that share a chat list it once. The cursor's own chat is always a candidate; any other chat is a candidate
when its `lastMessageAt` is unknown or at or after the cursor's `t`, so a chat whose last message carries an old date
behind newer ones can be skipped; more than 100 candidates is `TOO_LARGE`.

The folder path reads every chat in ascending message id order. `afterId` is strict, and a `since` bound starts at the
first message by id dated at or after the bound, with every higher id following whatever its date. Each message gets
an effective date, the running maximum of the dates so far in that chat's read, starting from `position.t` for the
cursor's own chat and from the first message's own date otherwise. Effective dates never fall within a chat and drive
the hold-back, the merge and the cursor's `t`; an event keeps its real `occurred_at`. For the cursor's own chat it
reads with `afterId`, for a chat with a lower numeric id it reads with `since: t + 1`, and for a higher id it reads
with `since: t`. A message whose effective date is in the current second or later is held back, and every later
message of that chat follows it, for a later call. The reads keep a position cursor in the total order of effective
date, numeric chat id and message id; a page consumes at most `limit` messages counting refused ones, so a full chat
is not overtaken and consumed messages stay a prefix by id. A drained cursor keeps a floor 60 seconds behind the clock,
which tolerates a one-second delivery lag or a locally fast clock while old activity stops counting as a candidate;
when the position's `t` is below the floor the next state is `{ t: floor }`, otherwise the position is unchanged with
its chat id and message id, and a future `since` keeps `t` where it is. The late-visible grace applies only after a
read that drained, not in the middle of paging. `scope.suggest` lists chats only, and folder ids come from
`folders_list`.

`direct_list` finds the private chats of kind `user` and `bot` with a newest message, reads each one
both ways in message id order and marks own messages with `self: true`. Every private chat with a newest message is a
candidate, because a newest message by id can carry an older date than an earlier one, so `lastMessageAt` does not
bound its effective dates. Each chat's messages get effective dates, the
running maximum of the dates so far in that chat's read, starting from the cursor's date for the cursor's own chat. The
cursor is a position in the total order of effective date, numeric chat id and message id; each chat is queried from
that position (a lower chat id with `since` one second later, the own chat with `afterId`, a higher chat id with
`since`), so a single per-chat message id is never used globally and overlapping ids in different chats page once and
in order. Each chat is read for `limit + 1` messages, and a page consumes at most `limit` messages, counting refused
ones, so a lower chat id is not overtaken while it has unfetched same-date messages. More than 50 private chats or more
than five chat pages is `TOO_LARGE`.
`mentions_list` reads up to five mention pages, drops
own messages and those at or after the current second, and orders by date, numeric chat id and message id; its cursor is
a position in that order, and more than 500 mentions in the window is `TOO_LARGE`. The mentions port refuses more than
20 candidate chats or a chat over its five-page cap with `TOO_LARGE` and a next step to use a later `since`, skips a
chat Telegram refuses as unreadable, searches only groups and supergroups, and merges every chat's messages newest
first with an anchor cursor. `thread_read` reads the top message,
up to five reply pages, or a reply chain of at most 20 steps in a private chat. It refuses a thread whole when it is over
65,536 bytes or over 500 replies, whichever comes first, and a scope of chats, folders or both must hold every chat of
the messages the page would answer. An empty scope object or empty scope list is `INPUT_INVALID`, and a scope that
cannot hold a known thread chat is refused with `PERMISSION_DENIED` before any provider call. Feed cursors are bound to
the plugin, source, full account alias, a digest of the provider-reported current Telegram owner and scope, checked
before any event read; a cursor from another owner, source, account or scope, or a legacy cursor without an owner
binding, is refused with `CURSOR_INVALID`. Each feed handler binds the operation to the exact stored session it
verified through the port, starts its watch only after the whole validated read succeeds, and checks the binding
before every library call after an intermediate await and after every awaited dispatch. A session change during that
operation refuses with `ACCOUNT_MISMATCH` before the next port or library call is dispatched or any result returns,
and a failed call starts no watch. A selected Saved Messages chat id is kept as the safe `self` token in event and
folder cursor positions, and the Saved Messages cursor omits the redundant owner chat id and keeps its time, message
id and owner digest only. A Saved Messages chat that cannot be read, including an explicit or mixed scope history
lookup that answers no peer, refuses with a fixed safe sentence that carries no owner id. The thread cursor is bound to `chats.thread`, the alias, current owner digest
and the scope the call gave, or the thread's chat when it gave none. The plugin declares eight sources: four events sources (`telegram.chats`,
`telegram.direct`, `telegram.mentions` and `telegram.saved`) and four snapshot sources (`telegram.chats.list`,
`telegram.inbox`, `telegram.folders` and `telegram.scheduled`), and eighteen actions: send, reply, edit, delete, mark
read, draft, note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group, forward a
message, pin a message, unpin a message, archive or unarchive a chat, close a poll and export a file attachment.

## The message watch and nudges

`handlersFor` wraps the guarded port with the watch observer. After the first port call for an alias resolves
successfully (for a bound operation, only after the whole `withSession` operation succeeds), the observer calls
`watch` once for that alias through the guarded port without awaiting it, so the call that triggered it is neither
delayed nor failed. A failed bound read never starts a watch, a rejected watch counts the alias as not watched and
the next successful call tries again; an alias with no successful call is not watched. `src/nudges.ts` receives each
guarded note, selects `telegram.chats`, adds `telegram.direct` when the chat id does not start with `-` and adds
`telegram.mentions` when `mentioned` is true, and coalesces per alias and capability. The first note arms a 2000
millisecond timer; a note arriving less than 1000 milliseconds before it fires marks the key again, so the timer emits
once and arms one more 1000 millisecond timer. Timers do not keep the process alive. An emit that answers `ok: false`,
throws or rejects is ignored, and a listener never throws into the port. `wireTelegram` binds the bus after `register`
returns, so a nudge
whose timer fires before binding is dropped. `WiredTelegram.dispose` stops the nudges first and then the registration,
and the entry calls it in a `finally` around the skills dispose; disposing stops every watch once, clears every timer
and emits nothing afterwards. Each watch, listener and updates loop is pinned to the exact session entry that
established it and fails closed on a session change, failed validation or unreadable session; a replacement client
starts no replacement watch or loop. Every received note and every timer firing rechecks that the watch still belongs
to the current stored session: a changed, missing or unreadable session drops the watch, clears its queued timers and
emits nothing, while a later genuinely successful call can start a fresh watch for the current session. `status` and
`accounts_list` read every account and so start every account's watch. The connections manager starts the client's
updates loop with the first watcher and stops it when the last
watcher leaves or on dispose; a sign-in client opened without a stored session disables updates. A failed loop start
drops its watcher, and a later watch on that session can start the loop again; a failed start on one client with
another watcher still attached is retried on a later successful port call. A start that settles after replacement
or dispose stops the loop on the old client. A `changed` event carries only capability,
account and reason `"message"`, never message content; notes are best effort and a consumer still reads on its source's
cadence.

## Writes

Eighteen actions pair a plan with a commit: `telegram.send`, `telegram.reply`, `telegram.edit`, `telegram.delete`,
`telegram.mark-read`, `telegram.draft`, `telegram.note`, `telegram.react`, `telegram.schedule`,
`telegram.schedule-cancel`, `telegram.poll`, `telegram.invite`, `telegram.forward`, `telegram.pin`, `telegram.unpin`,
`telegram.archive`, `telegram.poll-close` and `telegram.file-export`. A plan writes nothing. It resolves a chat from a chat id or an `@username` with `resolveTarget` or
`resolveRecipient` in `src/handlers/recipients.ts`, never a title, and labels a party with `partyOf`. Send, reply and
draft refuse Saved Messages and a chat with `canSend: false`; mark read and react allow both; note has no chat input and
goes only to the signed-in user's own Saved Messages. `plan_send` previews the exact text, account and reach, plus
optional `files`: 1 to 10 paths inside the session's working folder. `workingFolderOf` resolves the folder's real
path and refuses the filesystem root and the person's home folder; `fileInFolder` resolves each path through every link
to a real plain file inside it and refuses a hidden path, a missing path and a path outside with the same words. It
opens the real path once without following a link, takes metadata from that handle, and reads at most its size plus one
byte from the same handle into one buffer. An empty file, a file over 20 MB, a duplicate real file and a name that is
blank, starts or ends with whitespace, holds other whitespace than inner spaces, is over 255 UTF-16 code units or has
control, separator or invisible format characters are refused. It answers the relative real path, name, size and
SHA-256, and the plan stores no bytes and no absolute path. The output lists each file by name and size and `changes`
adds one quoted attach line per file; the stored plan also keeps each file's relative path, size and SHA-256, which only
the commit reads. `plan_reply` takes either `external_id` alone, a feed event's `<chat id>:<message id>` as it is, or
`chat` with `message`; it reads the target message through `port.message`, sets `topic` only in a forum topic other
than General or the message's own top message, and copies none of the replied message's text into the plan. `postedText`,
`editedText` and `pollQuestion` in `src/handlers/attribution.ts` add `Sent by an agent on my behalf.` unless the
account's profile sets `attribution: false`, and an edit does not double the line. A draft and a note carry no line; a
poll adds the line to its question after one space, and the question plus the line must fit 255 characters. `plan_edit` and
`plan_delete` read the message through `ownMessage` in `src/handlers/own.ts` and accept it only when `out` is true and
the sender is the signed-in user; a message carrying a file is refused for edit. `plan_mark_read` reads the newest
message and pins its id and the chat's unread count. `plan_react` validates one standard emoji or a removal, reads the
message, copies no text and answers the one chat party it reaches; in Saved Messages its changes say that only the
account sees the reaction and nobody is notified. `plan_schedule` parses `at`, which needs seconds and a time zone, such as
`2027-01-05T09:00:00Z`, and requires it to be at least one minute and at most 365 days ahead; a scheduled message gets
the agent line, and `commit_schedule` refuses a planned time under 30
seconds away. `plan_schedule_cancel` reads the chat's queue through `ownScheduled` in `src/handlers/own.ts` and accepts
only the account's own scheduled message. `plan_poll` checks that the raw question is at most 255 UTF-16 code units and
each raw option is at most 100, cleans them to non-blank text, refuses options with equal comparison keys, is anonymous
unless asked otherwise, and adds the line to the question after one space unless the account turned `attribution` off,
with the cleaned question plus the line fitting 255 characters. Line breaks and repeated spaces in a question or an
option become one space. `plan_invite` resolves one existing group or supergroup and one other person by user id or
`@username`, never a
channel, bot or this account, and refuses a group the account cannot invite to. The plugin never votes in a poll and never
creates, joins or leaves a group. Send, reply, edit, draft and note apply the 4096-character limit to the final text,
counted as UTF-16 code units. With files, the text is the caption of the first file and must fit 1024 UTF-8 bytes with
the agent line; `plan_reply`, `plan_schedule`, `plan_note` and `plan_draft` take no files.

Every plan refuses a Read-only account with `SCOPE_MISSING` through `src/handlers/access.ts`. The register stores each
plan with its account, mints its `planId`, expires it after 15 minutes and allows one commit. A commit takes only
`{ planId }`, receives the stored handler answer as `call.plan`, checks that the plan has its own shape, refuses a
Read-only account again, checks the signed-in user id matches the plan's, and calls its one port write with the planned
values. `commit_edit` and `commit_delete` read the message again and refuse a changed message with `PLAN_INVALID`;
`commit_schedule_cancel` rereads the queue through `ownScheduled` and refuses a gone, changed or no-longer-own entry;
`commit_invite` rereads the group and refuses a gone chat, a changed kind or a group that no longer allows invites;
`commit_note` requires the plan's `chat_id` to match the signed-in user; `commit_send` with files calls `plannedFile`
for each planned entry, which reopens the joined path once without following a link, refuses a hidden path or a plain
file whose bytes do not match the planned size and SHA-256, and calls `port.sendFiles` once with the one buffer it read
and never calls `port.send`. A definite refusal from the port passes through unchanged; a transport, stopped or unknown write failure becomes a
redacted `UNAVAILABLE` refusal whose outcome is uncertain, and the plugin never retries the commit. After the write each commit emits `changed` with reason `send`, `reply`, `edit`,
`delete`, `mark_read`, `draft`, `note`, `react`, `schedule`, `"schedule_cancel"`, `poll`, `poll_close`, `invite`,
`forward`, `pin`, `unpin`, `archive` or `file_export` for `telegram.chats`
and also for `telegram.direct` when the chat id is private and is not the user's own Saved Messages. Under
plugin-contract v0.8.3 every commit is mutating: `options.access: "all"` allows it by default unless an explicit
OpenCode rule asks or denies, `ask-changes` prompts before running, and `read-only` refuses it. Each commit answers
the planned output plus what only it knows: `message_id` and `sent_at`, `message_ids` for a send with files,
`edited_at`, `deleted`, `marked_read`, `saved`, `scheduled_id`, `cancelled`, `invited` or `done`. `status` lists one shortfall per
declared action for a Read-only account, in manifest order.

## OpenCode APIs

| API | Who calls it |
|---|---|
| `Plugin.define` | `src/index.ts` |
| `ctx.app.version`, `ctx.options` | `assertHost` in `src/index.ts` |
| `ctx.integration.transform` | `src/accounts.ts` |
| `ctx.skill.transform` | `src/skills.ts` |
| `ctx.agent.transform` | `register`'s access rules |
| `ctx.agent.list` | `register`, and `call.unguardedAgents()` for status |
| `ctx.tool.transform`, `ctx.rpc.register`, `ctx.permission.assert` | `register` only |

## State and caching

The plugin keeps no content cache and no credential of its own. OpenCode's credential store holds each session and an
own Telegram registration; a shared Telegram registration comes from the environment first, else lazily from the host's
connector broker, and stays in memory only for its stated life and never more than ten minutes; the plugin keeps no
credential file and its clients use memory storage. Every read asks the
port at the call, and every caller cursor is bound to its plugin, source or method; feed cursors also bind the full
alias and a digest of the provider-reported current owner, so a changed owner refuses them before any event read and a
legacy owner-unbound cursor restarts safely without a cursor and with `since`. The connections manager binds a feed
operation to the exact stored session, starts its watch only after the validated read succeeds, and refuses a session
replacement before dispatch, before every library call after an intermediate await and after an awaited dispatch with
`ACCOUNT_MISMATCH`; an unreadable or locally missing session is not provider revocation and recovers once readable;
watch notes and timers recheck current session ownership and drop stale state; the real adapter keeps its stored cursors in process memory, at
most 256 tokens bound to their alias and operation, so a restart makes them `CURSOR_INVALID`. Folder membership is resolved at each call and never stored. `register` keeps the whole preview, with message text and whatever the question shortens, and no sign-in token or key, in a local file, `opencode/plugin-data/telegram/execution.sqlite` in the user's data folder (`$XDG_DATA_HOME`, otherwise `~/.local/share`). A plan can be committed for 15 minutes, also after a restart; a preview's content is deleted when its commit ends, or at the next preview or start after its 15 minutes if nobody commits it; its ids and times and the answer of a successful commit stay for at least seven days, and a commit with an unknown outcome stays on record without the content, so nothing is sent twice. `status` reads each alias from the
Telegram port on demand and never reads content. Reads never mark anything read, message reads and feeds carry files as
metadata only, and `file_read` alone fetches one file's bytes into the working folder and answers a relative path inside
it. A send plan stores each attached file's relative path, name, size and SHA-256, never its bytes or an absolute path.
`setup` fills the watch's bus reference after `register` returns and disposes the watch and registration through the
shared wiring in a `finally` around the skills dispose; `status` takes the agents from `call.unguardedAgents()`.

## Integration boundaries

On plain OpenCode the person's rules and questions decide what may run, and `register` keeps the record of plans and commits. A managed host may supply both itself. This plugin supplies provider declarations, guarded handlers, bound cursors and
plan previews and commits; `src/grants.ts` only exposes the host's published action key and durable storage ledger to
the contract `register`. It never signs a grant or reads a grant from `opencode.json` options or user configuration.
When the host publishes no key or no durable storage, no verifier is wired and non-read RPC calls need a fresh host ask.
An uncertain write outcome is reported as a redacted refusal and the plan stays used; the execution journal records it as uncertain, and the person checks the chat in Telegram. The shared [security page](security.md#integration-boundaries)
states the same boundaries for readers.

## Build

`npm run bundle` runs `scripts/build.mjs`, which bundles `src/index.ts` into `dist/index.js` with esbuild. `@opencode/*`
stays external, because OpenCode provides it; the contract modules and the bundled client library packages are inlined,
so an install needs no build.

`dist/` is committed, because a tag must install with no build. npm prepares a git dependency that declares a `build`,
`prepare`, `prepack`, `preinstall`, `install` or `postinstall` script by running `npm install` inside the repository, and
OpenCode's bundled npm fails at that with `git dep preparation failed`. The plugin declares none of those scripts and
ships the bundle. CI runs `npm run bundle && git diff --exit-code dist/`, so the committed file is exactly what the
sources produce; never edit it by hand.

There are no runtime dependencies. `dist/index.js` inlines these packages, and `NOTICE` carries each licence text:

| Package | Version | Licence |
|---|---|---|
| `@we-the-rebel-alliance/plugin-contract` | 0.8.3 | MIT |
| `yaml` | 2.9.1 | ISC |
| `zod` | 4.6.7 | MIT |
| `@fuman/io` | 0.0.24 | MIT |
| `@fuman/net` | 0.0.24 | MIT |
| `@fuman/node` | 0.0.24 | MIT |
| `@fuman/utils` | 0.0.24 | MIT |
| `@mtcute/core` | 0.32.9 | MIT |
| `@mtcute/file-id` | 0.32.9 | MIT |
| `@mtcute/tl-runtime` | 0.32.9 | MIT |
| `long` | 5.3.2 | Apache-2.0 |
