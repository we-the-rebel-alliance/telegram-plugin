import assert from "node:assert/strict"
import { readFileSync, readdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const read = (path: string): string => readFileSync(join(root, path), "utf8")

/** Every file under one directory with one of the given extensions, relative to the repository root. */
function filesUnder(directory: string, extensions: readonly string[]): string[] {
  return readdirSync(join(root, directory), { recursive: true, encoding: "utf8" })
    .filter((path) => extensions.some((extension) => path.endsWith(extension)))
    .map((path) => `${directory}/${path.replaceAll("\\", "/")}`)
}

/** The tracked text files the names scan reads. */
function scannedFiles(): string[] {
  return [
    "README.md",
    "AGENTS.md",
    "package.json",
    ...filesUnder("docs", [".md"]),
    ...filesUnder("skills", [".md"]),
    ...filesUnder("src", [".ts", ".js"]),
    ...filesUnder("test", [".ts"]),
  ].sort()
}

test("AGENTS.md has the Names table after What this plugin is, with the three fixed terms", () => {
  const text = read("AGENTS.md")
  const what = text.indexOf("## What this plugin is")
  const names = text.indexOf("## Names")
  const commands = text.indexOf("## Commands")
  assert.ok(what >= 0, "AGENTS.md has no What this plugin is section")
  assert.ok(names > what, "AGENTS.md has no Names section after What this plugin is")
  assert.ok(commands > names, "AGENTS.md has no Commands section after Names")
  const section = text.slice(names, commands).toLowerCase()
  for (const required of [
    "plugin id, tool namespace, rpc id",
    "`telegram`",
    "integration",
    "`telegram` for `default`",
    "`telegram-<alias>` for others",
    "permission actions",
    "`telegram.<method>`",
    "`<alias>:<operation>`",
    "personal account",
    "by phone number",
    "telegram registration",
    "my.telegram.org",
    "shared",
    "own",
    "account",
  ]) {
    assert.ok(section.includes(required), `AGENTS.md Names lacks ${required}`)
  }
})

test("no tracked text file calls Telegram the forbidden product word", () => {
  const TELEGRAM = "Tele" + "gram"
  const WORD = "a" + "pp"
  const forbidden = [
    new RegExp(`\\b${TELEGRAM}\\s+${WORD}\\b`, "i"),
    new RegExp(`\\b${TELEGRAM}'s\\s+${WORD}\\b`, "i"),
    new RegExp(`\\bthe\\s+${WORD}\\b`, "i"),
    new RegExp(`\\bregistration\\s+${WORD}\\b`, "i"),
  ]
  for (const file of scannedFiles()) {
    const text = read(file)
    for (const pattern of forbidden) {
      assert.equal(pattern.test(text), false, `${file} matches ${pattern.source}`)
    }
  }
})
