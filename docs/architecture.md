# Architecture

## Layers

| Layer | Files | Does |
|---|---|---|
| Entry | `src/index.ts` | `Plugin.define({ id, setup })`, `assertHost`, the skills, the account wiring and one `register` call |
| Accounts | `src/accounts.ts` | one OpenCode integration per alias, through the contract's `accounts` module |
| Manifest | `src/manifest.ts` | reads `package.json` `capabilities` and checks it with the contract's validator |
| Skills | `src/skills.ts` | reads every `skills/<name>/SKILL.md`, parses its YAML frontmatter (including `>` and `|` block scalars), checks it and registers it with `ctx.skill.transform` |
| Handlers | `src/handlers/` | one handler per method: the input, the answer schema, the description and the work; `chats.ts` holds the documented matching rules, `messages.ts` builds the shared message shape and thread keys, `events.ts` builds feed events and page cursors, and `inputs.ts` holds input and cursor checks |
| Provider | `src/provider/port.ts`, `src/provider/telegram.ts`, `src/provider/guard.ts` | the plain-data Telegram port; `createTelegram`, which refuses every alias with `NEEDS_SIGN_IN` until sign-in arrives; and `withLoginCodeGuard`, which drops the login-code service chat from every answer with no option to turn it off |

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

`src/provider/port.ts` is the one interface the handlers know. It answers plain data with no phone number: the signed-in
user, chats by recency, one chat, a chat's history and newer messages, one message, search, a thread, mentions and
folders. It has no method that marks anything read and no method that fetches a file's bytes. `src/provider/telegram.ts`
exports `createTelegram`, the port the plugin runs with, `noChat` for a chat id the account cannot see, and
`badOffset` for a page offset the port did not issue. It has no sign-in yet, so every method refuses every alias with
`NEEDS_SIGN_IN` and a next step that names the alias's integration. The sign-in change adds the real adapter and the one
Telegram client library at this boundary.

`src/provider/guard.ts` exports `withLoginCodeGuard`, which wraps any port and drops Telegram's service chat from every
list, read, search, mention and plan path, with no option to turn it off. It is idempotent. `handlersFor` wraps
`runtime.provider` before building any handler, so no handler holds an unguarded port. The guard rejects the service
chat id like an unknown chat and drops any message whose chat or sender is the service chat.

The tests and the conformance fixture answer the same port with `test/support/fake.ts`: two synthetic accounts,
`personal` and `work`, with fixed users, invented chats, messages, files and folders, and no phone number. A test can
give an alias no session or make it fail with another error, and the fake records every call it received. The fake
itself does not hide the service chat; the guard does. Reads never change its data, so unread counts stay true.

## Reads

`chats_list` and `folders_list` read options only. `chats_list` reads on across an empty guarded page while the port
gives a `next`, up to five calls. `chat_read` matches a chat by id, `@username`, `me` or title under the documented
matching rules, then asks for `limit + 1` messages to learn whether an older page exists. A sender filter takes `me`, a
positive numeric user id passed to the port unchanged, or an `@username` resolved with `port.chat`. `search` searches
one chat or all chats. Every content read shapes messages with `messageOf` in `src/handlers/messages.ts`, marks the
answer `trust: "untrusted"`, and reports files as metadata only. Paged reads bind their cursors to the plugin, method,
account and a digest of the other inputs. No read marks a chat read.

The four feed reads answer contract pages with `messageEvent` and `eventsListResult` from the contract's events module.
Every page names the plugin, the account, the owner, `asOf` from the clock and the scope when the call named one. A
message holding a secret is screened out into `refused` and the cursor moves past it. `events_list` reads the chats in
`scope.chats`, asking each chat for `limit + 1` messages after its own bound, and orders same-second messages by date,
scope order and message id. `direct_list` finds the private chats of kind `user` and `bot` whose newest message is in
the window, reads each one both ways, marks own messages with `self: true`, orders messages by the shared private
message id and holds back messages above the lowest last fetched id of any chat that answered `limit + 1` messages.
`mentions_list` reads up to five mention pages, drops own messages and those at or after the current second, and orders
by date, numeric chat id and message id; its cursor is a position in that order. `thread_read` reads the top message, up
to five reply pages, or a reply chain of at most 20 steps in a private chat. It refuses a thread whole when it is over
65,536 bytes or over 500 replies, whichever comes first, and a scope must hold every chat of the messages the page
would answer. Feed cursors are bound to the plugin, source, account and scope; the thread cursor is bound to
`chats.thread` and the scope the call gave, or the thread's chat when it gave none. The plugin declares no source,
action or bus event yet; the three sources stay for a later change.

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

The plugin keeps no content cache and no credential. Every read asks the port at the call, and every cursor belongs to
the caller. `status` reads each alias from the Telegram port on demand and never reads content. Reads never mark
anything read, and no answer carries file bytes. Nothing is assigned after `register` returns: `status` takes the
agents from `call.unguardedAgents()`.

## Build

`npm run bundle` runs `scripts/build.mjs`, which bundles `src/index.ts` into `dist/index.js` with esbuild. `@opencode/*`
stays external, because OpenCode provides it; the contract modules are bundled, so an install needs no build.

`dist/` is committed, because a tag must install with no build. npm prepares a git dependency that declares a `build`,
`prepare`, `prepack`, `preinstall`, `install` or `postinstall` script by running `npm install` inside the repository, and
OpenCode's bundled npm fails at that with `git dep preparation failed`. The plugin declares none of those scripts and
ships the bundle. CI runs `npm run bundle && git diff --exit-code dist/`, so the committed file is exactly what the
sources produce; never edit it by hand.
