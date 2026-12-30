# Contract

What this repository is for, what it is not for, what it publishes, what it consumes and who runs it. The
[repository style](https://github.com/we-the-rebel-alliance/principles/blob/master/how-we-work/repository-style.md#the-contract)
asks every repository to state the same five lines; this page is the full version.

- **For:** a person who wants OpenCode to work with their own Telegram account. The plugin declares accounts through
  one OpenCode integration per alias with the `Phone number and login code` sign-in method, a plain-data Telegram port
  with the real adapter behind it, fifty-five methods: eighteen reads (`status`, `accounts_list`, `probe`, and the
  fifteen other content reads `chats_list`, `folders_list`, `chat_read`, `search`, `thread_read`, `events_list`,
  `direct_list`, `mentions_list`, `saved_list`, `chats_snapshot`, `inbox_snapshot`, `folders_snapshot`,
  `scheduled_snapshot`, `scheduled_list` and `poll_read`), `file_read` in class `export`, and the eighteen action pairs
  (`plan_send`, `commit_send`, `plan_reply`, `commit_reply`, `plan_edit`, `commit_edit`, `plan_delete`, `commit_delete`,
  `plan_mark_read`, `commit_mark_read`, `plan_draft`, `commit_draft`, `plan_note`, `commit_note`, `plan_react`,
  `commit_react`, `plan_schedule`, `commit_schedule`, `plan_schedule_cancel`, `commit_schedule_cancel`, `plan_poll`,
  `commit_poll`, `plan_invite`, `commit_invite`, `plan_forward`, `commit_forward`, `plan_pin`, `commit_pin`,
  `plan_unpin`, `commit_unpin`, `plan_archive`, `commit_archive`, `plan_poll_close`, `commit_poll_close`,
  `plan_file_export` and `commit_file_export`). It declares eighteen actions, send, reply, edit, delete, mark read,
  draft, note, react, schedule, cancel a scheduled message, create a poll, invite a person to a group, forward a
  message, pin a message, unpin a message, archive or unarchive a chat, close a poll and export a file attachment, and
  eight private sources: four events sources (`telegram.chats`, `telegram.direct`, `telegram.mentions` and
  `telegram.saved`) read by `events_list`, `direct_list`, `mentions_list` and `saved_list`, and four snapshot sources
  (`telegram.chats.list`, `telegram.inbox`, `telegram.folders` and `telegram.scheduled`) read by `chats_snapshot`,
  `inbox_snapshot`, `folders_snapshot` and `scheduled_snapshot`. The plugin never votes in a poll and never creates,
  joins or leaves a group.
  The plugin declares the `changed` bus event and all eight sources are bound to their methods. The real adapter is
  built on one bundled client library, kept inside `src/provider/`. It has talked to Telegram in one run by a person,
  on 16 December 2026, with one personal account, its own Telegram registration and one private supergroup; the rest is
  unproven. Every test uses fakes and stub clients and no test opens a connection;
  see [The first real run](../development/testing.md#the-first-real-run). Every answer is deterministic in the tests
  and the tests make no network call. Under plugin-contract v0.8.3, `options.access` defaults to `all`: non-denied
  methods are allowed by default, `ask-changes` prompts before mutating methods such as commits and `file_read`,
  `read-only` refuses them, and explicit user OpenCode `ask` or `deny` rules always apply.

- **Not for:** bot accounts, or for talking to an agent from Telegram. A bot belongs to the product that owns chat
  channels; the [decision record](../decisions/0001-personal-accounts-only.md) records that rule. A plugin of another
  kind, or the contract between a plugin and its host, belongs to
  [`plugin-contract`](https://github.com/we-the-rebel-alliance/plugin-contract).

- **Publishes:** a GitHub Release for each `v<version>` tag, holding:

  - the packed plugin tarball, whose manifest `capabilities.version` is 2 and which is built on plugin-contract v0.8.3;
  - `conformance.json`, the conformance report for the tagged tree;
  - `SHA256SUMS`, the SHA-256 digest of each file, each named by its bare file name.

  Nothing is published to npm; a consumer installs the tarball or pins the tag, as
  `github:we-the-rebel-alliance/telegram-plugin#v<version>` does. The docs site is published separately to GitHub Pages
  from `master`, not as a release artefact.

- **Consumes:** from other repositories:

  - `@we-the-rebel-alliance/plugin-contract` v0.8.3, pinned in `package-lock.json` to commit
    `cccf84a31421717b335bde9f7d06bf86e5a863ec`. It is a development dependency; the modules the plugin uses are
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
