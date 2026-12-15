// Checks that a plugin made from the template passes the conformance gate.
//
//   node scripts/check-copy.mjs [--json <path>]
//
// The template's own package is named for its repository, `@we-the-rebel-alliance/plugin-template`, while the plugin
// it demonstrates is `example`. plugin-contract derives a plugin package from the plugin id, so the template cannot
// pass that rule as itself; a copy, renamed by `scripts/new-plugin.sh`, is an `<name>-plugin` and must pass it.
//
// With `--json <path>`, the copy's `plugin-kit check --json` report is written to <path>. The release workflow passes
// an absolute path: the copy lives in a temporary directory, so a relative one would point inside it.
import { spawnSync } from "node:child_process"
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const skip = new Set(["node_modules", ".git", "site", ".venv", "release"])

function usage(message) {
  console.error(`check-copy: ${message}`)
  console.error("usage: node scripts/check-copy.mjs [--json <path>]")
  process.exit(2)
}

let report
const args = process.argv.slice(2)
if (args.length !== 0) {
  if (args[0] !== "--json" || args.length !== 2) usage(`unexpected arguments: ${args.join(" ")}`)
  report = resolve(args[1])
}

const directory = mkdtempSync(join(tmpdir(), "plugin-copy-"))
try {
  cpSync(root, directory, {
    recursive: true,
    filter: (source) => !relative(root, source).split(/[/\\]/).some((part) => skip.has(part)),
  })
  // The copy has no install of its own: the template's dependencies are the same, and `new-plugin.sh` rebuilds the
  // fixture and the bundle with them.
  symlinkSync(join(root, "node_modules"), join(directory, "node_modules"), "dir")
  const rename = spawnSync("bash", ["scripts/new-plugin.sh", "acme"], { cwd: directory, stdio: "inherit" })
  if (rename.status !== 0) throw new Error(`new-plugin.sh exited ${rename.status}`)

  if (report === undefined) {
    const check = spawnSync("npx", ["plugin-kit", "check"], { cwd: directory, stdio: "inherit" })
    if (check.status !== 0) throw new Error(`plugin-kit check exited ${check.status}`)
  } else {
    const check = spawnSync("npx", ["plugin-kit", "check", "--json"], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    })
    if (check.stdout !== null) writeFileSync(report, check.stdout)
    if (check.status !== 0) throw new Error(`plugin-kit check exited ${check.status}`)
    console.log(`check-copy: wrote the copy's conformance report to ${report}`)
  }
  console.log("check-copy: @we-the-rebel-alliance/acme-plugin passes plugin-kit check")
} finally {
  rmSync(directory, { recursive: true, force: true })
}
