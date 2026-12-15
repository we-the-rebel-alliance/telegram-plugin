# Capabilities

Every method, source, action and bus event the manifest declares.

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | `account.read` |
| `accounts_list` | read | none | `account.read` |
| `probe` | read | optional | `account.read` |

### Sources

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|

### Actions

None.

### Bus events

None.
<!-- /generated:capabilities -->

## Notes

- **`status`** reads no account. It reports the plugin's version, the OpenCode host, one entry per alias with its
  `integrationID`, state and owner, the agents whose rules miss the generated ones and any next step. It carries no
  content, no credential and no state kept after `register`. One failing alias never hides another alias's state.
- **`accounts_list`** reads no account. It lists every signed-in alias in the options' order as
  `{ accounts: [{ account, userId, user?, username? }], trust: "untrusted" }`. An alias without a session, or whose
  read fails for another reason, is left out; `status` reports its state.
- **`probe`** takes an optional account. It reads one alias's owner from the Telegram port as
  `{ account, owner: { id, label }, trust: "untrusted" }`. The owner id is `telegram:<Telegram user id>`. It reads no
  content. The plugin has no source yet, so any `source` is refused with `SOURCE_UNKNOWN`.
- **The provider is a plain-data port.** `createTelegram` in `src/provider/telegram.ts` has no sign-in yet, so it
  refuses every alias with `NEEDS_SIGN_IN` and names the alias's integration. The tests and the conformance fixture use
  the fake port with two synthetic accounts; see [architecture](architecture.md).
