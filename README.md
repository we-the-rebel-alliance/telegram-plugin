# plugin-template

<!-- header:start -->
<!-- header:meta {"title":"Plugin Template","tagline_1":"Start every plugin compliant.","tagline_2":"One contract, five doors, zero boilerplate.","strip":"plugin-contract \u00b7 plugin-kit T0/T1 \u00b7 reusable CI \u00b7 OpenMono docs","licence":"MIT","lang":"TypeScript","has_release":true} -->

<div align="center">

[![ci](https://github.com/we-the-rebel-alliance/plugin-template/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/we-the-rebel-alliance/plugin-template/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-mkdocs%20material-blue.svg)](https://we-the-rebel-alliance.github.io/plugin-template/)
[![release](https://img.shields.io/github/v/release/we-the-rebel-alliance/plugin-template?include_prereleases&label=release&logo=github)](https://github.com/we-the-rebel-alliance/plugin-template/releases)
[![licence](https://img.shields.io/badge/licence-MIT-yellow.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-TypeScript-orange.svg)](#development)

</div>

```text
 ____  _             _         _____                    _       _
|  _ \| |_   _  __ _(_)_ __   |_   _|__ _ __ ___  _ __ | | __ _| |_ ___
| |_) | | | | |/ _` | | '_ \    | |/ _ \ '_ ` _ \| '_ \| |/ _` | __/ _ \
|  __/| | |_| | (_| | | | | |   | |  __/ | | | | | |_) | | (_| | ||  __/
|_|   |_|\__,_|\__, |_|_| |_|   |_|\___|_| |_| |_| .__/|_|\__,_|\__\___|
               |___/                             |_|

   Start every plugin compliant.
   One contract, five doors, zero boilerplate.
```

<div align="center">

**Start every plugin compliant. One contract, five doors, zero boilerplate.**
plugin-contract · plugin-kit T0/T1 · reusable CI · OpenMono docs

[Docs](https://we-the-rebel-alliance.github.io/plugin-template/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/plugin-template/security/policy)

</div>

<!-- header:end -->

Example is a conforming OpenCode plugin on [plugin-contract](https://github.com/we-the-rebel-alliance/plugin-contract)
v0: it reads one account's messages through an MCP server that holds the credentials, reports status and probe answers,
and sends one message after a preview a person confirms. Every answer comes from a deterministic fake provider, so its
tests and its conformance fixture run with no network and no sign-in.

This repository is a template. Copy it, run `npm ci`, then `scripts/new-plugin.sh <name>`, which renames every
placeholder. The conformance gate runs on that copy, because the template's own package is named for its repository,
not for the example plugin. [Replace the fake provider](docs/guides/replace-the-provider.md) then lists the pages to
rewrite for the vendor.

## What it does

- **Reads one account's messages.** `events_list` pages the `messages` source oldest first, within the channels the
  person confirmed, and answers a cursor for what follows.
- **Lists the channels a person can confirm.** `list_channels` names them for the source's scope, so a person grants
  one channel and not another.
- **Identifies an account and its scopes.** `probe` answers one alias's owner and the scopes its sign-in holds, and
  reads no messages.
- **Says what is running.** `status` reports the plugin's version, the OpenCode host, every alias and the one next step.
- **Serves several aliases at once.** One MCP server per alias, each signed in separately: `example`,
  `example-work` and `example-personal`.
- **Sends one message, previewed first.** `plan_send` previews the exact words, the channel they reach and the cost, and
  `send_message` commits only the plan a person confirmed, then emits `changed` so every app re-reads the feed.
- **Gives the agent one skill.** The `example` skill says when to read, which account to pass, when to preview a send
  and what each error means.

## Contract

- **For:** a conforming OpenCode plugin on plugin-contract v0, whose vendor holds the credentials in an MCP server:
  one account per alias, one events source and one write.
- **Not for:** a real vendor integration as shipped: the provider is fake and every answer is invented. A plugin for a
  real service replaces `src/provider/` and lives in its own `<name>-plugin` repository.
- **Publishes:** a GitHub Release for each `v<version>` tag with the packed plugin tarball (manifest capabilities
  version 1, on plugin-contract v0), its `conformance.json` and `SHA256SUMS`; nothing to npm.
- **Consumes:** `@we-the-rebel-alliance/plugin-contract` v0.6.0, pinned in `package-lock.json` at commit
  `b3af392c48abf670a85706b13230af0db119d63e`; OpenCode's `@opencode/plugin` and `@opencode/sdk` 2.5.1, pinned exactly
  in `devDependencies`. It has no runtime dependency: the contract modules are bundled into `dist/index.js`.
- **Run by:** the plugin repositories that start from it; `deploy` does not run it.

## Highlights

- **No runtime dependency.** The contract is bundled into the committed `dist/index.js`, so an install builds nothing.
- **No credential in the plugin.** The vendor's MCP server holds it, and OpenCode keys OAuth per server.
- **Three access levels.** `all`, `ask-changes` and `read-only`, wired through the contract. The one write declares
  `effect: "ask"`, so a person confirms it under `all` and under `ask-changes`; `read-only` refuses it.
- **Untrusted by default.** Every answer is `trust: "untrusted"`, and the provider screens secrets and instruction-shaped
  text before it delivers an event.
- **A tested host range.** `>=2.4.5 <2.6.0`, tested on 2.5.1 and checked before anything registers, with
  `HOST_UNTESTED` outside it.
- **Generated docs.** The capability and error tables in this README come from `package.json` `capabilities`.
- **One recorded fixture.** The conformance answers replay through the handlers, so an answer cannot drift.

## 30-second start

```sh
opencode plugin add github:we-the-rebel-alliance/plugin-template
opencode
```

On first use, ask the agent for the plugin's `status`: it names the version, the OpenCode host, the `default` alias and
the one next step. The
[quick start](https://we-the-rebel-alliance.github.io/plugin-template/getting-started/quick-start/) adds an alias, reads
the first page and previews a message.

## Documentation

- **Getting started:** [installation](https://we-the-rebel-alliance.github.io/plugin-template/getting-started/installation/)
  and [quick start](https://we-the-rebel-alliance.github.io/plugin-template/getting-started/quick-start/).
- **Guides:** [read messages](https://we-the-rebel-alliance.github.io/plugin-template/guides/read-messages/),
  [send a message](https://we-the-rebel-alliance.github.io/plugin-template/guides/send-a-message/) and
  [replace the fake provider](https://we-the-rebel-alliance.github.io/plugin-template/guides/replace-the-provider/).
- **Reference:** [contract](https://we-the-rebel-alliance.github.io/plugin-template/reference/contract/),
  [capabilities](https://we-the-rebel-alliance.github.io/plugin-template/capabilities/),
  [configuration](https://we-the-rebel-alliance.github.io/plugin-template/configuration/),
  [accounts](https://we-the-rebel-alliance.github.io/plugin-template/accounts/),
  [automations](https://we-the-rebel-alliance.github.io/plugin-template/automations/),
  [access](https://we-the-rebel-alliance.github.io/plugin-template/reference/access/),
  [errors](https://we-the-rebel-alliance.github.io/plugin-template/reference/errors/) and
  [security](https://we-the-rebel-alliance.github.io/plugin-template/security/).
- **Development:** [architecture](https://we-the-rebel-alliance.github.io/plugin-template/architecture/),
  [testing](https://we-the-rebel-alliance.github.io/plugin-template/development/testing/),
  [CI](https://we-the-rebel-alliance.github.io/plugin-template/development/ci/) and
  [release](https://we-the-rebel-alliance.github.io/plugin-template/development/release/).

## Capabilities

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | none |
| `probe` | read | optional | `example.users.get` |
| `events_list` | read | optional | `example.messages.list`, `example.users.get` |
| `list_channels` | read | optional | `example.channels.list` |
| `plan_send` | read | optional | `example.messages.send`, `example.channels.list` |
| `send_message` | send | optional | `example.messages.send` |

### Sources

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|
| `example.messages` | events | `message` | `events_list` | free |

### Actions

| Action | Effect | Preview | Commit |
|---|---|---|---|
| `example.messages.send` | notify | `plan_send` | `send_message` |

### Bus events

`rpc.example.changed`
<!-- /generated:capabilities -->

## Errors

<!-- generated:errors -->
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
<!-- /generated:errors -->

## Development

Node 24 builds the plugin. `dist/index.js` is committed, because a tag installs with no build, so run `npm run bundle`
after a source change and commit it with the change.

```sh
npm ci --ignore-scripts
npm run check
npm run test
```

`npm run check` is the gate CI runs: lint, typecheck, the bundle diff, the tests, the pack check, `plugin-kit docs --check`
and the renamed copy's conformance check. `npm run test` runs the tests alone.

Build the documentation site the way CI does:

```sh
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

`package.json` pins the contract to
`git+https://github.com/we-the-rebel-alliance/plugin-contract.git#v0.6.0`: move the pin to the contract's next release
tag, and never follow a branch. [CONTRIBUTING.md](CONTRIBUTING.md) has the layout, the conventions and the pull request
rules, and [AGENTS.md](AGENTS.md) is the working guide.

## Release

A release is a tag. The version and the `CHANGELOG.md` section are prepared in a
`chore(release): prepare vX.Y.Z` pull request. The lead runs `npx plugin-kit release <version>` on a `master` commit that
CI passed, which runs the checks and cuts the tag locally, and the owner pushes the tag. `release.yml` then checks the
tag against `package.json`, packs the package, writes the renamed copy's `conformance.json` and bare-filename
`SHA256SUMS`, checks the files against them, and attaches all three to the
[GitHub Release](https://github.com/we-the-rebel-alliance/plugin-template/releases). Releases are not published to npm; a
consumer pins `github:<owner>/plugin-template#v<version>`. The steps are in
[release](https://we-the-rebel-alliance.github.io/plugin-template/development/release/).

## Licence

MIT. See [LICENSE](LICENSE).
