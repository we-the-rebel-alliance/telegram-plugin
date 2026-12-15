# Send a message

Sending is two calls, not one. `plan_send` previews the message and writes nothing; `send_message` posts exactly the
plan a person confirmed. The provider is a fake, so the message stays in the process and the next page reads it.

## 1. Find the channel

`list_channels` answers the channels a person may post in, each an `id` and a `label`. The id is what `plan_send` takes.

## 2. Preview the message

Ask for `plan_send` with an account, the channel id and the words:

```json
{
  "account": "work",
  "channel": "C2",
  "text": "The rollout plan is ready for your review."
}
```

The answer is a plan, and it posts nothing:

| Field | Means |
|---|---|
| `planId` | the value `send_message` takes; unguessable, and one use only |
| `method` | the method that commits it, `send_message` |
| `output` | what the commit will answer: the account, the channel, the words and `trust: "untrusted"` |
| `reaches` | who the message lands with; it sits at the top level of the answer |
| `changes` | what the commit does, in words a person reads; it sits at the top level of the answer |
| `cost` | what sending costs |
| `trust` | always `untrusted`: the preview is data |

Show the person `changes` and `reaches`, which sit at the top level of the `plan_send` answer, beside `output`. The
words in `output.text` are exactly what the commit posts, so they are the words to approve. The commit's own answer is
`output` and `trust`: the action's output, with the message id the provider created.

## 3. Commit it

Ask for `send_message` with only the plan id:

```json
{ "planId": "the value plan_send answered" }
```

It answers `{ output, trust }`. `output` is the action's output: the account, the channel, the message id the provider
created and the words it posted. It emits `changed` so every app re-reads the feed.

## What the commit refuses

- `PLAN_INVALID`: the plan is missing, or it is not one `plan_send` wrote. The next step is to plan the message again.
- `PLAN_USED`: the plan was already committed. Plan again; a plan is spent once.
- `PERMISSION_DENIED`: the person's `access` is `read-only`, or the call has no OpenCode ask and no action grant.
- `INPUT_INVALID`: the preview's channel is not one the account has, or the text is empty or over 4,000 characters.

## Under an ask

`send_message` declares `effect: "ask"`, so the host asks before the commit under `access: "all"` as well as under
`access: "ask-changes"`: the manifest narrows the level, and a level never widens it. The plan is what the person sees,
and the commit runs only after the ask is answered, or with a host-signed grant for that plan. Under the `read-only`
level the commit is refused with `PERMISSION_DENIED`. A commit that reaches the plugin with neither an answered
ask nor a valid grant is refused, so the words that post are always words a person saw.
