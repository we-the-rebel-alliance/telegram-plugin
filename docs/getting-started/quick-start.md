# Quick start

This page starts once the plugin is installed; [installation](installation.md) has the command. The real adapter is
built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one run by a person, on
16 December 2026, with one personal account, its own Telegram registration and one private supergroup; the rest is
unproven. Every test uses fakes and stub clients and no test opens a connection;
see [The first real run](../development/testing.md#the-first-real-run).

## 1. Add accounts

The plugin options hold one profile per account alias. With no profile the plugin serves `default`, and the plugin
registers the integration named `telegram`.

```json
{
  "accounts": {
    "work": { "access": "write", "attribution": true },
    "personal": { "access": "read", "attribution": false }
  }
}
```

A profile has `access` (`read` or `write`, default `write`) and `attribution` (default `true`). Both profile fields take
effect once the account is signed in. With two aliases configured, a call that takes an account must name one, or it is
refused with `ACCOUNT_REQUIRED`.

## 2. Sign in

Before OpenCode starts, set the deployment's shared Telegram registration in `TELEGRAM_API_ID` and
`TELEGRAM_API_HASH` when it has one; the plugin reads both once when it starts. When neither is set, the plugin asks
the host's connector broker for a shared registration lazily, and when no route supplies one the form asks for the
person's own `api_id` and `api_hash` from my.telegram.org. See [configuration](../configuration.md) and
[accounts](../accounts.md) for the shared and own registration rules and the known limits.

Start OpenCode. Sign in each account from OpenCode's sign-in screen for its integration: `telegram` for `default`, or
`telegram-<alias>` for another alias, with the method `Phone number and login code`. There is no QR sign-in.

The form asks for the account's phone number in international format, the two-step password when the account has one,
and the Telegram registration values when the deployment sets no shared registration. OpenCode then asks for the login
code Telegram sends; the attempt's instructions say where the code went.

The attempt lasts ten minutes. The host form has no masked field, so the two-step password shows in clear as it is
typed. A code Telegram rejects or a wrong two-step password is refused, OpenCode ends the attempt, and the person
starts the sign-in again, which makes Telegram send a new code. A locally malformed code (empty after trimming, longer
than 64 characters or with a control character) is refused without calling Telegram; OpenCode ends its attempt, while
the plugin keeps its own attempt and two-step password live for a corrected code. When the sign-in for an alias is
removed in OpenCode, OpenCode
calls the integration's `revoke`, which the plugin implements; it signs the session out at Telegram, and OpenCode then
removes the stored credential. `revoke` only signs out. The sign-out attempt is bounded at `DISPOSE_WAIT_MS` (5000 ms).
If Telegram cannot be reached or does not answer within that bound, `revoke` rejects with the fixed could-not-be-reached
refusal and OpenCode logs its warning, then removes the stored credential either way, and the removal looks the same to
the person. Nothing on screen says the sign-out was not confirmed. The background sign-out destroys its client when
`logOut` settles or after `CANCEL_GRACE_MS` (30000 ms), and the sign-in port's `signOut` rejects with the fixed
could-not-be-reached refusal at that deadline, so a caller knows the session may still be signed in at Telegram;
`revoke` consumes that late rejection. After a disconnect, check the device list in Telegram's own settings and end the
session there if it is still listed.

## 3. Ask for status

Ask the agent for the plugin's `status`. It names the version, the OpenCode host, one entry per alias
with its `integrationID`, state and owner, and the one next step. It needs no account and reads no content. An alias
without a session reports `needs_sign_in` with a next step to sign in. After sign-in it reports `ready` with its owner.
If Telegram ends a session, `status` reports `needs_sign_in` again with a next step to sign in.

## 4. List signed-in accounts

Ask for `accounts_list`. It needs no account and answers every signed-in alias in the options' order as
`{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }`. An alias without a session is left out;
`status` reports its state. With no signed-in alias the answer is `{ "accounts": [], "trust": "untrusted" }`.

## 5. Probe one account

Ask for `probe` with an account alias to read its owner and `trust: "untrusted"`. With two aliases, leaving `account`
out is refused with `ACCOUNT_REQUIRED`, and an alias the plugin does not serve is `ACCOUNT_UNKNOWN`. Without a session
`probe` refuses with `NEEDS_SIGN_IN` and names the alias's integration. Pass `source` as `chats`, `direct`,
`mentions`, `saved`, `chats-list`, `inbox`, `folders` or `scheduled` to name a declared source in the answer; any other
source is `SOURCE_UNKNOWN`.

## 6. Read chats, threads and feeds

When an account is signed in, `chats_list` lists its chats by recency and `folders_list` lists its folders. `chat_read`
reads one chat's messages newest first, and `search` searches one chat or every chat. Pass a chat id, `@username`, `me`
or a title; an ambiguous title returns the candidates.

The event feeds and thread read answer contract pages. `thread_read` reads a reply thread, forum topic, channel post's
comments or reply chain whole, oldest first. `events_list` lists the messages of `scope.chats` (ids from `chats_list`),
`scope.folders` (ids from `folders_list`) or both, oldest first; a folder means the chats in it at each read, and
confirming a channel does not confirm its linked discussion group. `direct_list` lists the private chats both ways
with own messages marked `self: true`, `mentions_list` lists the mentions of the signed-in user, and `saved_list`
streams personal Saved Messages oldest first. The list feeds page with `limit` and `cursor`; `thread_read` has no pages
and refuses a thread whole when it is over 65,536 bytes or over 500 replies, whichever comes first. A folder scope reads
each chat in ascending message id order and merges by effective date, the running maximum of the dates so far in that
chat's read, while events keep their real dates. It reads at most 100 active chats since the cursor, holds back
messages whose effective date is in the current second with every later message of that chat, and keeps a 60 second
floor behind the clock on a drained cursor. `scope.suggest` lists chats, and folder ids come from `folders_list`.
The four snapshot reads are `chats_snapshot` for `telegram.chats.list` (`source: "chats-list"`), `inbox_snapshot` for
`telegram.inbox` (`source: "inbox"`), `folders_snapshot` for `telegram.folders` (`source: "folders"`) and
`scheduled_snapshot` for `telegram.scheduled` (`source: "scheduled"`).

The plugin declares eight private sources: four events sources (`telegram.chats`, `telegram.direct`,
`telegram.mentions` and `telegram.saved`) and four snapshot sources (`telegram.chats.list`, `telegram.inbox`,
`telegram.folders` and `telegram.scheduled`). It declares eighteen actions (send, reply, edit, delete, mark read, draft,
note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group, forward a message, pin a
message, unpin a message, archive or unarchive a chat, close a poll and export a file attachment) and the `changed` bus
event. A `changed` event is a nudge to read again with reason `message`
and carries no content; the watch opens after the first successful port call for an alias and notes are best effort. The
login-code service chat is never listed, read, searched, mentioned, fed or watched, and every write in it is refused.
Reads never mark anything read. Message reads and feeds carry files as metadata only, as `file:<kind>` labels in feed
and thread events. A feed or thread event carries an `https://t.me` link for a supergroup or channel message and for a
private chat whose other person or bot has a username, a `tg://user?id=<chat id>` link for a user or bot with no
username, and `url: null` for a basic group and Saved Messages. `mentions_list` holds no chat, so it carries
`https://t.me/c/<channel>/<message id>` for a supergroup or channel and `tg://user?id=<chat id>` for a positive user or
bot chat id, with `url: null` for a basic group. The `direct` and `mentions` sources
add the Decisions labels `self`, `self-reply`, `direct`, `dm`, `group` and `channel:<chat id>` as they apply.
`file_read` alone fetches one file's bytes into `telegram-files` inside the working folder and answers a path inside the
working folder. It is class `export` and mutating under plugin-contract v0.8.3: under `options.access: "all"` it is
allowed by default unless an explicit OpenCode rule asks or denies, under `ask-changes` it prompts before running, and
under `read-only` it is refused.

## 7. Send, reply and change messages

With a signed-in account, every action is two calls. A send is previewed with `plan_send`:

```json
{ "account": "work", "to": "2100101", "text": "The build is ready." }
```

Show the person the preview: it names the account, the chat, who the message reaches and the exact `text`, which ends
with `Sent by an agent on my behalf.` unless the profile sets `attribution: false`. Then commit the `planId` the preview
answered, with `{ planId }` alone:

```json
{ "planId": "<the planId from plan_send>" }
```

`commit_send` is mutating: under `options.access: "all"` it is allowed by default unless an explicit user OpenCode
`ask` or `deny` rule applies, under `ask-changes` it prompts before running, and under `read-only` it is refused. It
sends once. `plan_reply` and `commit_reply` work the same way for one
message, with `chat`, `message` and `text`, or with a feed event's `external_id` as it is in place of `chat` and
`message`. `plan_edit` and `commit_edit` change the text of the account's own message,
and `plan_delete` and `commit_delete` remove it for everyone; someone else's message is refused, and both read the
message again at commit. `plan_mark_read` and `commit_mark_read` mark a chat read up to the newest message at the
preview. `plan_draft` and `commit_draft` save one draft and send nothing. `plan_note` and `commit_note` write a note to
the account's own Saved Messages. `plan_react` and `commit_react` set one standard emoji as the account's own reaction,
replacing any earlier one, or remove it with `remove: true`. `plan_schedule` and `commit_schedule` schedule one text
message at an `at` with seconds and a time zone, such as `2027-01-05T09:00:00Z`, at least one minute and at most 365
days ahead; the commit refuses a time under 30
seconds away, and the message carries the agent line as a sent message does. `scheduled_list` lists one chat's own queue
with scheduled ids that are not message ids, and `plan_schedule_cancel` and `commit_schedule_cancel` cancel only the
account's own scheduled messages. `plan_poll` and `commit_poll` create a poll with 2 to 10 different options, a question
of at most 255 characters and options of at most 100, anonymous unless asked otherwise; the line that says an agent sent
it is added to the question after one space unless the account turned `attribution` off, and the question plus the line
must fit 255 characters. Line breaks and repeated spaces in a question or an option become one space. `poll_read`
reads its results, the plugin never votes, and hidden results leave out voters and the total. `plan_invite` and
`commit_invite` add one person to one existing group or supergroup, never to a channel and never a bot; the plugin never
creates, joins or leaves a group. `plan_forward` and `commit_forward` forward one message (`from_chat`, `message`,
`to`); `plan_pin` and `commit_pin` pin one (`chat`, `message`, optional `notify`), and `plan_unpin` and `commit_unpin`
unpin one; `plan_archive` and `commit_archive` archive or unarchive a chat (`chat`, `archived`); `plan_poll_close` and
`commit_poll_close` permanently close one of the account's own polls (`chat`, `message`); and `plan_file_export` and
`commit_file_export` download one attachment safely into `telegram-files/` (`chat`, `message`, optional `file`). An
edit and a scheduled message end with the agent line unless the account turned `attribution` off; a draft and a note
carry no agent line. A chat is a chat id or `@username` from `chats_list`, never a title, and one send or reply reaches
one recipient. Every commit is mutating under plugin-contract v0.8.3: under `options.access: "all"` it is allowed by
default unless an explicit user OpenCode `ask` or `deny` rule applies, under `ask-changes` it prompts before running,
and under `read-only` it is refused, including for the local actions. A Read-only account refuses every plan and commit
with `SCOPE_MISSING`, and `status` lists one shortfall per action. On `RATE_LIMITED`, report Telegram's wait and do not
retry. A plan lasts 15 minutes; an unknown or expired `planId` is `PLAN_INVALID`; a `planId` whose commit completed
answers the first result again and writes nothing more; a `planId` whose commit started and failed is `PLAN_USED`.

[Capabilities](../capabilities.md) lists every method, source, action and bus event.
