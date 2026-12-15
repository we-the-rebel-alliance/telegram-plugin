import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
const read = (path: string): string => readFileSync(join(root, path), "utf8")

/** The forbidden product words and the provider name, assembled from fragments so this file carries none whole. */
const TELE = "Tele" + "gram"
const PRODUCT_WORD = "a" + "pp"
const WORD_PATTERN = new RegExp(`\\b${PRODUCT_WORD}(?:s|lication|lications)?\\b`, "i")
const NAMES_TELEGRAM = new RegExp(`\\b${TELE}(?:'s)?\\b|my\\.${TELE.toLowerCase()}\\.org`, "i")

export interface CodeScanStyles {
  readonly slash: boolean
  readonly hash: boolean
  readonly markup: boolean
}

const ALL_CODE_STYLES: CodeScanStyles = { slash: true, hash: true, markup: true }

/** Split prose into sentences at `.`, `!` or `?` followed by space or end. */
function splitSentences(text: string): string[] {
  const sentences: string[] = []
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char !== "." && char !== "!" && char !== "?") continue
    const next = text[index + 1]
    if (next === undefined || /\s/.test(next)) {
      const sentence = text.slice(start, index + 1).trim()
      if (sentence !== "") sentences.push(sentence)
      start = index + 1
    }
  }
  const tail = text.slice(start).trim()
  if (tail !== "") sentences.push(tail)
  return sentences
}

/**
 * Prose sentences: paragraph lines are joined, blank lines end paragraphs, and table cells and rows split them.
 * Each heading, list item and fenced code line is its own unit; indented continuation lines join their list item.
 */
function proseSentences(text: string): string[] {
  const sentences: string[] = []
  let paragraph: string[] = []
  let listItem: string[] = []
  let inFence = false
  const flush = (): void => {
    if (paragraph.length === 0) return
    sentences.push(...splitSentences(paragraph.join(" ")))
    paragraph = []
  }
  const flushItem = (): void => {
    if (listItem.length === 0) return
    sentences.push(...splitSentences(listItem.join(" ")))
    listItem = []
  }
  const addUnit = (line: string): void => {
    const trimmed = line.trim()
    if (trimmed !== "") sentences.push(...splitSentences(trimmed))
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      flush()
      flushItem()
      inFence = !inFence
      continue
    }
    if (inFence) {
      addUnit(line)
      continue
    }
    if (trimmed === "") {
      flush()
      flushItem()
      continue
    }
    const listMarker = /^(?:[-*+]|\d+\.)\s/.test(trimmed)
    if (trimmed.startsWith("#") || listMarker) {
      flush()
      flushItem()
      if (listMarker) listItem.push(trimmed)
      else addUnit(line)
      continue
    }
    if (listItem.length > 0 && /^[ \t]/.test(line)) {
      listItem.push(trimmed)
      continue
    }
    if (listItem.length > 0) flushItem()
    if (trimmed.startsWith("|")) {
      flush()
      for (const cell of line.split("|").slice(1, -1)) sentences.push(...splitSentences(cell.trim()))
      continue
    }
    paragraph.push(trimmed)
  }
  flush()
  flushItem()
  return sentences
}

