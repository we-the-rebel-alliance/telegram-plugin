# Contract

What this repository is for, what it is not for, what it publishes, what it consumes and who runs it. The
[repository style](https://github.com/we-the-rebel-alliance/principles/blob/master/how-we-work/repository-style.md#the-contract)
asks every repository to state the same five lines; this page is the full version.

- **For:** a conforming OpenCode plugin on plugin-contract v0, whose vendor holds the credentials in an MCP server.
  It gives a new plugin the accounts mechanism, one events source, one declared action with its preview and commit, a
  fake provider, the host gate and the skills, so it begins from a working gate rather than an empty directory. Every
  answer is deterministic and the tests run with no network and no sign-in.

- **Not for:** a real vendor integration as shipped: the provider is fake and every owner, channel and message is
  invented. A plugin for a real service is its own `<name>-plugin` repository, copied from this one, with the vendor's
  client in `src/provider/`. A plugin of another kind, or the contract between a plugin and its host, belongs to
  [`plugin-contract`](https://github.com/we-the-rebel-alliance/plugin-contract).

- **Publishes:** a GitHub Release for each `v<version>` tag, holding:

  - the packed plugin tarball, whose manifest `capabilities.version` is 1 and which is built on plugin-contract v0;
  - `conformance.json`, the conformance report for a copy renamed by `scripts/new-plugin.sh`;
  - `SHA256SUMS`, the SHA-256 digest of each file, each named by its bare file name.

  Nothing is published to npm; a consumer installs the tarball or pins the tag, as
  `github:we-the-rebel-alliance/plugin-template#v<version>` does. The docs site is published separately to GitHub Pages
  from `master`, not as a release artefact.

  `release.yml` makes the Release itself, because `plugin-kit check` over this tree reports `names.package` until the
  contract's name rule admits this repository. A copy renamed by `scripts/new-plugin.sh` passes, so the report it
  publishes is the copy's, and `npm run check` proves it with `node scripts/check-copy.mjs`.

- **Consumes:** from other repositories:

  - `@we-the-rebel-alliance/plugin-contract` v0.6.0, pinned in `package-lock.json` to commit
    `b3af392c48abf670a85706b13230af0db119d63e`. It is a development dependency; the modules the plugin uses are
    bundled into `dist/index.js`, so an install needs no package from npm.
  - OpenCode's `@opencode/plugin` 2.5.1 host API and `@opencode/sdk` 2.5.1 for the host tests, pinned exactly in
    `devDependencies`; the plugin accepts hosts in `>=2.4.5 <2.6.0` and is tested on 2.5.1.
  - the rest of the build and test toolchain, pinned in `package-lock.json`.

- **Run by:** the plugin repositories that start from it; `deploy` does not run it.
