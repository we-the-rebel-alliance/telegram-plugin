# Accounts

Several aliases at once, each signed in separately.

<!-- generated:accounts -->
Accounts are held by the **integration** mechanism: the plugin holds the credentials.

| Field | Type | Required |
|---|---|---|
| `access` | `read` \| `write` | no |
| `attribution` | boolean | no |
<!-- /generated:accounts -->

## Sign in

The mechanism is `integration`: the plugin registers one OpenCode integration per alias, named `telegram` for
`default` and `telegram-work` / `telegram-personal` for the other aliases, and OpenCode holds each account's credential
in that integration. Each integration holds its own session, so two aliases are two independent sign-ins.

Sign in from OpenCode's sign-in screen for the alias's integration with the method `Phone number and login code`.
There is no QR sign-in. The form asks for the person's phone number in international format and the two-step password
when the account has one. When neither the environment nor the host's connector broker supplies a shared Telegram
registration, the form also asks for the person's own `api_id` and `api_hash` from my.telegram.org. OpenCode then asks
for the login code Telegram sends; the attempt's instructions say where the code went.

The client opened for sign-in receives raw server updates and has no updates loop. A start is bounded at
`BEGIN_DEADLINE_MS` (30000 ms) while it opens the client and sends the code; at the deadline it refuses with the fixed
could-not-be-reached refusal and closes the client. The attempt is registered as soon as the code is accepted, so a
dispose or abort in the following microtask gap closes the client once and leaves no live attempt. When Telegram refuses
the code request with code 406, the plugin waits at most `NOTICE_WAIT_MS` (3000 ms) for a popup service notification
and, when one arrives, adds ` and said: "<text>"` to the refusal. A notification that arrived before the refusal is
handled counts at once. The raw notice is first cut to 4096 characters with `cutText`, and the whole remaining text is
screened at both screen steps. The text is then cleaned in this order: invisible characters removed; one line; NFKC
normalisation, dropping combining marks and U+20E3 after a digit; every double-quote character, including typographic,
low, angle and fullwidth ones, changed to a single quote; every `next step` marker with any run of spaces and colons
after the words, including U+2236, rewritten without them, in any letter case; secrets screened; every run of 24 or more
characters from `A-Z a-z 0-9 _ + / = -` that holds at least one digit replaced by `[removed]`; every digit sequence of
four or more digits replaced by `[number]`, where a sequence continues over any run of characters that are neither
letters nor digits; secrets screened again; and cut to at most 200 characters without splitting a surrogate pair. If
the first screen redacts, that redaction is the result. Masking happens before the 200-character cut, and an empty
result means no notification. Only a notification with `popup` true counts. Any other rejection, and any success, does
not wait. Every refusal that a start builds from a Telegram answer to the code request names the checked RPC name in
brackets at the end of its `what`, once, with a trailing `_%d` shown as `_X`. A phone number Telegram answers with
`PHONE_NUMBER_INVALID` at a start refuses with
`INPUT_INVALID`: `Telegram refused that phone number (PHONE_NUMBER_INVALID)`, whose next step is `Check that it is the
number of the Telegram account. If it is right, wait a few minutes and start the sign-in again.` The local phone check
before calling Telegram keeps its own refusal. Finish and calls outside sign-in keep the old phone refusal. Abort during
a start, including the notification wait, refuses promptly as stopped; dispose refuses promptly as shutting down; both
close the client once, and dispose waits for that close.

A Telegram registration is **shared** when the deployment supplies one through `TELEGRAM_API_ID` and
`TELEGRAM_API_HASH` or through the host's connector broker. The environment comes first, as the explicit local
override: both variables set and valid means the broker is never asked, and a half-set or malformed pair reports the
fixed problem sentence from `src/registration.ts`, switches the broker route off and asks for an own registration.
When neither variable is set, the plugin asks the host's connector broker lazily and holds the pair in memory only for
at most its stated life and never more than ten minutes, then asks again when it needs the registration. The shared
form has no registration fields, and the form is rebuilt when the broker's answer changes. When no route supplies a
shared registration, the registration is **own**: the form asks for `api_id` and `api_hash` from my.telegram.org.