/** The comments and string literals of a code file. */
function codeSegments(text: string, styles: CodeScanStyles): string[] {
  const segments: string[] = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '"' || char === "'" || char === "`") {
      const quote = char
      index += 1
      let value = ""
      while (index < text.length) {
        const inner = text[index]
        if (inner === "\\") {
          if (index + 1 < text.length) {
            value += text[index + 1]
            index += 2
          } else {
            index += 1
          }
          continue
        }
        if (quote === "`" && inner === "$" && text[index + 1] === "{") {
          let depth = 1
          index += 2
          while (index < text.length && depth > 0) {
            const nested = text[index]
            if (nested === "{") depth += 1
            else if (nested === "}") depth -= 1
            else if (nested === '"' || nested === "'" || nested === "`") {
              const nestedQuote = nested
              index += 1
              while (index < text.length) {
                if (text[index] === "\\") {
                  index += 2
                  continue
                }
                if (text[index] === nestedQuote) {
                  index += 1
                  break
                }
                index += 1
              }
              continue
            }
            index += 1
          }
          continue
        }
        if (inner === quote) {
          index += 1
          break
        }
        if (inner === "\n" && quote !== "`") break
        value += inner
        index += 1
      }
      segments.push(value)
      continue
    }
    if (styles.markup && text.startsWith("<!--", index)) {
      const end = text.indexOf("-->", index + 4)
      const stop = end === -1 ? text.length : end
      segments.push(text.slice(index + 4, stop))
      index = end === -1 ? text.length : end + 3
      continue
    }
    if (styles.slash && char === "/" && text[index + 1] === "/") {
      const end = text.indexOf("\n", index + 2)
      const stop = end === -1 ? text.length : end
      segments.push(text.slice(index + 2, stop))
      index = stop
      continue
    }
    if (styles.slash && char === "/" && text[index + 1] === "*") {
      const end = text.indexOf("*/", index + 2)
      const stop = end === -1 ? text.length : end
      segments.push(text.slice(index + 2, stop))
      index = end === -1 ? text.length : end + 2
      continue
    }
    if (styles.hash && char === "#") {
      const end = text.indexOf("\n", index + 1)
      const stop = end === -1 ? text.length : end
      segments.push(text.slice(index + 1, stop))
      index = stop
      continue
    }
    index += 1
  }
  return segments
}

/**
 * Every forbidden use in one text. Prose is refused when a sentence holds a forbidden word and also names the provider,
 * my.telegram.org or its registration. Code comments and string literals are refused when a forbidden word follows the
 * provider name or its possessive with at most two words between; identifiers and property names are never read.
 *
 * The limit of a scan: a sentence that speaks of the provider's software without naming it cannot be caught, and
 * review catches it.
 */
