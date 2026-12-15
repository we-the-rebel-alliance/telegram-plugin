# Configuration

The options and their defaults, generated from `capabilities.options`.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much the plugin's methods may do. |
| `accounts` | object | none | One profile per account alias. |
| `allowUntestedHost` | boolean | `false` | Start outside the tested OpenCode range. |
<!-- /generated:configuration -->

## Configure two accounts

```json
{
  "access": "ask-changes",
  "accounts": {
    "work": { "access": "write", "attribution": true },
    "personal": { "access": "read", "attribution": false }
  },
  "allowUntestedHost": false
}
```

- `access` is the ceiling. `all` runs every method, `ask-changes` asks before a non-read and `read-only` refuses one.
  Every method declared now is a read, so every level runs all three.
- `accounts` is one profile per alias. A profile has `access` (`read` or `write`, default `write`) and `attribution`
  (default `true`). Sign-in and writes arrive with later changes; the fields are validated now.
- `allowUntestedHost` starts the plugin outside `>=2.4.5 <2.6.0`. Leave it `false`: the plugin refuses an untested host
  with `HOST_UNTESTED` and a next step.
