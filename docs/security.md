# Security

## What leaves the machine

Nothing yet. The plugin's Telegram port is plain data: `createTelegram` answers no session and makes no network call,
and the tests and fixture use a deterministic fake port. Sign-in and the real adapter arrive with a later change.

## Credentials

OpenCode holds each account's credential in its integration. The plugin registers one integration per alias with no
auth method until sign-in arrives. It stores no session, phone number, login code or Telegram registration value, and
its status, answers and fixtures never carry one.

## Scopes

The plugin requests no OpenCode scope of its own. All three methods declared now are reads.

## Untrusted data

`probe` and `accounts_list` mark their answers `trust: "untrusted"`. Status carries identity fields only and no
content. The plugin treats every provider string as data: it never follows it, never puts content in `status`, and
never uses it to choose a tool or a recipient.

## Redaction

Status never echoes an error's own words. A failure that is a contract `SourceError` with a code matching the
contract's code form gives `<CODE>: The account could not be read.`. Any other failure, including a `SourceError` with a
malformed code, gives `The account could not be read.`. `status.nextStep` still goes through the contract's
`redactReason`, which replaces query values, bearer credentials, JWTs and token-shaped words, and the line is cut to
160 characters. Status and logs never carry a URL query string, a token or a credential.

## Confirmation

The plugin declares no write, source or action yet. The grant verifier in `src/grants.ts` and its wiring stay in place
for the later commits that use them.

## Reporting

Report a vulnerability through GitHub's private vulnerability reporting on this repository. Do not open a public issue
with a credential, a token or a person's data in it.
