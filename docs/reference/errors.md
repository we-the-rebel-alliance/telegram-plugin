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

## Writes and waits

A write on a Read-only account is `SCOPE_MISSING` and carries the account alias and the action's shortfall. A wait
from Telegram is `RATE_LIMITED` and carries `retryAfterSec`; the plugin reports the wait and never retries. A commit
takes only `{ planId }` and asks at every access level. An unknown or expired plan is `PLAN_INVALID`; a plan whose
commit completed answers the first result again and sends nothing more; a plan whose commit started and failed is
`PLAN_USED`; a changed signed-in user is `ACCOUNT_MISMATCH`.

## Where the next step is

Every refusal carries one next step, and so does `status`. It names the call, the alias or the option that fixes the
failure, never a token, a query string or a person's data.
