import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { Plugin } from "@opencode/plugin"
import { EVENTS_LIST_INPUT_SCHEMA } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import { fileURLToPath } from "node:url"
import { CHAT_READ_INPUT } from "../../src/handlers/chat-read.ts"
import { CHATS_LIST_INPUT } from "../../src/handlers/chats-list.ts"
import { CHATS_SNAPSHOT_INPUT } from "../../src/handlers/chats-snapshot.ts"
import { FILE_READ_INPUT } from "../../src/handlers/file-read.ts"
import { FOLDERS_LIST_INPUT } from "../../src/handlers/folders-list.ts"
import { FOLDERS_SNAPSHOT_INPUT } from "../../src/handlers/folders-snapshot.ts"
import { INBOX_SNAPSHOT_INPUT } from "../../src/handlers/inbox-snapshot.ts"
import { POLL_READ_INPUT } from "../../src/handlers/poll-read.ts"
import { PROBE_INPUT } from "../../src/handlers/probe.ts"
import { REPLY_INPUT } from "../../src/handlers/reply.ts"
import { SCHEDULED_LIST_INPUT } from "../../src/handlers/scheduled-list.ts"
import { SCHEDULED_SNAPSHOT_INPUT } from "../../src/handlers/scheduled-snapshot.ts"
import { SCOPE_KEYS } from "../../src/handlers/scope.ts"
import { SEARCH_INPUT } from "../../src/handlers/search.ts"
import { EMPTY } from "../../src/handlers/shared.ts"
import { THREAD_READ_INPUT } from "../../src/handlers/thread-read.ts"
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

/** Whether the skill states direct_list and mentions_list do not declare `effect: ask`, without contradictory clauses. */
function documentsPureReadFeeds(content: string): boolean {
  const flat = content.replace(/\s+/g, " ")
  const hasPure =
    flat.includes("`direct_list`") &&
    flat.includes("`mentions_list`") &&
    /(?:do|does) not declare `effect: ask`/.test(flat)
  const clauses = flat.split(/(?<=[.!?])\s+|;\s+/)
  const claimsAsk = clauses.some(
    (clause) =>
      /`(?:tools\.telegram\.)?(?:direct_list|mentions_list)`/.test(clause) &&
      !/(?:do|does) not declare `effect: "?ask"?`/.test(clause) &&
      /(?:\b(?:are|is|declares?|carries?|uses?)\s+`?effect:\s*"?ask"?`?|\basks? freshly every time\b)/i.test(clause),
  )
  return hasPure && !claimsAsk
}

const CONTRACTION =
  /\b\w+n['\u2019]t\b|\b(it|that|there|let|what|who|here|he|she|where|how|when)['\u2019]s\b|\bi['\u2019]m\b|\b\w+['\u2019](re|ve|ll|d)\b/i

interface ExactNamesRow {
  readonly method: string
  readonly required: string
  readonly optional: string
}

/** The rows of the Exact names and arguments table in the main skill. */
function exactNamesRows(content: string): ExactNamesRow[] {
  const heading = "## Exact names and arguments"
  const start = content.indexOf(heading)
  assert.ok(start >= 0, "the telegram skill has no Exact names and arguments section")
  const lines = content.slice(start + heading.length).split("\n")
  const header = lines.findIndex((line) => /^\|\s*Method\s*\|\s*Required\s*\|\s*Optional\s*\|\s*$/.test(line.trim()))
  assert.ok(header >= 0, "the Exact names and arguments section has no Method, Required, Optional table")
  const rows: ExactNamesRow[] = []
  for (const line of lines.slice(header + 2)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith("|")) break
    const cells = trimmed.split("|").slice(1, -1).map((cell) => cell.trim())
    assert.equal(cells.length, 3, `malformed Exact names row: ${trimmed}`)
    rows.push({ method: cells[0] ?? "", required: cells[1] ?? "", optional: cells[2] ?? "" })
  }
  return rows
}

/** The bullet items under the Exact names and arguments table, with wrapped lines joined. */
function exactNamesBullets(content: string): string[] {
  const heading = "## Exact names and arguments"
  const start = content.indexOf(heading)
  assert.ok(start >= 0, "the telegram skill has no Exact names and arguments section")
  const lines = content.slice(start + heading.length).split("\n")
  const header = lines.findIndex((line) => /^\|\s*Method\s*\|\s*Required\s*\|\s*Optional\s*\|\s*$/.test(line.trim()))
  assert.ok(header >= 0, "the Exact names and arguments section has no Method, Required, Optional table")
  let index = header + 2
  while (index < lines.length && (lines[index] ?? "").trim().startsWith("|")) index += 1
  const bullets: string[] = []
  let current: string[] | undefined
  const finish = (): void => {
    if (current !== undefined) {
      bullets.push(current.join(" "))
      current = undefined
    }
  }
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ""
    if (line.startsWith("- ")) {
      finish()
      current = [line.slice(2).trim()]
      continue
    }
    if (current !== undefined && /^\s+\S/.test(line)) {
      current.push(line.trim())
      continue
    }
    if (current !== undefined) {
      finish()
      break
    }
  }
  finish()
  return bullets
}

