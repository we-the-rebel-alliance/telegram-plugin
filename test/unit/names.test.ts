import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const read = (path: string): string => readFileSync(join(root, path), "utf8")

/** The forbidden product word and the provider name, assembled from fragments so this file carries neither whole. */
const TELE = "Tele" + "gram"
const PRODUCT_WORD = "a" + "pp"
const WORD_PATTERN = new RegExp(`\\b${PRODUCT_WORD}(?:s|lication|lications)?\\b`, "i")
const REGISTRATION_LINE = new RegExp(`my\\.${TELE.toLowerCase()}\\.org|\\bregistration\\b`, "i")

/** Every place one text uses the forbidden product word for Tele. */
export function namesFindings(text: string): string[] {
  const findings: string[] = []
  const name = TELE.toLowerCase()
  const words = text.match(/[A-Za-z0-9]+(?:'[A-Za-z]+)?/g) ?? []
  for (let index = 0; index < words.length; index += 1) {
    const token = (words[index] ?? "").toLowerCase()
    if (token !== name && token !== `${name}'s`) continue
    for (let offset = 1; offset <= 3 && index + offset < words.length; offset += 1) {
      if (WORD_PATTERN.test(words[index + offset] ?? "")) {
        findings.push(`the forbidden product word follows ${TELE}: ${words.slice(index, index + offset + 1).join(" ")}`)
        break
      }
    }
  }
  for (const line of text.split(/\r?\n/)) {
    if (!REGISTRATION_LINE.test(line)) continue
    if (WORD_PATTERN.test(line)) findings.push(`the forbidden product word is on a registration line: ${line.trim()}`)
  }
  return findings
}

/** Every tracked text file: generated output, the lockfile, binary assets and fonts are left out. */
function trackedTextFiles(): string[] {
  return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "")
    .filter((path) => !path.startsWith("dist/"))
    .filter((path) => path !== "package-lock.json")
    .filter((path) => !path.startsWith("docs/fonts/"))
    .filter((path) => !/\.(?:png|jpe?g|gif|ico|webp|woff2?|pdf|zip|gz|tgz)$/i.test(path))
}

/** The Names table rows of AGENTS.md, keyed by the trimmed first cell. */
function namesRows(): Map<string, string> {
  const text = read("AGENTS.md")
  const what = text.indexOf("## What this plugin is")
  const names = text.indexOf("## Names")
  const commands = text.indexOf("## Commands")
  assert.ok(what >= 0, "AGENTS.md has no What this plugin is section")
  assert.ok(names > what, "AGENTS.md has no Names section after What this plugin is")
  assert.ok(commands > names, "AGENTS.md has no Commands section after Names")
  const rows = new Map<string, string>()
  for (const line of text.slice(names, commands).split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim())
    const first = cells[0] ?? ""
    if (first === "Thing" || /^-+$/.test(first)) continue
    rows.set(first, cells[1] ?? "")
  }
  return rows
}

test("AGENTS.md has the Names table after What this plugin is, with the three exact terms", () => {
  const rows = namesRows()
  const registration = `${TELE} registration`
  for (const term of ["Personal account", registration, "Account"]) {
    assert.ok(rows.has(term), `AGENTS.md Names has no ${term} row`)
  }
  const registrationValue = rows.get(registration) ?? ""
  assert.match(registrationValue, /\bshared\b/i)
  assert.match(registrationValue, /\bown\b/i)
  assert.match(rows.get("Plugin id, tool namespace, RPC id") ?? "", /`telegram`/)
  assert.match(rows.get("Accounts") ?? "", /integration/i)
  assert.match(rows.get("Accounts") ?? "", /`telegram` for `default`/)
  assert.match(rows.get("Accounts") ?? "", /`telegram-<alias>` for others/)
  assert.match(rows.get("Permission actions") ?? "", /`telegram\.<method>`/)
  assert.match(rows.get("Permission actions") ?? "", /`<alias>:<operation>`/)
})

test("no tracked text file calls Telegram the forbidden product word", () => {
  for (const file of trackedTextFiles()) {
    const text = read(file)
    if (text.includes("\u0000")) continue
    const findings = namesFindings(text)
    assert.deepEqual(findings, [], `${file}: ${findings.join("; ")}`)
  }
})

test("the forbidden word scan reports each planted phrase", () => {
  const t = TELE
  const w = PRODUCT_WORD
  const planted = [
    `${t} ${w}s`,
    `the ${t} mobile ${w}`,
    `${t} desktop ${w}lication`,
    `register an ${w} at my.${t.toLowerCase()}.org`,
    `${t}'s ${w}`,
    `${w} for the registration`,
  ]
  for (const line of planted) assert.ok(namesFindings(line).length > 0, line)
  assert.deepEqual(namesFindings(`${t} account`), [])
})