What is stored: OpenCode's credential store holds the session and, for an own registration, those two values. The
credential's metadata holds whether the registration is shared or own, plus the account's Telegram user id and name
and its username when it has one; the phone number is not among them. A shared registration from the broker is never
stored. The plugin keeps no credential file. The plugin never stores the phone number, login code or two-step password
in a file or credential store, and never logs them or puts them in an answer. The plugin holds the two-step password in
memory only for its own sign-in attempt, and never stores or logs it. It clears the password at once when the sign-in
succeeds, when that attempt ends on any refusal from Telegram including a wrong code, when the ten minute limit
passes, when the next sign-in for the same account starts and when the plugin is disposed. A locally malformed code
leaves the attempt and password live for a corrected code until one of those ends the attempt, so the password can
stay in memory for up to ten minutes when the person never enters a code or tries only a locally malformed one.

An account signed in with the shared registration keeps working after a restart because the plugin reads the
registration again when it builds the client; a live client and a sign-in attempt in progress keep the registration
they were built with. An account with an own registration always uses its own, and the shared source is never
consulted for it. A form shown without registration fields whose shared registration can no longer be read refuses the
sign-in with `UNAVAILABLE`: `the deployment's shared Telegram registration could not be read, and this sign-in carried
no own Telegram registration`, with the next step `Start the sign-in again from OpenCode's sign-in screen. If the form
now asks for a Telegram registration, enter your own; if this repeats, tell the person who runs the deployment.` A
client that needs a shared registration and cannot read it refuses with `UNAVAILABLE`: `the shared Telegram
registration for the account "<alias>" could not be read from the deployment`, with the next step `Try again in a
moment. The account stays signed in; do not sign in again.` The account is not signed out.

Known limits: the host form has no masked field, so the two-step password shows in clear as it is typed. A sign-in
attempt lasts ten minutes. A code Telegram rejects is refused, both OpenCode and the plugin close the attempt and
clear the two-step password at once, and the person starts the sign-in again, which makes Telegram send a new code. A
locally malformed code (empty after trimming, longer than 64 characters or with a control character) is refused with
the same wrong-code refusal without calling Telegram; OpenCode ends its attempt, while the plugin keeps its own attempt
and the two-step password live for a corrected code until the next sign-in, the ten minute limit, dispose or a refusal
from Telegram ends it. A wrong two-step password is refused, OpenCode ends the attempt, and the plugin closes its own
attempt too; the person starts the sign-in again, which makes Telegram send a new code. Switching an account from a
shared registration to an own one is not offered while a shared registration is set.

When the sign-in for an alias is removed in OpenCode, OpenCode calls the integration's `revoke`, which the plugin
implements; it signs the session out at Telegram, and OpenCode then removes the stored credential. `revoke` only signs
out; OpenCode removes the credential. The sign-out attempt is bounded at `DISPOSE_WAIT_MS` (5000 ms). If Telegram cannot
be reached or does not answer within that bound, `revoke` rejects with the fixed could-not-be-reached refusal and
OpenCode logs its warning, then removes the stored credential either way, and the removal looks the same to the person.
Nothing on screen says the sign-out was not confirmed. The background sign-out destroys its client when `logOut`
settles or after `CANCEL_GRACE_MS` (30000 ms), and the sign-in port's `signOut` rejects with the fixed
could-not-be-reached refusal at that deadline, so a caller knows the session may still be signed in at Telegram;
`revoke` consumes that late rejection. When the credential is unreadable or its registration is absent, `revoke` makes
no call. When the shared registration cannot be read from the broker, `revoke` makes no sign-out call and rejects with
the fixed could-not-be-reached refusal, so the host logs the refusal; the session may stay in the person's device list
at Telegram, and the person can end it under Devices in Telegram's own settings. After a disconnect, check the device
list in Telegram's own settings and end the session there if it is still listed. An ended session is signed out
without an error because there is nothing left to end.

After sign-in, `status` reports the alias as ready with its owner and `accounts_list` lists the alias, its Telegram user
id, name and username. Reads and writes go through the real adapter. When Telegram ends a session, `status` reports the
alias as `needs_sign_in` again with a next step to sign in, and other calls refuse with `NEEDS_SIGN_IN` and the next
step to sign in to that integration from OpenCode's sign-in screen.