/** Backticked names in one table cell. */
function backtickedNames(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((match) => match[1] ?? "")
}

/** The top-level part of every backticked name in one table cell, so scope.chats counts as scope. */
function topLevelBacktickedNames(cell: string): string[] {
  return backtickedNames(cell).map((name) => name.split(".")[0] ?? name)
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

test("both skills describe plan then commit, the recipient rules and the read vs export effects", () => {
  assert.equal(documentsPureReadFeeds("`direct_list` and `mentions_list` are `effect: ask`"), false)
  assert.equal(documentsPureReadFeeds("`direct_list` declares `effect: ask`; `events_list` does not declare `effect: ask`."), false)
  assert.equal(documentsPureReadFeeds("`direct_list` asks freshly every time with `metadata.required: true`"), false)
  assert.equal(documentsPureReadFeeds("`direct_list` and `mentions_list` do not declare `effect: ask`."), true)
  for (const skill of readSkills()) {
    assert.match(skill.content, /`planId`/, `${skill.id} does not name planId`)
    assert.match(skill.content, /`plan_(?:[a-z_]+|<x>)`/, `${skill.id} does not name a plan_ method`)
    assert.match(skill.content, /`commit_(?:[a-z_]+|<x>)`/, `${skill.id} does not name a commit_ method`)
    const blocks = skill.content.split(/\n\s*\n/)
    assert.ok(
      blocks.some((block) => block.includes("`@username`") && block.includes("never a title") && /recipient/i.test(block)),
      `${skill.id} does not say a recipient is named by @username and never a title`,
    )
    assert.ok(documentsPureReadFeeds(skill.content), `${skill.id} does not state direct_list and mentions_list do not declare effect: ask`)
    assert.match(skill.content, /`file_read`[^.]{0,160}effect: `?ask`?/, `${skill.id} does not say file_read asks`)
    assert.doesNotMatch(skill.content, /effect:\s*`?deny`?/, `${skill.id} still describes a deny effect`)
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

test("the main skill's exact names table matches the real input schemas", () => {
  const skills = readSkills()
  const main = skills.find((skill) => skill.id === "telegram")
  assert.ok(main !== undefined)
  const rows = exactNamesRows(main.content)
  const bullets = exactNamesBullets(main.content)
  const readInputs: Readonly<Record<string, JsonSchema>> = {
    status: EMPTY,
    accounts_list: EMPTY,
    probe: PROBE_INPUT,
    chats_list: CHATS_LIST_INPUT,
    folders_list: FOLDERS_LIST_INPUT,
    chat_read: CHAT_READ_INPUT,
    search: SEARCH_INPUT,
    thread_read: THREAD_READ_INPUT,
    events_list: EVENTS_LIST_INPUT_SCHEMA,
    direct_list: EVENTS_LIST_INPUT_SCHEMA,
    mentions_list: EVENTS_LIST_INPUT_SCHEMA,
    saved_list: EVENTS_LIST_INPUT_SCHEMA,
    chats_snapshot: CHATS_SNAPSHOT_INPUT,
    inbox_snapshot: INBOX_SNAPSHOT_INPUT,
    folders_snapshot: FOLDERS_SNAPSHOT_INPUT,
    scheduled_snapshot: SCHEDULED_SNAPSHOT_INPUT,
    scheduled_list: SCHEDULED_LIST_INPUT,
    poll_read: POLL_READ_INPUT,
    file_read: FILE_READ_INPUT,
  }
  const planInputs = new Map<string, JsonSchema>()
  for (const action of manifest.actions) planInputs.set(action.preview, action.input)
  // The skill table lists the handler's own input names. The register adds the account to every tool, and the reply action input declares it, so compare with the handler's input.
  planInputs.set("plan_reply", REPLY_INPUT)
  const schemaOf = (method: string): JsonSchema | undefined =>
    method.startsWith("commit_") ? COMMIT_INPUT : (readInputs[method] ?? planInputs.get(method))
  const rowMatches = (row: ExactNamesRow, method: string): boolean => {
    const names = backtickedNames(row.method)
    if (method.startsWith("commit_")) return names.includes("commit_<x>") || names.includes(method)
    return names.includes(method)
  }

  // Every method has exactly one row, and no row names a method the manifest does not declare.
  for (const method of Object.keys(manifest.methods)) {
    const matches = rows.filter((row) => rowMatches(row, method))
    assert.equal(matches.length, 1, `${method} must have exactly one row in the exact names table`)
  }
  for (const row of rows) {
    for (const name of backtickedNames(row.method)) {
      if (name === "commit_<x>") {
        assert.ok(Object.keys(manifest.methods).some((method) => method.startsWith("commit_")), "no commit method exists")
        continue
      }
      assert.ok(Object.hasOwn(manifest.methods, name), `the exact names table names unknown method ${name}`)
    }
  }

  for (const method of Object.keys(manifest.methods)) {
    const row = rows.find((candidate) => rowMatches(candidate, method))
    assert.ok(row !== undefined, `the exact names table has no row for ${method}`)
    const schema = schemaOf(method)
    assert.ok(schema !== undefined, `no input schema found for ${method}`)
    const properties = schema["properties"]
    const propertyMap =
      typeof properties === "object" && properties !== null ? (properties as Record<string, unknown>) : {}
    const names = Object.keys(propertyMap).sort()

    // Every dotted name a.b matches the schema: a is a property and b is a key of its properties.
    for (const cell of [row.required, row.optional]) {
      for (const name of backtickedNames(cell).filter((value) => value.includes("."))) {
        const [top, key] = name.split(".") as [string, string | undefined]
        assert.ok(Object.hasOwn(propertyMap, top), `${method} dotted name ${name} uses a property the schema does not declare`)
        const property = propertyMap[top]
        const nested =
          typeof property === "object" && property !== null
            ? (property as Record<string, unknown>)["properties"]
            : undefined
        // The shared events schema for events_list leaves scope generic; the handler names its keys in SCOPE_KEYS.
        const nestedKeys =
          typeof nested === "object" && nested !== null
            ? Object.keys(nested)
            : method === "events_list" && top === "scope"
              ? [...SCOPE_KEYS]
              : []
        assert.ok(
          key !== undefined && key !== "" && nestedKeys.includes(key),
          `${method} dotted name ${name} does not match a nested schema key`,
        )
      }
    }

    if (method === "plan_reply") {
      // Pinned by hand: plan_reply takes text with external_id, or text with chat and message.
      assert.equal(
        row.required,
        "`text` with `external_id`, or `text` with `chat` and `message`",
        "plan_reply must show both forms",
      )
      assert.deepEqual(schema["required"], ["text"], "plan_reply schema requires only text")
    } else if (method === "thread_read") {
      // Pinned by hand: thread_read takes chat with message, or fields.thread, never both.
      assert.equal(row.required, "`chat` with `message`, or `fields.thread`", "thread_read must show both forms")
      assert.equal(row.optional, "`scope.chats`, `scope.folders`, `source`", "thread_read optional names")
    } else if (method === "events_list") {
      // Pinned by hand: events_list defaults to up to 50 newest unarchived, unmuted non-direct chats when scope is omitted.
      assert.equal(row.required, "none", "events_list required names")
      assert.equal(row.optional, "`scope.chats`, `scope.folders`, `source`, `cursor`, `since`, `limit`", "events_list optional names")
    } else if (method === "plan_react") {
      // Pinned by hand: plan_react takes exactly one of emoji and remove, and the schema requires only chat and message.
      assert.equal(
        row.required,
        "`chat`, `message`, and exactly one of `emoji` or `remove`",
        "plan_react required names",
      )
      assert.equal(row.optional, "none", "plan_react optional names")
    } else if (method === "direct_list" || method === "mentions_list" || method === "saved_list") {
      // Pinned by hand: the shared events schema has a scope property, but the handler refuses it, so the row leaves it
      // out on purpose and the bullet under the table says these three methods take no scope.
      assert.equal(row.required, "none", `${method} required names`)
      assert.equal(row.optional, "`source`, `cursor`, `since`, `limit`", `${method} optional names`)
      const named = [...new Set([...topLevelBacktickedNames(row.required), ...topLevelBacktickedNames(row.optional)])].sort()
      assert.deepEqual(named, names.filter((name) => name !== "scope"), `${method} leaves scope out of its row`)
      assert.equal(named.includes("scope"), false, `${method} row must not name scope`)
      assert.ok(
        bullets.includes("`direct_list`, `mentions_list` and `saved_list` take no `scope`."),
        "the mistakes list must say direct_list, mentions_list and saved_list take no scope",
      )
    } else {
      const required = Array.isArray(schema["required"]) ? schema["required"].map(String).sort() : []
      assert.deepEqual(backtickedNames(row.required).sort(), required, `${method} Required names`)
    }

    if (method !== "direct_list" && method !== "mentions_list" && method !== "saved_list") {
      const named = [...new Set([...topLevelBacktickedNames(row.required), ...topLevelBacktickedNames(row.optional)])].sort()
      assert.deepEqual(named, names, `${method} names the schema's input properties`)
    }
  }

  const planSchemas = [...planInputs.entries()].filter(([method]) => method.startsWith("plan_"))
  assert.ok(planSchemas.length > 0, "the manifest declares no plans")
  const hasProperty = (schema: JsonSchema, key: string): boolean => {
    const properties = schema["properties"]
    return typeof properties === "object" && properties !== null && Object.hasOwn(properties, key)
  }
  const toPlans = planSchemas
    .filter(([, schema]) => hasProperty(schema, "to"))
    .map(([method]) => method)
    .sort()
  const chatPlans = planSchemas
    .filter(([, schema]) => hasProperty(schema, "chat"))
    .map(([method]) => method)
    .sort()
  assert.ok(toPlans.length > 0 && chatPlans.length > 0, "the plan schemas declare no to or chat plans")
  const planBullet = bullets.find((bullet) => bullet.includes("take `to`"))
  assert.ok(planBullet !== undefined, "the mistakes list has no bullet naming the plans that take `to`")
  const namedPlans = [...new Set(backtickedNames(planBullet).filter((name) => name.startsWith("plan_")))].sort()
  assert.deepEqual(
    namedPlans,
    planSchemas.map(([method]) => method).sort(),
    "the mistakes bullet must name every plan",
  )
  const clauses = planBullet.split(";").map((clause) => clause.trim())
  const toClause = clauses.find((clause) => clause.includes("take `to`"))
  const chatClause = clauses.find((clause) => clause.includes("take `chat`"))
  assert.ok(toClause !== undefined, "the mistakes list has no clause for plans that take `to`")
  assert.ok(chatClause !== undefined, "the mistakes list has no clause for plans that take `chat`")
  const toIndex = toClause.indexOf("take `to`")
  assert.ok(toIndex >= 0)
  const toNames = backtickedNames(toClause.slice(0, toIndex))
    .filter((name) => name.startsWith("plan_"))
    .sort()
  assert.deepEqual(toNames, toPlans, "the mistakes list must name exactly the plans whose schemas take `to`")
  assert.match(
    toClause.slice(toIndex),
    /^take `to`, never `chat`/,
    "the plans that take `to` must be said to never take `chat`",
  )
  const chatIndex = chatClause.indexOf("take `chat`")
  assert.ok(chatIndex >= 0)
  const chatNames = backtickedNames(chatClause.slice(0, chatIndex))
    .filter((name) => name.startsWith("plan_"))
    .sort()
  assert.deepEqual(
    chatNames,
    chatPlans,
    "the mistakes list must name exactly the plans whose schemas take `chat` as taking `chat`",
  )
  for (const plan of chatPlans) {
    assert.ok(chatNames.includes(plan), `${plan} must be named as taking chat`)
  }
})

test("the skills state the manifest's effects, reversibility and no-retry behaviour truthfully", () => {
  const skills = readSkills()
  const main = skills.find((skill) => skill.id === "telegram")
  const search = skills.find((skill) => skill.id === "telegram-search")
  assert.ok(main !== undefined && search !== undefined)
  const flatMain = main.content.replace(/\s+/g, " ")
  const flatSearch = search.content.replace(/\s+/g, " ")

  const local = manifest.actions.filter((action) => action.effects.includes("local"))
  assert.deepEqual(local.map((action) => action.id).sort(), [
    "telegram.archive",
    "telegram.draft",
    "telegram.file-export",
    "telegram.mark-read",
    "telegram.note",
    "telegram.schedule-cancel",
    "telegram.unpin",
  ])
  assert.equal(
    flatMain.includes("even for the local actions mark read, draft, note, react and cancel a scheduled message"),
    false,
    "react is not a local action",
  )
  assert.match(flatMain, /The actions declare combined effects:/)
  assert.match(flatMain, /send, reply, edit, react, schedule, create a poll, invite, forward and pin are `notify`/)
  assert.match(flatMain, /mark read, save a draft, write a note, cancel a scheduled message, unpin, archive and export a file attachment are `local`/)
  assert.match(flatMain, /delete and close a poll are `notify` and `irreversible`/)
  assert.match(
    flatMain,
    /Only schedule is reversible, and its separate undo is `plan_schedule_cancel` then `commit_schedule_cancel`; the other seventeen actions are not reversible/,
  )
  assert.match(flatMain, /never retries a provider call on its own/)
  assert.match(flatMain, /Do not repeat a failed commit with the same `planId`/)
  assert.match(flatSearch, /Only schedule is reversible, through `plan_schedule_cancel` and `commit_schedule_cancel`/)
  assert.match(flatSearch, /a failed commit is not retried automatically/)

  const reversible = manifest.actions.filter((action) => action.reversible)
  assert.deepEqual(reversible.map((action) => action.id), ["telegram.schedule"])
  assert.equal(reversible[0]?.undo, "telegram.schedule-cancel")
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
