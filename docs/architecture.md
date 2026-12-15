# Architecture

## Layers

| Layer | Files | Does |
|---|---|---|
| Entry | `src/index.ts` | `Plugin.define({ id, setup })`, `assertHost`, the skills, the account wiring and one `register` call |
| Accounts | `src/accounts.ts` | one OpenCode integration per alias, through the contract's `accounts` module |
| Manifest | `src/manifest.ts` | reads `package.json` `capabilities` and checks it with the contract's validator |
| Skills | `src/skills.ts` | reads every `skills/<name>/SKILL.md`, parses its YAML frontmatter (including `>` and `|` block scalars), checks it and registers it with `ctx.skill.transform` |
| Handlers | `src/handlers/` | one handler per method: the input, the answer schema, the description and the work |
| Provider | `src/provider/port.ts`, `src/provider/telegram.ts` | the plain-data Telegram port and `createTelegram`, which refuses every alias with `NEEDS_SIGN_IN` until sign-in arrives |

The entry is deliberately thin. `assertHost` refuses a host outside the manifest's range before anything registers.
`register` from the contract wires doors 1 to 3: one agent tool per method in the `telegram` namespace, the same tools
in Code Mode, one RPC registration under `telegram`, the permission assertions on `<alias>:<operation>`, and the access
rules inserted into every agent. This repository never calls `ctx.tool`, `ctx.rpc` or `ctx.permission` itself.

## The call path

1. OpenCode loads `dist/index.js` through the package's `./server` export and calls `setup(ctx)`.
2. `assertHost` refuses an OpenCode release outside `>=2.4.5 <2.6.0`, unless `allowUntestedHost` is set.
3. The account wiring in `src/accounts.ts` adds one integration per alias through `ctx.integration.transform`, named
   `telegram` or `telegram-<alias>`, with no auth method until sign-in arrives.
4. `register` checks the handler table against `capabilities.methods`, resolves the accounts from the options,
   generates the access rules into every agent, and registers the tools and the single RPC id.
5. `src/skills.ts` registers each `skills/<name>/SKILL.md` through `ctx.skill.transform`, because OpenCode does not
   discover a plugin's `skills/` directory on its own.
6. A call resolves the account, validates the input against the handler's schema, asserts the method's operations,
   runs the handler against the Telegram port, checks the answer and maps a failure to the contract's error table.

## The provider

`src/provider/port.ts` is the one interface the handlers know: `TelegramPort.user(alias, signal)`, which answers the
Telegram user an account's session is signed in as, in plain data and with no phone number. `src/provider/telegram.ts`
exports `createTelegram`, the port the plugin runs with. It has no sign-in yet, so every alias refuses with
`NEEDS_SIGN_IN` and a next step that names the alias's integration. The sign-in change adds the real adapter and the one
Telegram client library at this boundary.

The tests and the conformance fixture answer the same port with `test/support/fake.ts`: two synthetic accounts,
`personal` and `work`, with fixed users, one username and no phone number. A test can give an alias no session or make
it fail with another error, and the fake records the reads it received.

## OpenCode APIs

| API | Who calls it |
|---|---|
| `Plugin.define` | `src/index.ts` |
| `ctx.app.version`, `ctx.options` | `assertHost` in `src/index.ts` |
| `ctx.integration.transform` | `src/accounts.ts` |
| `ctx.skill.transform` | `src/skills.ts` |
| `ctx.agent.transform` | `register`'s access rules |
| `ctx.agent.list` | `register`, and `call.unguardedAgents()` for status |
| `ctx.tool.transform`, `ctx.rpc.register`, `ctx.permission.assert` | `register` only |

## State and caching

The plugin keeps no content cache and no credential. `status` reads each alias from the Telegram port on demand and
never reads content. Nothing is assigned after `register` returns: `status` takes the agents from
`call.unguardedAgents()`.

## Build

`npm run bundle` runs `scripts/build.mjs`, which bundles `src/index.ts` into `dist/index.js` with esbuild. `@opencode/*`
stays external, because OpenCode provides it; the contract modules are bundled, so an install needs no build.

`dist/` is committed, because a tag must install with no build. npm prepares a git dependency that declares a `build`,
`prepare`, `prepack`, `preinstall`, `install` or `postinstall` script by running `npm install` inside the repository, and
OpenCode's bundled npm fails at that with `git dep preparation failed`. The plugin declares none of those scripts and
ships the bundle. CI runs `npm run bundle && git diff --exit-code dist/`, so the committed file is exactly what the
sources produce; never edit it by hand.
