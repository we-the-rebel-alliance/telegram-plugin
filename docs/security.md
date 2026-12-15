# Security

## What leaves the machine

Nothing yet. The plugin's Telegram port is plain data: `createTelegram` answers no session and makes no network call,
so every method, including `send`, `edit`, `remove`, `markRead`, `saveDraft`, `react`, `folderChats` and `watch`,
refuses with `NEEDS_SIGN_IN`, and the tests and fixture use a deterministic fake port. Sign-in and the real adapter
arrive with a later change. The message watch sends notes
that carry only a chat id, a sender id when present and a mention flag, never text, a title or a name, and they are
best effort: a missed note costs a consumer one later read. A message's files are metadata only: kind, name, MIME type
and size in message reads, and `file:<kind>` labels only in feed and thread events. No answer carries file bytes, a
path, a URL or a file id. Feed and thread events never carry a file name, size or URL, and every event's `url` is
`null`. The port has no method that fetches a file.

## Login-code guard

Telegram's service chat carries login codes. `withLoginCodeGuard` drops it from every list, read, search, mention, feed,
folder membership and plan answer, and refuses every write in it or with a non-canonical chat id, for every account,
with no option to turn it off. Every write means send, edit, removal, mark read, draft and reaction. The guard drops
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

## Credentials

OpenCode holds each account's credential in its integration. The plugin registers one integration per alias with no
auth method until sign-in arrives. It stores no session, phone number, login code or Telegram registration value, and
its status, answers and fixtures never carry one.

## Scopes

The plugin requests no OpenCode scope of its own. Twelve reads and the ten plans are class `read`. `commit_send`,
`commit_reply`, `commit_edit` and `commit_schedule` are class `send`, `commit_delete` is class `delete`, and `commit_mark_read`,
`commit_draft`, `commit_note`, `commit_react` and `commit_schedule_cancel` are class `write`, all with `effect: "ask"`, so every commit asks at
every access level, and the plugin's `read-only` option refuses it. A per-account profile with `access: read` refuses
every plan and commit with `SCOPE_MISSING`, and `status` lists one shortfall per declared action with `fix: "sign_in"`
and `signIn: { access: "write" }`. `direct_list` and `mentions_list` declare `effect: "deny"`, so they stay refused
at every access level until a rule allows them. An allowing rule added to an agent after the generated rules lets a
tool call run that one method, and `status.unguardedAgents` names that agent while `state` stays `ready`; over RPC a
denied method stays refused even with the rule because the plugin's own access setting is final there. The plugin
declares three private events sources, `telegram.chats`, `telegram.direct` and `telegram.mentions`, with their
operations; `events_list` and `thread_read` also assert `folders.list` because a folder scope reads folder membership.
`telegram.chats` declares the scope keys `chats` and `folders`; its `scope.suggest` names `chats_list` and lists chats
only, while folder ids come from `folders_list`. The plugin also declares ten actions, send, reply, edit, delete, mark
read, draft, note, react, schedule and cancel a scheduled message, and the `changed` event.

## Untrusted data

Every content read (`chat_read`, `search`, `thread_read`, `events_list`, `direct_list` and `mentions_list`) marks its
answer `trust: "untrusted"`, and the list reads, page answers, `probe`, plans and commits do the same. Status carries
identity fields only and no content. The plugin treats every provider string as data: it never follows it, never puts
content in `status`, and never uses it to choose a tool or a recipient. A write chat is a chat id or an `@username`,
never a title, and one send or reply reaches one recipient. A reply plan never copies the replied message's text into
the plan, and a reaction plan never copies the reacted message's text; their changes name only the message id, sender
name and party label. Edit and delete accept only the account's own messages: the message must have `out` true and the
signed-in user as its sender. A group administrator's sign-in may delete someone else's message at Telegram, and this
plugin never does. Feed events pass through `screenEvents`, so a message holding a secret is refused in `refused` and
never reaches `events`. A `changed` event is a content-free nudge: it carries only capability, account and reason, and
never message text, a title or a sender name. A folder scope confirms the chats in the folder at each call, never a
stored membership, and confirming a channel does not confirm its linked discussion group. Paged cursors are bound to
the plugin, method or source, account and scope, and message reads also bind a digest of the other inputs, so one
account's cursor cannot page another account's data.

## Redaction

Status never echoes an error's own words. A failure that is a contract `SourceError` with a code matching the
contract's code form gives `<CODE>: The account could not be read.`. Any other failure, including a `SourceError` with a
malformed code, gives `The account could not be read.`. `status.nextStep` still goes through the contract's
`redactReason`, which replaces query values, bearer credentials, JWTs and token-shaped words, and the line is cut to
160 characters. Status and logs never carry a URL query string, a token or a credential.

## Confirmation

Every write is previewed and then committed by the plan's id alone. All ten plans, `plan_send`, `plan_reply`,
`plan_edit`, `plan_delete`, `plan_mark_read`, `plan_draft`, `plan_note`, `plan_react`, `plan_schedule` and
`plan_schedule_cancel`, write nothing and answer what
a person confirms. All ten commits take only `{ planId }`, ask at every access level even for a local action, and
write once. Plans last 15 minutes; an unknown or expired plan is `PLAN_INVALID`; a plan whose commit completed answers
the first result again and writes nothing more; a plan whose commit started and failed is `PLAN_USED`. A commit checks
that the account is still signed in as the same Telegram user. The chat must be a chat id or `@username` from
`chats_list`, never a title, and one send or reply reaches one recipient. Send, reply and edit preview text that ends
with `Sent by an agent on my behalf.` unless the account's profile sets `attribution: false`; an edit does not double
the line. A draft and a note carry no line: the plugin sends nothing for a draft, and only the person reads Saved
Messages. A note goes only to the signed-in user's own Saved Messages, and its commit refuses a plan whose `chat_id`
is not that user. A draft sends nothing. A reaction is one standard emoji and replaces the account's earlier reaction
on that message, or `remove: true` removes it. Edit and delete read the message again at commit; a message whose text
or files changed after the plan refuses the commit with `PLAN_INVALID`, and a message that is no longer the account's
own is `PERMISSION_DENIED`. Mark read covers only the messages up to the newest id at the preview. A Read-only account
refuses every plan and commit with `SCOPE_MISSING`. On `RATE_LIMITED`, the refusal carries Telegram's wait in
`retryAfterSec` and the plugin never retries. The login-code guard refuses every write in the service chat before the
inner port. `direct_list` and `mentions_list` carry `effect: "deny"` until a rule allows them. The grant verifier in
`src/grants.ts` and its wiring are in place for host-signed action grants, and local actions accept a grant with or
without confirmation.

## Reporting

Report a vulnerability through GitHub's private vulnerability reporting on this repository. Do not open a public issue
with a credential, a token or a person's data in it.
