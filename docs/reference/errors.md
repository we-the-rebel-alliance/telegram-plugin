# Errors

Every failure starts with a code: `CODE: What happened. Next step: What to do.` The codes are the contract's, so one
plugin's error means the same as another's.

## The contract's codes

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

## The plugin's own codes

None. The plugin declares no code of its own, so every failure it answers is one of the contract's.

## Sign-in refusals

Sign-in uses the same contract codes, with these next steps:

- `NEEDS_SIGN_IN` when an alias has no session or Telegram ended its session. `needsSignIn(alias)` gives what
  `the account "<alias>" has no Telegram sign-in (telegram)` or
  `the account "<alias>" has no Telegram sign-in (telegram-<alias>)` and next step
  "Sign in to telegram from OpenCode's sign-in screen." or
  "Sign in to telegram-<alias> from OpenCode's sign-in screen.", with the real alias and integration in place of the
  placeholders. An ended session answers the same `needsSignIn(alias)` text, with no "again", and also reports
  `needs_sign_in` in `status`. Only explicit session-gone Telegram answers end a session; any other 401 or 406 answer
  uses the ordinary refusals.
- `NEEDS_SIGN_IN` on the sign-in path, which has no alias context, when Telegram answers that the session is gone. Its
  what is `the Telegram session has ended` and its next step is "Sign in again from OpenCode's sign-in screen.".
- `NEEDS_SIGN_IN` from `noRegistration(alias)` only, when an account signed in with a shared Telegram registration this
  deployment no longer sets. Its what is `the account "<alias>" was signed in with a shared Telegram registration that
  this deployment no longer sets (telegram)` or `the account "<alias>" was signed in with a shared Telegram
  registration that this deployment no longer sets (telegram-<alias>)`, and its own next step is
  "Sign in to telegram again from OpenCode's sign-in screen." or
  "Sign in to telegram-<alias> again from OpenCode's sign-in screen.".
