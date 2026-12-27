# Contract

What this repository is for, what it is not for, what it publishes, what it consumes and who runs it. The
[repository style](https://github.com/we-the-rebel-alliance/principles/blob/master/how-we-work/repository-style.md#the-contract)
asks every repository to state the same five lines; this page is the full version.

- **For:** a person who wants OpenCode to work with their own Telegram account. The plugin declares accounts through
  one OpenCode integration per alias with the `Phone number and login code` sign-in method, a plain-data Telegram port
  with the real adapter behind it, thirty-eight methods: fourteen reads (`status`, `accounts_list`, `probe` and the
  eleven content reads `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`, `direct_list`,
  `mentions_list`, `scheduled_list`, `poll_read` and `file_read`, with `file_read` class `export` and `effect: "ask"`)
  and the twelve action pairs (`plan_send`, `commit_send`, `plan_reply`, `commit_reply`, `plan_edit`, `commit_edit`,
  `plan_delete`, `commit_delete`, `plan_mark_read`, `commit_mark_read`, `plan_draft`, `commit_draft`, `plan_note`,
  `commit_note`, `plan_react`, `commit_react`, `plan_schedule`, `commit_schedule`, `plan_schedule_cancel`,
  `commit_schedule_cancel`, `plan_poll`, `commit_poll`, `plan_invite` and `commit_invite`), twelve actions, send,
  reply, edit, delete, mark read, draft, note, react, schedule, cancel a scheduled message, create a poll and invite a
  person to a group, and three private events sources, `telegram.chats`, `telegram.direct` and `telegram.mentions`, read
  by `events_list`, `direct_list` and `mentions_list`. The plugin never votes in a poll and never creates, joins or
  leaves a group.
  The plugin declares the `changed` bus event and the three sources are bound to their methods. The real adapter is
  built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one run by a person,
  on 16 December 2026, with one personal account, its own Telegram registration and one private supergroup; the rest is
  unproven. Every test uses fakes and stub clients and no test opens a connection;
  see [The first real run](../development/testing.md#the-first-real-run). Every answer is deterministic in the tests
  and the tests make no network call.

- **Not for:** bot accounts, or for talking to an agent from Telegram. A bot belongs to the product that owns chat
  channels; the [decision record](../decisions/0001-personal-accounts-only.md) records that rule. A plugin of another
  kind, or the contract between a plugin and its host, belongs to
  [`plugin-contract`](https://github.com/we-the-rebel-alliance/plugin-contract).

- **Publishes:** a GitHub Release for each `v<version>` tag, holding:

  - the packed plugin tarball, whose manifest `capabilities.version` is 2 and which is built on plugin-contract v0.0.0-beta.1;
  - `conformance.json`, the conformance report for the tagged tree;
  - `SHA256SUMS`, the SHA-256 digest of each file, each named by its bare file name.

  Nothing is published to npm; a consumer installs the tarball or pins the tag, as
  `github:we-the-rebel-alliance/telegram-plugin#v<version>` does. The docs site is published separately to GitHub Pages
  from `master`, not as a release artefact.

- **Consumes:** from other repositories:

  - `@we-the-rebel-alliance/plugin-contract` v0.0.0-beta.1, pinned in `package-lock.json` to commit
    `db6f0b6c3d407022e0ec8527df9063589a33fc10`. It is a development dependency; the modules the plugin uses are
    bundled into `dist/index.js`, so an install needs no package from npm.
  - OpenCode's `@opencode/plugin` 2.6.7 host API and `@opencode/sdk` 2.6.7 for the host tests, pinned exactly in
    `devDependencies`; the plugin is made for OpenCode 2.6.7 and reports another version as untested, and `tested` stays empty until stock binary evidence is recorded.
  - the bundled client library packages, pinned in `package-lock.json` and inlined into `dist/index.js`; there are no
    runtime dependencies, and `NOTICE` carries each bundled package's licence text.
  - the rest of the build and test toolchain, pinned in `package-lock.json`.

- **Run by:** the OpenCode hosts that install it; `deploy` does not run it.

## Plugin artwork

The overlapping chat bubbles in `assets/icon.svg` identify the Telegram plugin.
The original artwork and its 128 and 256 pixel PNGs ship under the repository's MIT licence.
Hosts can resolve these files through `presentation.v1.json` as plugin artwork.
