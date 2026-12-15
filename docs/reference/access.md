# Access

`access` is the plugin's ceiling. It has three levels, and the default is `all`.

| Level | Runs a read | Runs a write |
|---|---|---|
| `all` | yes | yes |
| `ask-changes` | yes | asks the person first |
| `read-only` | yes | no |

Telegram has one write, `send_message`, and it declares `effect: "ask"`. That narrows every level: under `all` and under
`ask-changes` the person confirms the plan before the commit runs, and under `read-only` the commit is refused with
`PERMISSION_DENIED`. Every read runs at all three levels.

## How the write asks

A write is a planning read and a commit. `plan_send` previews `output`, `reaches`, `changes`, `cost` and `trust`.
`send_message` receives that stored plan as `call.plan` and writes only what the preview showed. Under `ask-changes` the
person confirms the plan; under `read-only` the call is refused.

## Permissions

The plugin declares no OpenCode scope of its own. The vendor's MCP OAuth scopes are the provider's, and `probe` reports
the scopes the sign-in holds, so a person can tell a read-only sign-in from a wider one.