- `INPUT_INVALID` for a phone number the plugin rejects before calling Telegram, and for `PHONE_NUMBER_INVALID` from
  finish or any call outside sign-in (what `that is not a phone number Telegram accepts`, next step: "Enter the number
  in international format, with the country code."), and for a phone number Telegram answers with
  `PHONE_NUMBER_INVALID` at a sign-in start (what `Telegram refused that phone number (PHONE_NUMBER_INVALID)`, next
  step: "Check that it is the number of the Telegram account. If it is right, wait a few minutes and start the sign-in
  again."), a phone number with no Telegram account ("Create the account in Telegram first; this plugin
  never creates one."), a wrong login code ("Start the sign-in again and enter the new code Telegram sends. Do not
  guess: Telegram limits wrong tries."; OpenCode ends the attempt on this refusal and does not call the callback
  again), an expired code ("Start the sign-in again to get a new code."), an ended attempt ("Start the sign-in
  again."), a missing two-step password ("Start the sign-in again and enter the two-step password."), a two-step
  password with a character that cannot be sent ("Type it again on one line."), a wrong two-step password ("Start the
  sign-in again and enter the two-step password carefully, then the new code Telegram sends. Do not guess: Telegram
  limits wrong tries."; OpenCode ends the attempt), an own Telegram registration Telegram does not accept ("Copy both
  values again from my.telegram.org, then start the sign-in again."), and a second code while one is already being
  checked ("Wait for it to finish.").
- `PERMISSION_DENIED` when Telegram does not let that phone number sign in; next step: "Tell the person; only Telegram
  can lift this."
- `RATE_LIMITED` with `retryAfterSec` when Telegram asks for a wait at sign-in; next step: "Wait that long, then start
  the sign-in again. Do not retry sooner." A phone flood, or any wait with no wait length, reports one day as a
  conservative wait.
- `SCHEMA_VIOLATION` when Telegram answered a session this plugin cannot store. Next step: "Try the sign-in again, and
  tell the person if it repeats."
- `SCHEMA_VIOLATION` when this plugin sent Telegram something it would not take. Next step: "Try again, then tell the
  person if it repeats."
- `UNAVAILABLE` when Telegram could not be reached, including a sign-in start that reaches `BEGIN_DEADLINE_MS` (30000
  ms) while opening the client or sending the code, and a sign-out whose `logOut` did not settle by
  `CANCEL_GRACE_MS` and left the session perhaps still signed in at Telegram. Next step: "Check this device's network
  connection, then try again."
- `UNAVAILABLE` when the call was stopped. Next step: "Try again if you still need it."
- `UNAVAILABLE` when Telegram refused the call; the answer names the checked RPC name when there is one. Next step:
  "Try again, then tell the person if it repeats." A refusal that a sign-in start builds from a Telegram answer to the
  code request names the checked RPC name in brackets at the end of its `what`, once, with a trailing `_%d` shown as
  `_X`. When Telegram answers that request with code 406, the start waits at most `NOTICE_WAIT_MS` (3000 ms) for a popup
  service notification and, when one arrives, adds ` and said: "<text>"` to its `what`. The raw notice is first cut to
  4096 characters with `cutText`, and the whole remaining text is screened at both screen steps. The text is then
  cleaned in order: invisible characters removed; one line; NFKC normalisation, dropping combining marks and U+20E3
  after a digit; every double-quote character, including typographic, low, angle and fullwidth ones, changed to a
  single quote; every `next step` marker with any run of spaces and colons after the words, including U+2236, rewritten
  without them, in any letter case; secrets screened; every run of 24 or more characters from `A-Z a-z 0-9 _ + / = -`
  that holds at least one digit replaced by `[removed]`; every digit sequence of four or more digits replaced by
  `[number]`, where a sequence continues over any run of characters that are neither letters nor digits; secrets
  screened again; and cut to at most 200 characters without splitting a surrogate pair. If the first screen redacts,
  that redaction is the result. Masking happens before the 200-character cut. Only a notification with `popup` true
  counts, and an empty result means no notification. The refusal keeps its code, next step and `retryAfterSec`.
- `UNAVAILABLE` when Telegram answered in a way this plugin does not support. Next step: "Try again, then tell the
  person if it repeats."
- `UNAVAILABLE` when Telegram answered an error this plugin cannot read. Next step: "Try again, then tell the person if
  it repeats."
- `UNAVAILABLE` when the sign-in could not be completed. Next step: "Try the sign-in again, and tell the person if it
  repeats."
- `UNAVAILABLE` when Telegram rejects the deployment's shared Telegram registration (next step: "Tell the operator of
  this deployment; nothing you enter can fix it."), when Telegram asks for a sign-in step this plugin does not offer
  ("Sign in on one of Telegram's own clients first, then try again."), or when the plugin is shutting down ("Try again
  after OpenCode restarts the plugin.").

## Port refusals

The port helpers answer these refusals for reads and writes:

- `INPUT_INVALID` from `noChat(chat)` has what `no chat has the id <id>` and next step "Run chats_list and pass a chat
  id from it."; the no-argument fallback has what `the chat cannot be read` and the same next step. `noUser(user)` has
  what `no person has the id <id>` and next step "Run chat_read and pass a sender id from a message."; the fallback
  with no user named has what `the person cannot be read` and the same next step. `noMessage(chat,
  id)` has what `the chat <chat> has no message <id>` and next step "Read the chat with chat_read and pass a message id
  from it."; the fallback has what `the chat has no such message` and next step "Run chat_read and pass a message id
  from it.". `noFile(chat, id, index)` has what `the message <id> in the chat <chat> has no file <index>` and next step
  "Read the message and pass the position of one of its files, counted from 0.". `noScheduled(chat, id)` has what `the
  chat <chat> has no scheduled message <id>` and next step "Run scheduled_list for the chat and pass a scheduled id
  from it.". `badScheduleTime(chat)` has next step "Pass a nearer time, then plan it again."; `scheduleFull(chat)`
  "Cancel a scheduled message there, or ask the person."; `badPoll(chat)` "Shorten the question, pass 2 to 10 different
  options, then plan it again."; `badFiles(chat)` "Tell the person; nothing was sent."; `alreadyMember(user, chat)`
  "Nothing to do; tell the person."; `badReaction(emoji, chat)` "Ask the person for another reaction; a chat's
  administrators choose which it allows."; and the adapter's sender filter refusal "Pass a chat with the sender
  filter.".
- `CURSOR_INVALID` from `badOffset()` has what `the cursor does not name a page of this read` and next step "Read again
  without a cursor.".
- `TOO_LARGE` from `fileTooLarge(limit)` has what `the file is larger than <limit> bytes` and next step "Tell the
  person; they can open it in Telegram themselves."; `historyTooWide(chat)` has what `the history read for the chat
  <chat> was too wide to finish` and next step "Narrow the time window or the sender filter, then read again.";
  `mentionsTooWide()` has what `the mentions read was too wide to finish` and next step "Use a later since, then read
  again.".
- `PERMISSION_DENIED` from `cannotWrite(chat)` has next step "Ask the person where to send it instead."; the
  no-chat write fallback has what `Telegram does not let this account write there` and the same next step;
  `cannotSendFiles(chat)` "Send the text alone, or tell the person."; `cannotChange(chat, id)` "Tell the person; they
  can change it in Telegram themselves."; the no-message change fallback has what `Telegram does not let this account
  change that message` and the same next step; `cannotCancel(chat, id)` "Tell the person; they can cancel it in
  Telegram themselves."; `cannotPoll(chat)` "Tell the person, or pick a group that allows polls."; `cannotInvite(chat)`
  "Tell the person; an administrator of the group can invite, or give this account the right to."; and
  `cannotBeInvited(user, chat)` "Tell the person; they can send that user an invite link themselves in Telegram.".
- `RATE_LIMITED` from `mustWait(seconds)` has what `Telegram asked this account to wait <seconds> seconds` and next
  step "Wait that long, then plan the message again. Do not retry sooner."; a wait with no number is reported as one
  day as a conservative wait; `signInWait(seconds)` has the sign-in next step above.
- `UNAVAILABLE` from `connectionFailure()` has what `Telegram could not be reached` and next step "Check this device's
  network connection, then try again."; the session-changed refusal has what `the account's session changed while it
  was opening` and next step "Try again."; `stoppedFailure()` has what `the call was stopped` and next step "Try again
  if you still need it."; `unsupportedFailure()` has what `Telegram answered in a way this plugin does not support` and
  next step "Try again, then tell the person if it repeats."; `shuttingDown()` has what `the plugin is shutting down`
  and next step "Try again after OpenCode restarts the plugin."; an unreadable answer has what `Telegram answered an
  error this plugin cannot read` and next step "Try again, then tell the person if it repeats."; and an unknown RPC
  name has what `Telegram refused the call` or `Telegram refused the call (<name>)` and next step "Try again, then tell
  the person if it repeats.".
- `SCHEMA_VIOLATION` from `schemaFailure()` has what `this plugin sent Telegram something it would not take` and next
  step "Try again, then tell the person if it repeats.".

## Reads and limits

`INPUT_INVALID` covers a malformed scope, an empty scope object or list for `thread_read`, and folder ids that are
not canonical decimal strings from `folders_list`.
It also refuses a chat with no message to mark read, a message carrying a file for edit, a new text equal to the
message's current text, a reaction that is not one standard emoji and Telegram's own refusal of a reaction it does not
accept in a chat. It refuses a scheduled time that is not an ISO date-time with seconds and a time zone, such as
`2027-01-05T09:00:00Z`, outside one minute to 365 days, or too near at commit; a poll with fewer than 2 or more than
10 different options, a question plus the agent line over 255 characters or an option over
100; an invite to a non-group, of this account or of a bot, or for a user who is already a member; and a message that
carries no poll. It also refuses a file position a message does not have, any kind outside `photo`, `document`,
`audio` and `sticker` or a `video/` MIME type for `file_read`, a hidden path, a path not to a plain non-empty file
inside the working folder, a duplicate real file, an unsafe file name, a caption over 1024 UTF-8 bytes with files, and
an eleventh file on a send.
`CURSOR_INVALID` covers a cursor from another owner, account, method, source, alias, operation or scope, a legacy feed
cursor issued before owner binding, and a token the real adapter did not issue; stored cursors live in process memory,
at most 256 of them, and a restart makes them `CURSOR_INVALID`. The four feed sources bind a digest of the
provider-reported current Telegram owner, so a cursor issued by another owner under the same alias is refused before
any event is read, dispatched or turned into another effect, and refusals never carry a raw Telegram user id. A legacy
feed cursor without an owner binding is refused the same way rather than accepted without an owner check; read again
without a cursor and pass `since` to start a fresh owner-bound read. Each feed operation also binds the exact stored
account session that verified the owner, and the binding is checked before and after every awaited dispatch; each
intermediate await before another library call is also rechecked, and a session change during the operation refuses
with `ACCOUNT_MISMATCH` before any further port or library call is dispatched or any result returned. A watch starts
only after the whole validated feed read succeeds, so a failed call starts no watch. An unreadable session is not
provider revocation: it calls no ended callback and reads work again once the stored session is readable. Watches,
listeners and updates are pinned to the exact establishing session and fail closed on a session change or unreadable
session; every note and timer firing rechecks current stored-session ownership, drops stale state and queued timers
without emitting, and a later successful call can start a fresh watch. Selected Saved Messages chat ids use the safe
non-numeric `self` token in event and folder cursor positions, and the Saved Messages cursor holds only its time,
last message id and owner digest, not the redundant owner chat id. A missing or unreadable Saved Messages chat,
including an explicit or mixed scope chat and a history lookup that answers no peer, refuses `INPUT_INVALID` with a
fixed sentence and next step that carry no raw user id. `PERMISSION_DENIED`
refuses a declined ask on `file_read` or a commit, refuses a `thread_read` whose scope
does not hold every chat of the page, refuses edit or delete of a message that is not the account's own, refuses cancelling a
scheduled message that is not the account's own, refuses a poll in a chat that forbids it, refuses sending a file in a
chat that forbids it, and refuses an invite the
account cannot send or the user's privacy settings refuse. `TOO_LARGE` covers a
folder scope with more than 100 chats active since the cursor, more than 50 private chats or more than five chat
pages for `direct_list`, more than 500 mentions for `mentions_list`, a thread over 500 replies or 65,536 bytes, a file over
20 MB for `file_read` or `plan_send`, a history read for a chat whose five library pages stopped before its limit
while the chat or `since` was not exhausted, whose next step is `Narrow the time window or the sender filter, then read
again.`, and a mentions read with more than 20 candidate chats or one chat whose five library pages stopped with more
to read before its window, whose next step is `Use a later since, then read again.` A history page shorter than 100
means the chat is exhausted and is answered short rather than refused.
`SOURCE_UNKNOWN` covers an unknown `source` on a feed method or `probe`.

## Writes and waits

A write on a Read-only account is `SCOPE_MISSING` and carries the account alias and the action's shortfall. A wait
from Telegram is `RATE_LIMITED` and carries `retryAfterSec`; every call, including uploads and downloads, is clamped to
one attempt and never sleeps through a wait, and each upload and download is bounded by `FILE_DEADLINE_MS` (120000
ms). The send call that follows uploads is not bounded by that deadline and follows only the caller's signal. A
transport, stopped or unknown failure during a write is `UNAVAILABLE` with the fixed redacted sentence that the
outcome is uncertain and no provider text; the caller checks Telegram before any new plan and never retries
automatically. A commit
takes only `{ planId }` and is mutating: under `options.access: "all"` it is allowed by default unless an explicit OpenCode rule asks or denies, under `ask-changes` it prompts before running, and under `read-only` it is refused. An unknown or expired plan is `PLAN_INVALID`; a plan whose
commit completed answers the first result again and writes nothing more; a plan whose commit started and failed is
`PLAN_USED`; a changed signed-in user is `ACCOUNT_MISMATCH`. A message changed after an edit or delete was planned, a
file changed, moved or became a link after a send was planned, a scheduled message changed or a group changed after its
cancellation or invite was planned, a scheduled time less than
30 seconds away, or a note plan whose `chat_id` is not the signed-in user, is `PLAN_INVALID`.

## Where the next step is

Every refusal carries one next step, and so does `status`. It names the call, the alias or the option that fixes the
failure, never a token, a query string or a person's data.