export function namesFindings(text: string, mode: "prose" | "code" = "prose", styles: CodeScanStyles = ALL_CODE_STYLES): string[] {
  const findings: string[] = []
  if (mode === "prose") {
    for (const sentence of proseSentences(text)) {
      if (WORD_PATTERN.test(sentence) && NAMES_TELEGRAM.test(sentence)) {
        findings.push(`a sentence names the provider and uses a forbidden word: ${sentence}`)
      }
    }
    return findings
  }
  const name = TELE.toLowerCase()
  for (const segment of codeSegments(text, styles)) {
    for (const clause of splitSentences(segment)) {
      const words = clause.match(/[A-Za-z0-9]+(?:'[A-Za-z]+)?/g) ?? []
      for (let index = 0; index < words.length; index += 1) {
        const token = (words[index] ?? "").toLowerCase()
        if (token !== name && token !== `${name}'s`) continue
        for (let offset = 1; offset <= 3 && index + offset < words.length; offset += 1) {
          if (WORD_PATTERN.test(words[index + offset] ?? "")) {
            findings.push(`a comment or string puts a forbidden word after the provider name: ${clause.trim()}`)
            break
          }
        }
      }
    }
  }
  return findings
}

/** Every tracked text file: generated output, the lockfile, fonts and binary assets are left out. */
function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
    .split("\n")
    .filter((path) => path !== "")
    .filter((path) => !path.startsWith("dist/"))
    .filter((path) => path !== "package-lock.json")
}

function isProse(path: string): boolean {
  return path.endsWith(".md") || path === "NOTICE" || path === "mkdocs.yml"
}

function isBinaryOrFont(path: string): boolean {
  return path.startsWith("docs/fonts/") || /\.(?:png|jpe?g|gif|ico|webp|woff2?|pdf|zip|gz|tgz)$/i.test(path)
}

function stylesFor(path: string): CodeScanStyles {
  if (/\.(?:json|ts|tsx|js|jsx|mjs|cjs|css)$/i.test(path)) return { slash: true, hash: false, markup: false }
  if (/\.(?:ya?ml|sh|toml)$/i.test(path) || path.endsWith(".gitignore") || path.endsWith("forbidden-allow")) {
    return { slash: false, hash: true, markup: false }
  }
  if (/\.svg$/i.test(path)) return { slash: false, hash: false, markup: true }
  return { slash: true, hash: false, markup: false }
}

function capabilityStrings(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (typeof value === "object" && value !== null) return Object.values(value).flatMap(capabilityStrings)
  return []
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

test("no tracked prose or code file calls Telegram a forbidden product word", () => {
  for (const file of trackedFiles()) {
    if (isProse(file)) {
      const findings = namesFindings(read(file), "prose")
      assert.deepEqual(findings, [], `${file}: ${findings.join("; ")}`)
      continue
    }
    if (isBinaryOrFont(file)) continue
    const text = read(file)
    if (text.includes("\u0000")) continue
    const findings = namesFindings(text, "code", stylesFor(file))
    assert.deepEqual(findings, [], `${file}: ${findings.join("; ")}`)
    if (file === "package.json") {
      const pkg = JSON.parse(text) as { readonly capabilities?: unknown }
      for (const value of capabilityStrings(pkg.capabilities)) {
        const prose = namesFindings(value, "prose")
        assert.deepEqual(prose, [], `${file} capabilities: ${prose.join("; ")}`)
      }
    }
  }
})

test("the names scan refuses planted prose misses and allows honest prose", () => {
  const t = TELE
  const w = PRODUCT_WORD
  const refused = [
    `${t} ${w}s`,
    `the ${t} mobile ${w}`,
    `${t} desktop ${w}lication`,
    `register an ${w} at my.${t.toLowerCase()}.org`,
    `${t}'s ${w}`,
    `${t} on a phone or desktop ${w}`,
    `the official client ${w} for ${t}`,
    `The ${w}lication host works with ${t}.`,
    `- Open the ${t} ${w}`,
    ["```", `open the ${t} ${w}`, "```"].join("\n"),
    [
      `- **Sign in.** Open ${t} on the phone, wait for the login code and then read it from the`,
      `  ${w}lication before it expires.`,
    ].join("\n"),
    [
      `1. **Sign in.** Open ${t} on the phone, wait for the login code and then read it from the`,
      `  ${w}lication before it expires.`,
    ].join("\n"),
  ]
  for (const line of refused) assert.ok(namesFindings(line, "prose").length > 0, line)
  const allowed = [
    `${t} account`,
    `The registration of each integration happens when the ${w}lication host starts.`,
    `The plugin uses ${t}. The ${w}lication host starts.`,
    `The ${w}lication host starts. The plugin uses ${t}.`,
    [`- Sign in to the ${t} integration`, `- Restart the ${w}lication host`].join("\n"),
    [`## ${t}`, `The ${w}lication host starts.`].join("\n"),
    ["```json", "{", `  "name": "${t.toLowerCase()}-plugin",`, `  "${w}": { }`, "}", "```"].join("\n"),
    [
      `- Open ${t} on the phone`,
      "  and wait for the login code.",
      `- Restart the ${w}lication host`,
    ].join("\n"),
  ]
  for (const line of allowed) assert.deepEqual(namesFindings(line, "prose"), [], line)
})

test("the names scan reads code comments and strings only and ignores identifiers", () => {
  const t = TELE
  const w = PRODUCT_WORD
  const refused = [
    `// ${t} desktop ${w}`,
    `/* ${t} ${w}s */`,
    `const note = "${t} ${w}s"`,
    `const note = "${t}'s ${w}lication"`,
  ]
  for (const line of refused) assert.ok(namesFindings(line, "code").length > 0, line)
  const allowed = [
    `{ plugin: "${t.toLowerCase()}", ${w}: { version } }`,
    `register(context.${w}, manifest)`,
    `// The ${w}lication starts after ${t}.`,
    `// The client uses ${t}. The ${w}lication host starts.`,
    ["const note = `", t, " ${context.", w, "}`"].join(""),
  ]
  for (const line of allowed) assert.deepEqual(namesFindings(line, "code"), [], line)
})
