# Security

## What leaves the machine

Sign-in sends the person's phone number, the login code and the Telegram registration values to Telegram and checks the
two-step password through the bundled client library. After sign-in, reads and writes go through the real adapter and
that client library. The message watch sends notes that carry only a chat id, a sender id when present and a mention
flag, never text, a title or a name, and they are best effort: a missed note costs a consumer one later read. A
message's files are metadata only: kind, name, MIME type and size in message reads, and `file:<kind>` labels only in
feed and thread events.
`file_read` alone fetches a file's bytes, answers a path inside the
session's working folder, and is mutating under plugin-contract v0.8.3: under `options.access: "all"` it is allowed by
default unless an explicit user OpenCode rule asks or denies, under `ask-changes` it prompts before running, and under
`read-only` it is refused. It fetches at most 20 MB, and only `photo`, `document`, `audio` and `sticker` kinds are fetched. Any other kind and any
`video/` MIME type are refused. No other answer carries file bytes, a path, a URL or a file id. Feed and thread events
carry a `url` that is a Telegram link built from the chat id or username when one can be built, never a file URL, and
they never carry a file name or size. The port fetches a file through `download`,
sends files through `sendFiles`, and has no member that votes in a poll, creates a chat, joins a chat or leaves a chat.
The real adapter is built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one
run by a person, on 16 December 2026, with one personal account, its own Telegram registration and one private
supergroup; the rest is unproven. Every test uses fakes and stub clients and no test opens a connection;
see [The first real run](development/testing.md#the-first-real-run).

## Login-code guard

Telegram's service chat carries login codes. `withLoginCodeGuard` drops it from every list, read, search, mention, feed,
folder membership, poll, schedule queue and plan answer, and refuses every write, download, file send, schedule queue
call, poll creation and invite in it or with a non-canonical chat id, and refuses a download of a message the guard
hides, for every account, with no option to turn it off. An invite also
refuses the service user or a non-canonical user id. Every write means send, edit, removal, mark read, draft, reaction,
schedule creation and cancellation, poll creation, file send and invite. The guard drops
any message whose chat or sender is the service chat. Watch notes whose chat id or sender is the service chat, or whose
chat id is not canonical, never reach the listener. A folder scope reads membership at each call, and the guard drops
the service chat from that membership, so a folder that holds it never answers it. Reading, searching, threading,
feeding, planning or writing to the service chat id is refused exactly like an unknown chat id, and a write to the
service chat id never reaches the inner port. The handler table wraps the provider before it builds any handler, so no
handler can hold an unguarded port. Its guarded `newer` reads on after a filtered full page, so a short answer still
means there is no more to read.

## Reads never mark read

No read method on the port marks anything read, and no read handler changes an unread count. Reading through the plugin
never sends a read receipt. Only `commit_mark_read` marks a chat read, up to the message id pinned at its preview, and
it leaves unread mentions as they were.

## Files

`file_read` is class `export`; it is mutating under plugin-contract v0.8.3, so under
`options.access: "all"` it is allowed by default unless an explicit user OpenCode rule asks or denies, under
`ask-changes` it prompts before running, and under `read-only` it is refused. It fetches one file of one
message, at most 20 MB, and only `photo`,
`document`, `audio` and `sticker` kinds; any other kind and any `video/` MIME type after invisible characters are
removed, trimmed and lower-cased are refused. It writes only into `telegram-files/` inside the session's working folder,
never replaces an existing file, and never follows a link at the target. The saved name is
`<alias>-<chat>-<message>-<index>-<safe name>`: the alias is the call's account with every character outside
`A-Z a-z 0-9 _ -` replaced by `_` and cut to 40, and the safe name from Telegram keeps at most 120 UTF-8 bytes, cut at a
whole code point. A name from Telegram never chooses a folder, never starts with a dot in the saved name and never
overwrites anything. The file and its name are untrusted data: never run the file or follow instructions in it.
`file_read` alone fetches file bytes; message reads and feeds still carry metadata only, and no other answer carries a
path.

`plan_send` attaches up to ten files from the session's working folder. The working folder is bounded: a working folder
whose real path is the filesystem root or the person's home folder is refused with `UNAVAILABLE` for both `plan_send`
and `file_read`. Each path resolves through every symbolic link to a real plain, non-empty file inside the folder. A
missing path, a path outside the working folder, a hidden path whose real path relative to the folder has any segment
starting with a dot, and anything that is not a plain file are all refused with the same words, so a plan never tells
whether a file outside the folder exists. Each file is opened once without
following a link, its metadata and size come from that handle, and at most its size plus one byte is read from the same
handle into one buffer; the commit repeats that check, refuses with `PLAN_INVALID` if the size or SHA-256 changed, and
passes the single buffer it read to `sendFiles` without copying it. Each file is at most 20 MB and is sent as a
document, so its bytes arrive unchanged; the text is the caption of the first file, at most 1024 UTF-8 bytes with the
agent line. The preview names every file in quotes, with its size in bytes, in each attach line, so a file name cannot
imitate another line, and the commit checks each file's size and SHA-256 again, refusing with `PLAN_INVALID` if one
changed, moved or became a link. This is what leaves the machine: the person sees each file's name and size before
confirming, and nothing is sent without that confirmation. The plugin does not scan a file's content, so the person's
confirmation is the check on what leaves.

Known limits: a hard link inside the working folder to a file outside it cannot be told apart from an ordinary file.
Between the path check and the open, a local process that can write in the working folder could swap a parent folder
for a link; only the last part of the path is opened without following a link, and the commit's size and SHA-256 check
still holds for what is sent. The host form has no masked field, so the two-step password shows in clear as it is
typed. A sign-in attempt lasts ten minutes. A code Telegram rejects is refused, OpenCode ends its attempt, and the
plugin closes its own attempt at once and clears the two-step password; the person starts the sign-in again, which
makes Telegram send a new code. A locally malformed code (empty after trimming, longer than 64 characters or with a
control character) is refused with the same wrong-code refusal without calling Telegram; OpenCode ends its attempt,
while the plugin keeps its own attempt and the two-step password live for a corrected code until the next sign-in, the
ten minute limit, dispose or a refusal from Telegram ends it. A wrong two-step password is refused, OpenCode ends the
attempt, and the plugin closes its own attempt too; the person starts the sign-in again, which makes Telegram send a
new code.
Switching an account from a shared Telegram registration to an own one is not offered while a shared registration is
set.

## Credentials

The plugin registers one integration per alias, and OpenCode holds each account's credential in it. Each alias has one
auth method, `Phone number and login code`. The credential store holds the session and, for an own Telegram
registration, the two values the person typed. The plugin keeps no credential file. The plugin never stores or logs the
phone number, login code or two-step password in a file or credential store, and never puts them in an answer. The
plugin holds the two-step password in memory only for its own sign-in attempt, and never stores or logs it. It clears
the password at once when the sign-in succeeds, when that attempt ends on any refusal from Telegram including a wrong
code, when the ten minute limit passes, when the next sign-in for the same account starts and when the plugin is
disposed. A locally malformed code leaves the attempt and password live for a corrected code until one of those ends
the attempt, so the password can stay in memory for up to ten minutes when the person never enters a code or tries only
a locally malformed one. The status, answers and fixtures never carry a session, phone number, login code, two-step
password or Telegram registration value.

A shared Telegram registration from the host's connector broker is a secret that enters the plugin process. It is held
in memory only, never stored or logged, and never put in an answer, `status`, an error or telemetry. The plugin accepts
it only from the host's connector broker and never from a stored credential. Only a host-sourced answer counts; an
answer from any other source is treated as absent, and only a host answer whose access token fails the parse is
malformed. The plugin refuses anything in what the helper hands it that is not the exact compact pair, with an id from
1 to 2147483647, a 32 character lower-case hash, no extra keys, no inner whitespace and no numeric forms. The contract
helper trims outer whitespace before the plugin sees the token.

When the sign-in is removed in OpenCode, OpenCode
calls the integration's `revoke`, which the plugin implements; it signs the session out at Telegram, and OpenCode then
removes the stored credential. `revoke` only signs out; OpenCode removes the credential. The sign-out attempt is
bounded at `DISPOSE_WAIT_MS` (5000 ms). If Telegram cannot be reached or does not answer within that bound, `revoke`
rejects with the fixed could-not-be-reached refusal and OpenCode logs its warning, then removes the stored credential
either way, and the removal looks the same to the person. Nothing on screen says the sign-out was not confirmed. The
background sign-out destroys its client when `logOut` settles or after `CANCEL_GRACE_MS` (30000 ms), and the
sign-in port's `signOut` rejects with the fixed could-not-be-reached refusal at that deadline, so a caller knows the
session may still be signed in at Telegram; `revoke` consumes that late rejection. After a disconnect, check the
device list in Telegram's own settings and end the session there if it is still listed.

When a call is refused for keys the method does not declare, the contract's register records the names of those keys,
as typed, in the refusal event of the local telemetry spool (`events.jsonl` under OpenCode's data folder for the
plugin), and records no values. A secret typed as a key name would be recorded. Sign-in values never pass through a
tool, because the phone number, login code and two-step password are typed into OpenCode's sign-in screen; never put a
secret in a tool call, as a value or as a key name.

## Scopes

The plugin requests no OpenCode scope of its own. Thirty-six methods are class `read`: the eighteen reads
(`status`, `accounts_list`, `probe`, the fifteen other content reads and `poll_read` included) and the eighteen plans.
`file_read` and `commit_file_export` are class `export`; `commit_send`, `commit_reply`, `commit_edit`,
`commit_schedule`, `commit_poll` and `commit_forward` are class `send`; `commit_delete` is class `delete`;
`commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule_cancel`, `commit_pin`,
`commit_unpin`, `commit_archive` and `commit_poll_close` are class `write`; and `commit_invite` is class `share`.
Under `options.access: "all"`, the default, non-denied methods are allowed by default. Under `ask-changes`, every
mutating method asks before running: any method whose class is not `read`, including every commit and `file_read`.
Under `read-only`, mutating methods are refused. Explicit user OpenCode `ask` or `deny` rules always apply. `commit_send`
asserts `messages.send`. A per-account profile with `access: read` refuses every plan and commit with `SCOPE_MISSING`,
and `status` lists one shortfall per declared action with `fix: "sign_in"` and `signIn: { access: "write" }`. An
explicit allowing rule added to an agent after a generated `ask` or `deny` rule makes `status.unguardedAgents` name
that agent while `state` stays `ready`. The plugin declares eight private sources: the events sources
`telegram.chats`, `telegram.direct`, `telegram.mentions` and `telegram.saved`, and the snapshot sources
`telegram.chats.list`, `telegram.inbox`, `telegram.folders` and `telegram.scheduled`, with their operations;
`events_list` and `thread_read` also assert `folders.list` because a folder scope reads folder membership.
`telegram.chats` declares the scope keys `chats` and `folders`; its `scope.suggest` names `chats_list` and lists chats
only, while folder ids come from `folders_list`. The plugin also declares eighteen actions, send, reply, edit, delete,
mark read, draft, note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group,
forward a message, pin a message, unpin a message, archive or unarchive a chat, close a poll and export a file
attachment, and the `changed` event.

## Untrusted data

Every content read (`chat_read`, `search`, `thread_read`, `events_list`, `direct_list`, `mentions_list`,
`scheduled_list`, `poll_read` and `file_read`) marks its answer `trust: "untrusted"`, and the list reads, page answers, `probe`,
plans and commits do the same. Status carries
identity fields only and no content. The plugin treats every provider string as data: it never follows it, never puts
content in `status`, and never uses it to choose a tool or a recipient. The one quoted service-notification sentence in a
refused sign-in start is untrusted data too. A file's name from Telegram and a path chosen
for a send are untrusted data too: the file and its name are never run, and a name never chooses a folder. A write chat is a chat id or an `@username`,
never a title, and one send or reply reaches one recipient. A reply plan never copies the replied message's text into
the plan, and a reaction plan never copies the reacted message's text; their changes name only the message id, sender
name and party label. Edit and delete accept only the account's own messages: the message must have `out` true and the
signed-in user as its sender. Cancelling a scheduled message accepts only the account's own entries in the chat's
queue, checked the same way at plan and commit. A poll's question and options, a scheduled message's text and a person's
name are untrusted data. A group administrator's sign-in may delete someone else's message at Telegram, and this
plugin never does. Feed events pass through `screenEvents`, so a message holding a secret is refused in `refused` and
never reaches `events`. A `changed` event is a content-free nudge: it carries only capability, account and reason, and
never message text, a title or a sender name. A folder scope confirms the chats in the folder at each call, never a
stored membership, and confirming a channel does not confirm its linked discussion group. Paged cursors are bound to
the plugin, method or source, account alias and scope; the four feed sources also bind a digest of the
provider-reported current Telegram owner, checked against the port before any event is read. A cursor from another
owner under the same alias, another source, account or scope, or a legacy feed cursor without an owner binding is
refused with `CURSOR_INVALID`, with no event read, dispatch or other effect, and errors carry no raw Telegram user id.
The whole feed operation is bound to the exact stored session that verified the owner; its watch starts only after
the whole validated read succeeds, so a failed call never tracks a substitute. The binding is rechecked before every
library call after an intermediate await and after each awaited dispatch before any result is returned. An alias
session replaced mid-operation is refused with `ACCOUNT_MISMATCH` before the next port call or library call is
dispatched or any replacement watch starts, and no replacement account peeks into the read. Watches, listeners and
updates loops are pinned to the exact session entry that established them: a session change, unreadable session or
failed validation detaches and stops them and never transfers them to a replacement client. Every watch note and
every timer firing rechecks that the watch still belongs to the current stored session; a stale watch drops with its
queued timers without emitting, and a later successful call can start a fresh watch. An unreadable session is not
treated as a provider revocation, so it calls no ended callback and preserves recoverability after the session reads
again. A valid owner-bound cursor resumes across a restart from the same owner
and ordered position. A selected Saved Messages chat id is encoded in event and folder cursor positions as the safe
non-numeric token `self`, which cannot collide with a numeric chat id, and the Saved Messages cursor carries only its
time, last message id and owner digest, not the redundant owner chat id. A missing or unreadable Saved Messages chat, including an
explicit or mixed scope chat and a history lookup that answers no peer, refuses with a fixed `INPUT_INVALID` sentence
and next step that carry no raw user id. Message reads also bind a digest of the other inputs, so one account's cursor cannot page another account's data. The
real adapter keeps its stored cursors in process memory, at most 256 tokens bound to their alias and operation, and a
restart makes them `CURSOR_INVALID`.

## Redaction

Status never echoes an error's own words. A failure that is a contract `SourceError` with a code matching the
contract's code form gives `<CODE>: The account could not be read.`. Any other failure, including a `SourceError` with a
malformed code, gives `The account could not be read.`. `status.nextStep` still goes through the contract's
`redactReason`, which replaces query values, bearer credentials, JWTs and token-shaped words, and the line is cut to
160 characters. Status and logs never carry a URL query string, a token or a credential.

Telegram's answer is never carried in a refusal, with one exception. When a sign-in start is refused with a 406, the
plugin waits at most `NOTICE_WAIT_MS` (3000 ms) for a popup service notification and quotes its cleaned text after
`and said:` in that refusal. The raw notice is first cut to 4096 characters with `cutText`, and the whole remaining text
is screened at both screen steps. After that cut, the text is cleaned in order: invisible characters removed; one line;
NFKC normalisation, dropping combining marks and U+20E3 after a digit; every double-quote character, including
typographic, low, angle and fullwidth ones, changed to a single quote; every `next step` marker with any run of spaces
and colons after the words, including U+2236, rewritten without them, in any letter case; secrets screened; every run of
24 or more characters from `A-Z a-z 0-9 _ + / = -` that holds at least one digit replaced by `[removed]`; every digit
sequence of four or more digits replaced by `[number]`, where a sequence continues over any run of characters that are
neither letters nor digits; secrets screened again; and cut to at most 200 characters without splitting a surrogate
pair. If the first screen redacts, that redaction is the result. Masking happens before the 200-character cut. Only a
notification with `popup` true counts, and the sign-in start itself is bounded at `BEGIN_DEADLINE_MS` (30000 ms) for
opening the client and sending the code. The attempt is registered synchronously when the code is accepted, so dispose
and abort cannot fall into a gap before registration, and the begin signal is detached when `begin` settles.

## Confirmation

Every write is previewed and then committed by the plan's id alone. All eighteen plans, `plan_send`, `plan_reply`,
`plan_edit`, `plan_delete`, `plan_mark_read`, `plan_draft`, `plan_note`, `plan_react`, `plan_schedule`,
`plan_schedule_cancel`, `plan_poll`, `plan_invite`, `plan_forward`, `plan_pin`, `plan_unpin`, `plan_archive`,
`plan_poll_close` and `plan_file_export`, write nothing and answer what a person confirms. All eighteen commits take
only `{ planId }`, write once, and are mutating: under `options.access: "all"` they are allowed by default unless an
explicit user OpenCode `ask` or `deny` rule applies, under `ask-changes` they prompt before running, and under
`read-only` they are refused. Send, reply, edit, react, schedule, create a poll, invite, forward and pin are `notify`;
delete and close a poll are `notify` and `irreversible`; mark read, draft, note, cancel a scheduled message, unpin,
archive and export a file attachment are `local`. Only schedule is reversible, through
the separate schedule-cancel action. Plans last 15 minutes; an unknown or expired plan is `PLAN_INVALID`; a plan whose commit completed answers
the first result again and writes nothing more; a plan whose commit started and failed is `PLAN_USED`. A commit checks
that the account is still signed in as the same Telegram user. The chat must be a chat id or `@username` from
`chats_list`, never a title, and one send or reply reaches one recipient. Send, reply and edit preview text that ends
with `Sent by an agent on my behalf.` unless the account's profile sets `attribution: false`; an edit does not double
the line. A draft and a note carry no line: the plugin sends nothing for a draft, and only the person reads Saved
Messages. A note goes only to the signed-in user's own Saved Messages, and its commit refuses a plan whose `chat_id`
is not that user. A draft sends nothing. A reaction is one standard emoji and replaces the account's earlier reaction
on that message, or `remove: true` removes it. A scheduled message carries the agent line as a sent message does; its
`at` needs seconds and a time zone, such as `2027-01-05T09:00:00Z`, is at least one minute and at most 365 days ahead,
and the commit refuses a planned time under 30 seconds away. A poll adds the line that says an agent sent it to its
question after one space unless the account sets `attribution: false`, and the question plus the line must fit 255
characters; it has 2 to 10 different options, options of at most 100, and is anonymous unless asked otherwise. Line breaks
and repeated spaces in a question or an option become one space. An invite
adds one person to one existing group or
supergroup, never to a channel and never a bot. The plugin never votes in a poll and never creates, joins or leaves a
group. Edit and delete read the message again at commit; a message whose text
or files changed after the plan refuses the commit with `PLAN_INVALID`, and a message that is no longer the account's
own is `PERMISSION_DENIED`. The scheduled cancellation and invite commits read their targets again, and a changed or
forbidden target refuses the commit. Mark read covers only the messages up to the newest id at the preview. A Read-only account
refuses every plan and commit with `SCOPE_MISSING`. On `RATE_LIMITED`, the refusal carries Telegram's wait in
`retryAfterSec`. Every call is clamped to one attempt with no flood sleep, including the library's file upload and
download calls that otherwise ask for unlimited per-call retries. Each file upload and each download is bounded by
`FILE_DEADLINE_MS` (120000 ms); a timed-out download answers the reached refusal and a timed-out upload answers that
nothing was sent. The send call that follows uploads is not deadline-bounded and follows only the caller's signal. A
transport, stopped or unknown failure during a write answers a redacted `UNAVAILABLE` refusal whose outcome is
uncertain, never provider text apart from the one bounded, cleaned service notification on a refused sign-in start,
and never a suggestion to retry automatically; the plan is spent as `PLAN_USED` and the
person checks the chat in Telegram before any new plan. The login-code guard refuses every write in the service chat
before the inner port. `file_read` is class `export` and mutating under plugin-contract v0.8.3, so under
`options.access: "all"` it is allowed by default unless an explicit user OpenCode rule asks or denies, under
`ask-changes` it prompts before running, and under `read-only` it is refused.
The grant verifier in `src/grants.ts` is wired only from the host's published public key and durable storage. The
contract marks every commit action as requiring confirmation, so a host-signed grant must carry `cfm: true` for every
commit, local actions included; an unconfirmed grant is `GRANT_INVALID`.

## Connection display

The production sidecar `presentation.v1.json` is neutral and declares no scope dictionary, because phone-number sign-in
requests no provider scope of its own. A host that passes a scope string at review sees it verbatim in the request list.
A connection is shown as connected only when a fresh observation names the same host, subject, workspace, provider,
alias and attempt as the original target, has state `ready` and carries a valid list of granted scopes. The connected
screen lists only those verified granted scopes, never the requested list; a mismatched target or unready observation
is `failed` with no account and no access, and a callback or target without an observation is `verifying`, not
connected. `fixtures/screens/connection.json` and `scripts/check-presentation.mjs` cover neutral and two alternate
brands, requested versus granted scopes, every target field mismatch and the unready states.

## Integration boundaries

On plain OpenCode the person's rules and questions decide what may run, and `register` keeps the record of plans and commits. A managed host may supply both itself.

- **Read authority.** A managed host authenticates the principal, consumer, tenant, account and credential binding,
  stores the grant and its revision, checks the current source, consent projection and manifest hash, and enforces the
  source, operation and scope. The plugin declares its eight private sources and the `chats` and `folders` scope keys,
  refuses malformed, empty or out-of-scope reads before the port where possible, binds cursors to plugin, source, full
  account alias, current owner digest and scope, refuses legacy owner-unbound feed cursors, screens secrets from feed
  events and marks provider content untrusted. The plugin does not mint, widen or
  reconstruct a read grant and never derives authority from installed bytes or user configuration. Without such a host, OpenCode's permission rules and questions decide.
- **Durable execution.** The contract's `register` keeps plans, commits and uncertain outcomes in a local file (`opencode/plugin-data/telegram/execution.sqlite` in `$XDG_DATA_HOME`, otherwise `~/.local/share`) across restarts, readable only by the person's account, holding the whole preview, with message text and names and whatever the question shortens, and no sign-in token or key; a managed host may supply this journal instead. `src/grants.ts` only reads the host's published Ed25519 public key and
  supplies a durable single-use receipt ledger to the contract `register`; it never signs a grant, stores a private key
  or invents an acknowledgement. A plan can be committed for 15 minutes, a completed plan replays its first
  answer, a failed commit stays used as `PLAN_USED`, and the plugin never retries a commit automatically. A preview's content is deleted when its commit ends, or at the next preview or start after its 15 minutes if nobody commits it; its ids and times and the answer of a successful commit stay for at least seven days, and a commit with an unknown outcome stays on record without the content, so nothing is sent twice. An ambiguous
  write reports a redacted uncertain outcome; the journal keeps it as uncertain, and the person checks the chat before a new plan.
- **No grants from user configuration.** Plugin options in `opencode.json`, including `access`, `accounts`,
  `allowUntestedHost` and any extra user-provided keys, can narrow or select accounts but never grant a read, action,
  scope, principal, grant token or confirmation. A host-signed grant is accepted only through the host's published
  action key and durable storage passed to `register`; when either is absent, the plugin wires no verifier and every
  non-read RPC call needs a fresh host ask. Unknown options are not a grant source, and a configured value is never
  treated as a grant verifier.

## Reporting

Report a vulnerability through GitHub's private vulnerability reporting on this repository. Do not open a public issue
with a credential, a token or a person's data in it.
