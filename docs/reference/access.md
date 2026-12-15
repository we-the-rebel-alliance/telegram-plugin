# Access

`access` is the plugin's ceiling. It has three levels, and the default is `all`.

| Level | Runs a read | Runs a write |
|---|---|---|
| `all` | yes | yes |
| `ask-changes` | yes | asks the person first |
| `read-only` | yes | no |

Every method declared now is a read: `status`, `accounts_list` and `probe`. They run at all three levels. The plugin
declares no write yet.

## Account profiles

Each account profile carries two fields:

- `access` is `read` or `write`, default `write`. It records the person's choice for the account; sign-in and writes
  arrive with later changes.
- `attribution` is a boolean, default `true`. It will say in each message the plugin sends through the account that an
  agent sent it.

## Permissions

The plugin declares no OpenCode scope of its own. Its methods assert the operation `account.read` on the resource
`<alias>:account.read`, and their permission actions are `telegram.<method>`.
