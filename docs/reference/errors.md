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

## Reads and limits

`INPUT_INVALID` covers a malformed scope and folder ids that are not canonical decimal strings from `folders_list`.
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
`CURSOR_INVALID` covers a cursor from another account, method, source or scope. `PERMISSION_DENIED`
refuses `direct_list`, `mentions_list` and `file_read` until a rule allows them, refuses a `thread_read` whose scope does not hold
every chat of the page, refuses edit or delete of a message that is not the account's own, refuses cancelling a
scheduled message that is not the account's own, refuses a poll in a chat that forbids it, refuses sending a file in a
chat that forbids it, and refuses an invite the
account cannot send or the user's privacy settings refuse. `TOO_LARGE` covers a
folder scope with more than 100 chats active since the cursor, more than 50 private chats or five chat pages for
`direct_list`, more than 500 mentions for `mentions_list`, a thread over 500 replies or 65,536 bytes, and a file over
20 MB for `file_read` or `plan_send`.
`SOURCE_UNKNOWN` covers an unknown `source` on a feed method or `probe`.

## Writes and waits

A write on a Read-only account is `SCOPE_MISSING` and carries the account alias and the action's shortfall. A wait
from Telegram is `RATE_LIMITED` and carries `retryAfterSec`; the plugin reports the wait and never retries. A commit
takes only `{ planId }` and asks at every access level. An unknown or expired plan is `PLAN_INVALID`; a plan whose
commit completed answers the first result again and writes nothing more; a plan whose commit started and failed is
`PLAN_USED`; a changed signed-in user is `ACCOUNT_MISMATCH`. A message changed after an edit or delete was planned, a
file changed, moved or became a link after a send was planned, a scheduled message changed or a group changed after its
cancellation or invite was planned, a scheduled time less than
30 seconds away, or a note plan whose `chat_id` is not the signed-in user, is `PLAN_INVALID`.

## Where the next step is

Every refusal carries one next step, and so does `status`. It names the call, the alias or the option that fixes the
failure, never a token, a query string or a person's data.