## Picking an account

Pass `account: "<alias>"` on a method that takes one (`probe`, the reads, `plan_send`, `plan_reply`, `plan_edit`,
`plan_delete`, `plan_mark_read`, `plan_draft`, `plan_note`, `plan_react`, `plan_schedule`, `plan_schedule_cancel`,
`plan_poll`, `plan_invite`, `plan_forward`, `plan_pin`, `plan_unpin`, `plan_archive`, `plan_poll_close` and
`plan_file_export`). With two aliases and no account, the call
is refused with `ACCOUNT_REQUIRED`, whose next step lists the aliases. An alias the plugin does not serve is
`ACCOUNT_UNKNOWN`. `status` and `accounts_list` take no account. `commit_send`, `commit_reply`, `commit_edit`,
`commit_delete`, `commit_mark_read`, `commit_draft`, `commit_note`, `commit_react`, `commit_schedule`,
`commit_schedule_cancel`, `commit_poll`, `commit_invite`, `commit_forward`, `commit_pin`, `commit_unpin`,
`commit_archive`, `commit_poll_close` and `commit_file_export` take only `{ planId }`; the
register runs them as the account stored in the plan.

## Status

`status` lists every alias in the order the options name them, with `ready`, `needs_sign_in` or `error`, its
`integrationID`, and the owner when an alias is ready. A failure's reason never carries an error's own words: a
`SourceError` whose code matches the contract's code form gives `<CODE>: The account could not be read.`, and any other
failure gives `The account could not be read.`. When an alias is ready with `access: "read"`, its entry carries
`shortfalls`, one per declared action in manifest order: for send, `what` is `Telegram: send a message`; for reply,
`Telegram: reply to a message`; for edit, `Telegram: edit a message`; for delete, `Telegram: delete a message`; for
mark read, `Telegram: mark a chat read`; for draft, `Telegram: save a draft`; for note, `Telegram: write a note to
Saved Messages`; for react, `Telegram: add or remove a reaction`; for schedule, `Telegram: schedule a message`; for
cancel a scheduled message, `Telegram: cancel a scheduled message`; for create a poll, `Telegram: create a poll`; for
invite a person to a group, `Telegram: invite a person to a group`; for forward a message, `Telegram: forward a
message`; for pin a message, `Telegram: pin a message`; for unpin a message, `Telegram: unpin a message`; for archive or
unarchive a chat, `Telegram: archive or unarchive a chat`; for close a poll, `Telegram: close a poll`; and for export a
file attachment, `Telegram: export a file attachment`; all have `fix: "sign_in"` and
`signIn: { access: "write" }`. A Read and write alias carries no shortfalls. `accounts_list` lists every signed-in
alias as `{ accounts, trust: "untrusted" }`.

## The profile fields

Each alias carries a profile with two fields, and both take effect for writes. `access` is `read` or `write` (default
`write`): a `read` account is Read-only, so every plan and commit, from `plan_send` and `commit_send` through
`plan_mark_read`, `commit_mark_read`, `plan_draft`, `commit_draft`, `plan_note`, `commit_note`, `plan_react`,
`commit_react`, `plan_schedule`, `commit_schedule`, `plan_schedule_cancel`, `commit_schedule_cancel`, `plan_poll`,
`commit_poll`, `plan_invite`, `commit_invite`, `plan_forward`, `commit_forward`, `plan_pin`, `commit_pin`,
`plan_unpin`, `commit_unpin`, `plan_archive`, `commit_archive`, `plan_poll_close`, `commit_poll_close`,
`plan_file_export` and `commit_file_export`, refuses it with `SCOPE_MISSING`, carrying the account and the
action's shortfall, and `status` reports
the shortfalls. `attribution` is a boolean (default `true`): every previewed text of a send, reply, edit or scheduled
message ends with
`Sent by an agent on my behalf.` unless the account sets `attribution: false`, when the words go alone. An edit does
not double the line when the words already end with it. A poll adds the line to its question after one space unless the
account sets `attribution: false`, and the question plus the line must fit 255 characters. Line breaks and repeated
spaces in a question or an option become one space. A draft and a note never carry it. The profile does not change how
an alias signs in: each integration uses `Phone number and login code`.
