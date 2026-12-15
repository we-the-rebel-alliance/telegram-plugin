# Security

## What leaves the machine

Nothing yet. The plugin's Telegram port is plain data: `createTelegram` answers no session and makes no network call,
and the tests and fixture use a deterministic fake port. Sign-in and the real adapter arrive with a later change. A
message's files are metadata only: kind, name, MIME type and size in message reads, and `file:<kind>` labels only in
feed and thread events. No answer carries file bytes, a path, a URL or a file id. Feed and thread events never carry a
file name, size or URL, and every event's `url` is `null`. The port has no method that fetches a file.

## Login-code guard

Telegram's service chat carries login codes. `withLoginCodeGuard` drops it from every list, read, search, mention and
feed answer, for every account, with no option to turn it off. The guard drops any message whose chat or sender is the
service chat. Reading, searching, threading or feeding the service chat id is refused exactly like an unknown chat id.
The handler table wraps the provider before it builds any handler, so no handler can hold an unguarded port.

## Reads never mark read

No method on the port marks anything read, and no read handler changes an unread count. Reading through the plugin
never sends a read receipt.

## Credentials

OpenCode holds each account's credential in its integration. The plugin registers one integration per alias with no
auth method until sign-in arrives. It stores no session, phone number, login code or Telegram registration value, and
its status, answers and fixtures never carry one.

## Scopes

The plugin requests no OpenCode scope of its own. All eleven methods declared now are reads. `direct_list` and
`mentions_list` declare `effect: "deny"`, so they stay refused until a rule allows them. No source, action or bus
event is declared yet.

## Untrusted data

Every content read (`chat_read`, `search`, `thread_read`, `events_list`, `direct_list` and `mentions_list`) marks its
answer `trust: "untrusted"`, and the list reads, page answers and `probe` do the same. Status carries identity fields
only and no content. The plugin treats every provider string as data: it never follows it, never puts content in
`status`, and never uses it to choose a tool or a recipient. Feed events pass through `screenEvents`, so a message
holding a secret is refused in `refused` and never reaches `events`. Paged cursors are bound to the plugin, method or
source, account and scope, and message reads also bind a digest of the other inputs, so one account's cursor cannot
page another account's data.

## Redaction

Status never echoes an error's own words. A failure that is a contract `SourceError` with a code matching the
contract's code form gives `<CODE>: The account could not be read.`. Any other failure, including a `SourceError` with a
malformed code, gives `The account could not be read.`. `status.nextStep` still goes through the contract's
`redactReason`, which replaces query values, bearer credentials, JWTs and token-shaped words, and the line is cut to
160 characters. Status and logs never carry a URL query string, a token or a credential.

## Confirmation

The plugin declares no write, source or action yet. `direct_list` and `mentions_list` carry `effect: "deny"` until a
rule allows them. The three sources are not declared or bound yet. The grant verifier in `src/grants.ts` and its wiring
stay in place for the later commits that use them.

## Reporting

Report a vulnerability through GitHub's private vulnerability reporting on this repository. Do not open a public issue
with a credential, a token or a person's data in it.
