# Installation

Telegram is an OpenCode plugin with no runtime dependency: the committed `dist/index.js` carries the contract and the
bundled client library packages, so an install builds nothing and needs no package from npm.

## Install

This plugin installs from its own release tag:

```sh
opencode plugin add github:we-the-rebel-alliance/telegram-plugin#v0.0.2
```

The plugin accepts OpenCode `>=2.5.1 <2.7.0` and was tested on `2.5.1`. Another release is refused with `HOST_UNTESTED`
and the tested range in its next step; `allowUntestedHost: true` starts it anyway, and is a last resort.

## From a checkout

To work on the plugin, or to run it before its first tag, clone it, install the development tools and run the gate:

```sh
git clone https://github.com/we-the-rebel-alliance/telegram-plugin
cd telegram-plugin
npm ci --ignore-scripts
npm run check
```

Then add the checkout's commit as a plugin:

```sh
opencode plugin add "github:we-the-rebel-alliance/telegram-plugin#<commit>"
```

## What the install carries

`npm pack` ships `package.json`, `dist/index.js`, the two skills `telegram` (the main skill) and `telegram-search` (the
find and read workflow), the icons, `README.md`, `LICENSE` and `NOTICE`.
`NOTICE` carries the licence of every package inlined into the bundle.
