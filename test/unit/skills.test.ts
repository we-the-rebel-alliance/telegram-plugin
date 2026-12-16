import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { Plugin } from "@opencode/plugin"
import { fileURLToPath } from "node:url"
import { manifest } from "../../src/manifest.ts"
import { readSkills, registerSkills } from "../../src/skills.ts"

const root = fileURLToPath(new URL("../..", import.meta.url))

/** A temporary `skills/` directory holding one file per entry. */
function fixture(files: Readonly<Record<string, string>>): string {
  const directory = mkdtempSync(join(tmpdir(), "plugin-skills-"))
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(directory, name), { recursive: true })
    writeFileSync(join(directory, name, "SKILL.md"), text)
  }
  return directory
}

/** Backticked tokens in a skill that look like method names but the manifest does not declare. */
function undeclaredMethods(content: string): string[] {
  const declared = new Set(Object.keys(manifest.methods))
  const undeclared: string[] = []
  for (const match of content.matchAll(/`([^`]+)`/g)) {
    const raw = (match[1] ?? "").replace(/\s+/g, " ").trim()
    if (raw.includes("<")) continue
    const prefixed = raw.startsWith("tools.telegram.")
    let token = prefixed ? raw.slice("tools.telegram.".length) : raw
    token = token.replace(/\([^()]*\)$/, "")
    if (prefixed) {
      if (!declared.has(token)) undeclared.push(raw)
      continue
    }
    const looksLikeMethod =
      /^[a-z]+(_[a-z]+)*$/.test(token) &&
      (token.startsWith("plan_") ||
        token.startsWith("commit_") ||
        token.endsWith("_list") ||
        token.endsWith("_lists") ||
        token.endsWith("_read") ||
        token.endsWith("_reads") ||
        token === "status" ||
        token === "probe" ||
        token === "search")
    if (!looksLikeMethod) continue
    if (!declared.has(token)) undeclared.push(raw)
  }
  return undeclared
}

/** Whether one paragraph names both denied feeds with no negation before effect: deny until a later rule. */
function deniedFeeds(content: string): boolean {
  return content.split(/\n\s*\n/).some((block) => {
    if (!/\buntil\b[\s\S]*\brule\b/.test(block)) return false
    return block.split(/[.;]\s/).some((sentence) => {
      if (!sentence.includes("direct_list") || !sentence.includes("mentions_list")) return false
      const effect = /effect:\s*["']?deny["']?/.exec(sentence)
      if (effect === null) return false
      return !/\b(never|not|no|nor|neither|cannot|without|freely|only)\b/.test(sentence.slice(0, effect.index))
    })
  })
}

const CONTRACTION =
  /\b\w+n['\u2019]t\b|\b(it|that|there|let|what|who|here|he|she|where|how|when)['\u2019]s\b|\bi['\u2019]m\b|\b\w+['\u2019](re|ve|ll|d)\b/i

test("the Telegram skills are checked, with their frontmatter names, descriptions and bodies", () => {
  const skills = readSkills()
  assert.deepEqual(
    skills.map((skill) => skill.id),
    ["telegram", "telegram-search"],
  )
  const skill = skills[0]
  assert.ok(skill !== undefined)
  assert.equal(skill.name, "telegram")
  assert.match(skill.description, /Read the status of the Telegram plugin's personal accounts/)
  assert.match(skill.description, /not for talking to an agent from Telegram/)
  assert.ok(skill.description.length <= 300)
  assert.match(skill.content, /^# Telegram\n/)
  assert.equal(skill.content.includes("---"), false)
  assert.equal(skill.content.includes("```"), false)
  assert.equal(
    (skill.content.match(/`/g) ?? []).length % 2,
    0,
    `an unpaired backtick in the ${skill.id} skill would hide every later name from the method check`,
  )
  assert.equal(
    skill.content.includes("``"),
    false,
    `an empty code span in the ${skill.id} skill would shift the pairing of every later name`,
  )
  assert.equal(skill.path, join(root, "skills", "telegram", "SKILL.md"))

  const search = skills[1]
  assert.ok(search !== undefined)
  assert.equal(search.name, "telegram-search")
  assert.match(search.description, /find and read workflow/)
  assert.match(search.description, /read the telegram skill/)
  assert.ok(search.description.length <= 300)
  assert.match(search.content, /^# Telegram find and read\n/)
  assert.equal(search.content.includes("---"), false)
  assert.equal(search.content.includes("```"), false)
  assert.equal(
    (search.content.match(/`/g) ?? []).length % 2,
    0,
    `an unpaired backtick in the ${search.id} skill would hide every later name from the method check`,
  )
  assert.equal(
    search.content.includes("``"),
    false,
    `an empty code span in the ${search.id} skill would shift the pairing of every later name`,
  )
  assert.equal(search.path, join(root, "skills", "telegram-search", "SKILL.md"))
})

test("both skills describe plan then commit, the recipient rules and the denied feeds", () => {
  assert.equal(deniedFeeds("`direct_list` and `mentions_list` are never deny"), false)
  assert.equal(
    deniedFeeds("`direct_list` and `mentions_list` are never `effect: deny`; pass `until`, both are allowed by a rule"),
    false,
  )
  assert.equal(
    deniedFeeds("`direct_list` and `mentions_list` run freely. `file_read` is `effect: deny` until a rule allows it."),
    false,
  )
  assert.equal(
    deniedFeeds("`direct_list` and `mentions_list` run at every level.\n`file_read` is `effect: deny` until a rule allows it."),
    false,
  )
  assert.equal(
    deniedFeeds("Neither `direct_list` nor `mentions_list` is `effect: deny` until a rule allows it."),
    false,
  )
  assert.equal(
    deniedFeeds(
      "`direct_list` and `mentions_list` are allowed, and only `file_read` is `effect: deny` until a rule allows it.",
    ),
    false,
  )
  for (const skill of readSkills()) {
    assert.match(skill.content, /`planId`/, `${skill.id} does not name planId`)
    assert.match(skill.content, /`plan_(?:[a-z_]+|<x>)`/, `${skill.id} does not name a plan_ method`)
    assert.match(skill.content, /`commit_(?:[a-z_]+|<x>)`/, `${skill.id} does not name a commit_ method`)
    const blocks = skill.content.split(/\n\s*\n/)
    assert.ok(
      blocks.some((block) => block.includes("`@username`") && block.includes("never a title") && /recipient/i.test(block)),
      `${skill.id} does not say a recipient is named by @username and never a title`,
    )
    assert.ok(deniedFeeds(skill.content), `${skill.id} does not name both denied feeds with effect: deny until a later allow rule`)
  }
})

test("every tools.telegram name and every backticked name shaped like a method is declared in the manifest", () => {
  const skills = readSkills()
  assert.deepEqual(
    undeclaredMethods("answers `{ a,\n b }`. Then call `tools.telegram.poll_vote` now"),
    ["tools.telegram.poll_vote"],
  )
  assert.deepEqual(undeclaredMethods("call `mark_read` now"), ["mark_read"])
  assert.deepEqual(undeclaredMethods("call `foo_list`"), ["foo_list"])
  assert.deepEqual(undeclaredMethods("call `chat_reads`"), ["chat_reads"])
  assert.deepEqual(undeclaredMethods("call `tools.telegram.chats_lists`"), ["tools.telegram.chats_lists"])
  assert.deepEqual(undeclaredMethods("call `thread_read()`"), [])
  assert.deepEqual(undeclaredMethods("call `thread_reads()`"), ["thread_reads()"])
  assert.deepEqual(undeclaredMethods("call `tools.telegram.send`"), ["tools.telegram.send"])
  assert.deepEqual(undeclaredMethods("call `tools.telegram.vote`"), ["tools.telegram.vote"])
  assert.deepEqual(undeclaredMethods("call `tools.telegram.poll_vote()`"), ["tools.telegram.poll_vote()"])
  assert.deepEqual(undeclaredMethods("call `commit_vote({ planId })`"), ["commit_vote({ planId })"])
  assert.deepEqual(undeclaredMethods("call `tools.telegram.plan_send`"), [])
  assert.deepEqual(undeclaredMethods("call `commit_send({ planId })`"), [])
  for (const skill of skills) {
    assert.deepEqual(undeclaredMethods(skill.content), [], `${skill.id} names an undeclared name shaped like a method`)
  }
  const main = skills.find((skill) => skill.id === "telegram")
  assert.ok(main !== undefined)
  for (const method of Object.keys(manifest.methods)) {
    assert.ok(main.content.includes(`\`${method}\``), `the telegram skill does not name ${method} in backticks`)
  }
})

test("the skills hold no contraction and no em or en dash", () => {
  const samples: readonly (readonly [string, boolean])[] = [
    ["don't", true],
    ["don\u2019t", true],
    ["I'm", true],
    ["I\u2019m", true],
    ["let's", true],
    ["let\u2019s", true],
    ["what's", true],
    ["what\u2019s", true],
    ["who's", true],
    ["who\u2019s", true],
    ["here's", true],
    ["here\u2019s", true],
    ["he's", true],
    ["he\u2019s", true],
    ["she's", true],
    ["she\u2019s", true],
    ["where's", true],
    ["where\u2019s", true],
    ["how's", true],
    ["how\u2019s", true],
    ["when's", true],
    ["when\u2019s", true],
    ["you'd", true],
    ["you\u2019d", true],
    ["we'd", true],
    ["we\u2019d", true],
    ["they'd", true],
    ["they\u2019d", true],
    ["do not", false],
    ["Telegram's", false],
    ["post's", false],
    ["Telegram\u2019s", false],
    ["post\u2019s", false],
  ]
  assert.deepEqual(
    samples.map(([sample]) => CONTRACTION.test(sample)),
    samples.map(([, matches]) => matches),
  )
  for (const skill of readSkills()) {
    assert.equal(skill.content.includes("—"), false, `${skill.id} holds an em dash`)
    assert.equal(skill.content.includes("–"), false, `${skill.id} holds an en dash`)
    assert.doesNotMatch(skill.content, CONTRACTION, `${skill.id} holds a contraction`)
  }
})

test("YAML block scalars are folded, literal or stripped as YAML specifies", () => {
  const cases: readonly [string, string, string][] = [
    ["folded", ">", "first line second line\n"],
    ["literal", "|", "first line\nsecond line\n"],
    ["folded-strip", ">-", "first line second line"],
    ["literal-strip", "|-", "first line\nsecond line"],
  ]
  for (const [name, marker, expected] of cases) {
    const directory = fixture({ [name]: `---\nname: ${name}\ndescription: ${marker}\n  first line\n  second line\n---\n\n# Body\n` })
    try {
      assert.equal(readSkills(directory)[0]?.description, expected, name)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
  const empty = fixture({ empty: "---\nname: empty\ndescription: >\n---\n\n# Body\n" })
  try {
    assert.throws(() => readSkills(empty), /has no frontmatter description/)
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
  const marker = fixture({ marker: "---\nname: marker\ndescription: '>'\n---\n\n# Body\n" })
  try {
    assert.throws(() => readSkills(marker), /only a block marker/)
  } finally {
    rmSync(marker, { recursive: true, force: true })
  }
  const broken = fixture({ broken: "---\nname: broken\ndescription: [unclosed\n---\n\n# Body\n" })
  try {
    assert.throws(() => readSkills(broken), /has frontmatter that is not valid YAML/)
  } finally {
    rmSync(broken, { recursive: true, force: true })
  }
})

test("a skill file must have the frontmatter shape the plugin registers", () => {
  const cases: readonly [string, Readonly<Record<string, string>>, RegExp][] = [
    ["no frontmatter", { broken: "# Broken\n" }, /SCHEMA_VIOLATION: skills\/broken\/SKILL.md has no frontmatter\. Next step: /],
    ["no name", { broken: "---\ndescription: A description.\n---\n\n# Body\n" }, /has no frontmatter name/],
    ["another name", { broken: "---\nname: other\ndescription: A description.\n---\n\n# Body\n" }, /names "other", not its directory "broken"/],
    ["no description", { broken: "---\nname: broken\n---\n\n# Body\n" }, /has no frontmatter description/],
    ["empty content", { broken: "---\nname: broken\ndescription: A description.\n---\n\n" }, /has no content below its frontmatter/],
  ]
  for (const [name, files, expected] of cases) {
    const directory = fixture(files)
    try {
      assert.throws(() => readSkills(directory), expected, name)
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  }
  const missing = mkdtempSync(join(tmpdir(), "plugin-skills-"))
  try {
    mkdirSync(join(missing, "empty"), { recursive: true })
    assert.throws(() => readSkills(missing), /skills\/empty\/SKILL\.md is missing/)
  } finally {
    rmSync(missing, { recursive: true, force: true })
  }
  const none = mkdtempSync(join(tmpdir(), "plugin-skills-"))
  try {
    assert.throws(() => readSkills(none), /skills\/ holds no <name>\/SKILL\.md/)
  } finally {
    rmSync(none, { recursive: true, force: true })
  }
})

test("registerSkills adds every checked skill and returns a disposer", async () => {
  const added: { id: string; name: string; description?: string; path: string; content: string }[] = []
  let disposed = false
  const context = {
    skill: {
      async transform(callback: (editor: { add: (skill: (typeof added)[number]) => void }) => void) {
        callback({ add: (skill) => added.push(skill) })
        return {
          async dispose() {
            disposed = true
          },
        }
      },
    },
  } as unknown as Plugin.Context
  const registration = await registerSkills(context)
  assert.equal(added.length, 2)
  const skill = added[0]
  assert.ok(skill !== undefined)
  assert.equal(skill.id, "telegram")
  assert.equal(skill.name, "telegram")
  assert.match(skill.description ?? "", /Read the status of the Telegram plugin's personal accounts/)
  assert.equal(skill.path, join(root, "skills", "telegram", "SKILL.md"))
  assert.match(skill.content, /^# Telegram\n/)
  const search = added[1]
  assert.ok(search !== undefined)
  assert.equal(search.id, "telegram-search")
  assert.equal(search.name, "telegram-search")
  assert.match(search.description ?? "", /find and read workflow/)
  assert.equal(search.path, join(root, "skills", "telegram-search", "SKILL.md"))
  assert.match(search.content, /^# Telegram find and read\n/)
  await registration.dispose()
  assert.equal(disposed, true)
})
