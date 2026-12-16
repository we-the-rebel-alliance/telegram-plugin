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
  assert.equal(skill.path, join(root, "skills", "telegram", "SKILL.md"))

  const search = skills[1]
  assert.ok(search !== undefined)
  assert.equal(search.name, "telegram-search")
  assert.match(search.description, /find and read workflow/)
  assert.match(search.description, /read the telegram skill/)
  assert.ok(search.description.length <= 300)
  assert.match(search.content, /^# Telegram find and read\n/)
  assert.equal(search.content.includes("---"), false)
  assert.equal(search.path, join(root, "skills", "telegram-search", "SKILL.md"))
})

test("both skills describe plan then commit, the recipient rules and the denied feeds", () => {
  for (const skill of readSkills()) {
    assert.match(skill.content, /`planId`/, `${skill.id} does not name planId`)
    assert.match(skill.content, /`plan_(?:[a-z_]+|<x>)`/, `${skill.id} does not name a plan_ method`)
    assert.match(skill.content, /`commit_(?:[a-z_]+|<x>)`/, `${skill.id} does not name a commit_ method`)
    const blocks = skill.content.split(/\n\s*\n/)
    assert.ok(
      blocks.some((block) => block.includes("`@username`") && block.includes("never a title") && /recipient/i.test(block)),
      `${skill.id} does not say a recipient is named by @username and never a title`,
    )
    for (const method of ["direct_list", "mentions_list"]) {
      assert.ok(
        blocks.some((block) => block.includes(method) && /\bdeny\b/.test(block)),
        `${skill.id} does not name ${method} in the same paragraph as deny`,
      )
    }
  }
})

test("every method a skill names in backticks is declared in the manifest", () => {
  const skills = readSkills()
  const declared = new Set(Object.keys(manifest.methods))
  // The changed reason `mark_read` ends in `_read` but is not a method.
  const changedReasons = new Set(["mark_read"])
  for (const skill of skills) {
    for (const match of skill.content.matchAll(/`([^`\n]+)`/g)) {
      const raw = match[1] ?? ""
      if (raw.includes("<")) continue
      const token = raw.startsWith("tools.telegram.") ? raw.slice("tools.telegram.".length) : raw
      if (changedReasons.has(token)) continue
      const isMethod =
        /^(plan|commit)_[a-z_]+$/.test(token) ||
        token.endsWith("_list") ||
        token.endsWith("_read") ||
        token === "status" ||
        token === "probe" ||
        token === "search"
      if (!isMethod) continue
      assert.ok(declared.has(token), `${skill.id} names ${token}, which the manifest does not declare`)
    }
  }
  const main = skills.find((skill) => skill.id === "telegram")
  assert.ok(main !== undefined)
  for (const method of declared) {
    assert.ok(main.content.includes(`\`${method}\``), `the telegram skill does not name ${method} in backticks`)
  }
})

test("the skills hold no contraction and no em or en dash", () => {
  for (const skill of readSkills()) {
    assert.equal(skill.content.includes("—"), false, `${skill.id} holds an em dash`)
    assert.equal(skill.content.includes("–"), false, `${skill.id} holds an en dash`)
    assert.doesNotMatch(
      skill.content,
      /\b\w+n't\b|\b(it|that|there)'s\b|\b\w+'(re|ve|ll)\b/i,
      `${skill.id} holds a contraction`,
    )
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
