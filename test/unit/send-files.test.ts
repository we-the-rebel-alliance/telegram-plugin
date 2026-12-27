import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { appendFile, mkdir, mkdtemp, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises"
import os, { tmpdir } from "node:os"
import { dirname, join, parse } from "node:path"
import { mock, test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { AGENT_LINE } from "../../src/handlers/attribution.ts"
import { CHAT_READ_SCHEMA } from "../../src/handlers/chat-read.ts"
import { FILE_READ_SCHEMA } from "../../src/handlers/file-read.ts"
import { fileInFolder, isFilesystemRoot, plannedFile, validFileName, workingFolderOf } from "../../src/handlers/folder.ts"
import { CAPTION_LIMIT, FILE_SEND_LIMIT, PLAN_ANSWER, SEND_OUTPUT } from "../../src/handlers/send.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramPort } from "../../src/provider/port.ts"
import { badFiles, cannotSendFiles, mustWait } from "../../src/provider/telegram.ts"
import {
  DEFAULT_SENT_DATE,
  downloads,
  fakeTelegram,
  fileSends,
  PERSONAL,
  PERSONAL_USER,
  sends,
  WORK,
  type FakeAccountData,
  type FakeTelegram,
} from "../support/fake.ts"
import { recordingBus, run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const ALPHA_GROUP = "-4000303"
const WORK_GROUP = "-1000000700000001"
const READ_ONLY_CHANNEL = "-1000000600000002"
const TEXT = "See you at noon."
const POSTED_TEXT = `${TEXT}\n\n${AGENT_LINE}`
const SENT_AT = new Date(DEFAULT_SENT_DATE * 1000).toISOString()
const NOTES = new TextEncoder().encode("invented notes\n")
const ALPHA = new TextEncoder().encode("invented alpha\n")
const BETA = new TextEncoder().encode("invented beta\n")
const GAMMA = new TextEncoder().encode("invented gamma\n")

function answerOf(value: unknown): Answer {
  assert.ok(typeof value === "object" && value !== null && !Array.isArray(value))
  return value as Answer
}

async function refusalOf(action: () => Promise<unknown>): Promise<SourceError> {
  try {
    await action()
  } catch (error) {
    assert.ok(error instanceof SourceError, `expected a SourceError, got ${String(error)}`)
    return error
  }
  assert.fail("expected a refusal")
}

function validates(schema: JsonSchema, answer: unknown): void {
  const compiled = inlineOutputSchema(schema)
  assert.equal(compiled.problem, undefined, compiled.problem)
  assert.ok(compiled.check !== undefined)
  const checked = compiled.check(answer)
  assert.equal(checked.ok, true, checked.ok ? "" : checked.problems.join("; "))
}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}

async function makeWork(): Promise<{ readonly parent: string; readonly work: string }> {
  const parent = await mkdtemp(join(tmpdir(), "tg-send-files-"))
  const work = join(parent, "work")
  await mkdir(work)
  return { parent, work }
}

async function withWork(action: (parent: string, work: string) => Promise<void>): Promise<void> {
  const { parent, work } = await makeWork()
  try {
    await action(parent, work)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
}

async function writeAt(file: string, bytes: Uint8Array | string): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, bytes)
}

async function writeInside(work: string, relative: string, bytes: Uint8Array | string): Promise<string> {
  const file = join(work, relative)
  await writeAt(file, bytes)
  return file
}

function freshRuntime(work: string): { readonly fake: FakeTelegram; readonly runtime: ReturnType<typeof runtimeFor> } {
  const fake = fakeTelegram()
  return { fake, runtime: runtimeFor(undefined, { provider: fake, workingFolder: work }) }
}

async function preview(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "plan_send", input, account))
  validates(PLAN_ANSWER, answer)
  validates(SEND_OUTPUT, answer["output"])
  return answer
}

async function commit(
  runtime: ReturnType<typeof runtimeFor>,
  plan: unknown,
  account = "personal",
  bus?: ReturnType<typeof recordingBus>["bus"],
): Promise<Answer> {
  const answer = answerOf(
    await run(
      runtime,
      "commit_send",
      { planId: "plan_test" },
      account,
      { ok: true, agents: [] },
      { plan, ...(bus === undefined ? {} : { bus }) },
    ),
  )
  validates(SEND_OUTPUT, answer)
  return answer
}

async function refusesPlan(
  fake: FakeTelegram,
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<SourceError> {
  const error = await refusalOf(() => run(runtime, "plan_send", input, account))
  assert.deepEqual(fileSends(fake), [])
  assert.deepEqual(sends(fake), [])
  return error
}

function attachLine(name: string, size: number): string {
  return `Attach ${JSON.stringify(name)} (${size} bytes) from the working folder; a copy leaves this machine.`
}

const KAI_PARTY = { id: `telegram:${KAI}`, label: "Kai Example (@kaiexample)" }

test("plan_send previews one file whole by relative and absolute path and in a nested folder", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    await writeInside(work, "docs/notes.txt", NOTES)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const expected = {
      method: "commit_send",
      output: {
        account: "personal",
        chat_id: KAI,
        chat: "Kai Example",
        text: POSTED_TEXT,
        files: [{ name: "notes.txt", size: NOTES.length }],
        trust: "untrusted",
      },
      reaches: [KAI_PARTY],
      changes: [
        `Send with 1 file to Kai Example (@kaiexample) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
        "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
        attachLine("notes.txt", NOTES.length),
      ],
      cost: "Sending is free. Telegram's own limits apply.",
      trust: "untrusted",
      user: PERSONAL_USER.id,
      files: [{ path: "notes.txt", name: "notes.txt", size: NOTES.length, sha256: digest(NOTES) }],
    }
    assert.deepEqual(await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] }), expected)
    assert.deepEqual(await preview(runtime, { to: KAI, text: TEXT, files: [join(work, "notes.txt")] }), expected)
    assert.deepEqual(await preview(runtime, { to: KAI, text: TEXT, files: ["docs/notes.txt"] }), {
      ...expected,
      changes: [
        expected.changes[0],
        expected.changes[1],
        attachLine("notes.txt", NOTES.length),
      ],
      files: [{ path: "docs/notes.txt", name: "notes.txt", size: NOTES.length, sha256: digest(NOTES) }],
    })
    assert.deepEqual(fileSends(fake), [])
    assert.deepEqual(sends(fake), [])
  })
})

test("plan_send previews three files in the order given with every change line", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "alpha.txt", ALPHA)
    await writeInside(work, "docs/beta.bin", BETA)
    await writeInside(work, "gamma.md", GAMMA)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(runtime, {
      to: KAI,
      text: TEXT,
      files: ["alpha.txt", "docs/beta.bin", "gamma.md"],
    })
    assert.deepEqual(planned, {
      method: "commit_send",
      output: {
        account: "personal",
        chat_id: KAI,
        chat: "Kai Example",
        text: POSTED_TEXT,
        files: [
          { name: "alpha.txt", size: ALPHA.length },
          { name: "beta.bin", size: BETA.length },
          { name: "gamma.md", size: GAMMA.length },
        ],
        trust: "untrusted",
      },
      reaches: [KAI_PARTY],
      changes: [
        `Send with 3 files to Kai Example (@kaiexample) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
        "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
        attachLine("alpha.txt", ALPHA.length),
        attachLine("beta.bin", BETA.length),
        attachLine("gamma.md", GAMMA.length),
      ],
      cost: "Sending is free. Telegram's own limits apply.",
      trust: "untrusted",
      user: PERSONAL_USER.id,
      files: [
        { path: "alpha.txt", name: "alpha.txt", size: ALPHA.length, sha256: digest(ALPHA) },
        { path: "docs/beta.bin", name: "beta.bin", size: BETA.length, sha256: digest(BETA) },
        { path: "gamma.md", name: "gamma.md", size: GAMMA.length, sha256: digest(GAMMA) },
      ],
    })
    assert.deepEqual(fileSends(fake), [])
    assert.deepEqual(sends(fake), [])
  })
})

test("plan_send accepts ten files and refuses eleven and every malformed files input", async () => {
  await withWork(async (_parent, work) => {
    const bytes = Array.from({ length: 10 }, (_, index) => new TextEncoder().encode(`file ${index + 1}\n`))
    for (let index = 0; index < 10; index += 1) {
      await writeInside(work, `file-${index + 1}.txt`, bytes[index] as Uint8Array)
    }
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(runtime, {
      to: KAI,
      text: TEXT,
      files: bytes.map((_, index) => `file-${index + 1}.txt`),
    })
    assert.deepEqual((planned["output"] as Answer)["files"], bytes.map((file, index) => ({ name: `file-${index + 1}.txt`, size: file.length })))
    assert.deepEqual(
      planned["files"],
      bytes.map((file, index) => ({
        path: `file-${index + 1}.txt`,
        name: `file-${index + 1}.txt`,
        size: file.length,
        sha256: digest(file),
      })),
    )
    assert.equal((planned["changes"] as readonly string[]).length, 12)

    const refusal = freshRuntime(work)
    const eleven = await refusesPlan(refusal.fake, refusal.runtime, {
      to: KAI,
      text: TEXT,
      files: Array.from({ length: 11 }, (_, index) => `file-${index + 1}.txt`),
    })
    assert.equal(eleven.code, "INPUT_INVALID")
    assert.equal(eleven.what, "a message carries at most 10 files, and 11 were given")
    assert.equal(eleven.next, "Send the rest in another message.")
    assert.deepEqual(refusal.fake.calls, [])

    const cases: ReadonlyArray<readonly [string, unknown, string]> = [
      ["empty list", [], '"files" must have 1 to 10 items'],
      ["a string", "notes.txt", '"files" must be an array'],
      ["a number in the list", [1], '"files[0]" must be text'],
      ["an empty string", [""], '"files[0]" must be 1 to 1024 characters'],
      ["a path of 1025 characters", ["a".repeat(1025)], '"files[0]" must be 1 to 1024 characters'],
      ["a NUL character", ["a\u0000b"], '"files[0]" must not hold a NUL character'],
    ]
    for (const [name, files, what] of cases) {
      const error = await refusesPlan(refusal.fake, refusal.runtime, { to: KAI, text: TEXT, files })
      assert.equal(error.code, "INPUT_INVALID", name)
      assert.equal(error.what, what, name)
      assert.equal(error.next, "Pass only the input the method's schema describes.", name)
      assert.deepEqual(refusal.fake.calls, [], name)
    }
  })
})

test("plan_send refuses every path outside the working folder with the same words as a missing file", async () => {
  await withWork(async (parent, work) => {
    await writeAt(join(parent, "outside.txt"), "outside bytes")
    await writeAt(join(parent, "work-other", "x.txt"), "sibling bytes")
    await writeAt(join(parent, "outside-dir", "secret.txt"), "secret bytes")
    await writeAt(join(parent, "chain-target.txt"), "chain bytes")
    await writeInside(work, "folder/inside.txt", "inside")
    await symlink(join(parent, "outside.txt"), join(work, "link.txt"))
    await symlink(join(parent, "outside-dir"), join(work, "linkdir"))
    await symlink(join(parent, "chain-target.txt"), join(work, "chain2.txt"))
    await symlink(join(work, "chain2.txt"), join(work, "chain1.txt"))
    await symlink(join(parent, "not-there.txt"), join(work, "dangling.txt"))
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const missing = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["missing.txt"] })
    assert.equal(missing.code, "INPUT_INVALID")
    assert.equal(missing.what, "file 1 is not a file inside the session's working folder")
    assert.equal(missing.next, "Pass the path of a file inside the working folder.")
    assert.deepEqual(fake.calls, [])

    const cases: ReadonlyArray<readonly [string, string]> = [
      ["parent file", "../outside.txt"],
      ["absolute outside file", join(parent, "outside.txt")],
      ["parent traversal", "sub/../../outside.txt"],
      ["link to outside file", "link.txt"],
      ["file under a linked outside folder", "linkdir/secret.txt"],
      ["two-link chain outside", "chain1.txt"],
      ["sibling with the same name prefix", "../work-other/x.txt"],
      ["the working folder itself", "."],
      ["a folder inside", "folder"],
      ["a dangling link", "dangling.txt"],
    ]
    for (const [name, given] of cases) {
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: [given] })
      assert.equal(error.code, "INPUT_INVALID", name)
      assert.equal(error.message, missing.message, name)
      assert.deepEqual(fake.calls, [], name)
      for (const forbidden of [parent, "outside.txt", "secret.txt", "work-other", "chain-target"]) {
        assert.equal(error.message.includes(forbidden), false, `${name} echoed ${forbidden}`)
      }
    }
    await writeInside(work, "first.txt", NOTES)
    await writeInside(work, "second.txt", ALPHA)
    for (const [position, files] of [
      [2, ["first.txt", "missing.txt"]],
      [3, ["first.txt", "second.txt", "../outside.txt"]],
    ] as const) {
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: [...files] })
      assert.equal(error.code, "INPUT_INVALID", String(position))
      assert.equal(error.what, `file ${position} is not a file inside the session's working folder`, String(position))
      assert.equal(error.next, "Pass the path of a file inside the working folder.", String(position))
      assert.deepEqual(fake.calls, [], String(position))
    }
  })
})

test("plan_send refuses hidden files and hidden folders while names with dots inside are accepted", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, ".env", NOTES)
    await writeInside(work, ".git/config", NOTES)
    await writeInside(work, "sub/.hidden/x.txt", NOTES)
    await symlink(join(work, ".env"), join(work, "visible.txt"))
    await writeInside(work, "notes.env", ALPHA)
    await writeInside(work, "a.b/c.txt", BETA)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const missing = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["missing.txt"] })
    assert.equal(missing.code, "INPUT_INVALID")
    assert.equal(missing.what, "file 1 is not a file inside the session's working folder")
    assert.equal(missing.next, "Pass the path of a file inside the working folder.")
    for (const given of [".env", ".git/config", "sub/.hidden/x.txt", "visible.txt"]) {
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: [given] })
      assert.equal(error.code, "INPUT_INVALID", given)
      assert.equal(error.message, missing.message, given)
      assert.deepEqual(fake.calls, [], given)
    }
    const accepted = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.env", "a.b/c.txt"] })
    assert.deepEqual(accepted["files"], [
      { path: "notes.env", name: "notes.env", size: ALPHA.length, sha256: digest(ALPHA) },
      { path: "a.b/c.txt", name: "c.txt", size: BETA.length, sha256: digest(BETA) },
    ])
    const root = await workingFolderOf(runtime)
    const hiddenEntry = { path: ".env", name: ".env", size: NOTES.length, sha256: digest(NOTES) }
    const commitError = await refusalOf(() => plannedFile(root, hiddenEntry))
    assert.equal(commitError.code, "PLAN_INVALID")
    assert.equal(commitError.what, "the file .env changed after the message was planned")
    assert.equal(commitError.next, "Plan the message again, then commit the new planId.")
  })
})

test("plan_send refuses a FIFO at once and does not hang", async (t) => {
  await withWork(async (_parent, work) => {
    const fifo = join(work, "pipe")
    try {
      execFileSync("mkfifo", [fifo])
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        t.skip("mkfifo is absent")
        return
      }
      throw error
    }
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["pipe"] })
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, "file 1 is not a file inside the session's working folder")
    assert.equal(error.next, "Pass the path of a file inside the working folder.")
    assert.deepEqual(fake.calls, [])

    await writeInside(work, "notes.txt", NOTES)
    const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
    await rm(join(work, "notes.txt"))
    execFileSync("mkfifo", [join(work, "notes.txt")])
    const commitError = await refusalOf(() =>
      run(runtime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
    )
    assert.equal(commitError.code, "PLAN_INVALID")
    assert.equal(commitError.what, "the file notes.txt changed after the message was planned")
    assert.equal(commitError.next, "Plan the message again, then commit the new planId.")
    assert.deepEqual(fileSends(fake), [])
    assert.deepEqual(sends(fake), [])
  })
})

test("isFilesystemRoot recognises only a filesystem root", () => {
  const root = parse(process.cwd()).root
  assert.equal(isFilesystemRoot(root), true)
  assert.equal(isFilesystemRoot(join(root, "not-the-root")), false)
  assert.equal(isFilesystemRoot(process.cwd() === root ? join(root, "not-the-root") : process.cwd()), false)
})

test("workingFolderOf refuses the home folder for plan_send and file_read, and a folder inside it works", async () => {
  const home = await mkdtemp(join(tmpdir(), "tg-home-"))
  const project = join(home, "project")
  await mkdir(project)
  const bytes = new TextEncoder().encode("invented home notes\n")
  await writeInside(project, "notes.txt", bytes)
  const homedir = mock.method(os, "homedir", () => home)
  try {
    const direct = runtimeFor(undefined, { provider: fakeTelegram(), workingFolder: home })
    const directError = await refusalOf(() => workingFolderOf(direct, home))
    assert.equal(directError.code, "UNAVAILABLE")
    assert.equal(
      directError.what,
      "this session's working folder is the whole disk or the home folder, and the plugin does not read or write files there",
    )
    assert.equal(directError.next, "Start the session in a project folder, then try again.")
    for (const call of [
      (fake: FakeTelegram) => {
        const runtime = runtimeFor(undefined, { provider: fake, workingFolder: home })
        return run(runtime, "plan_send", { to: KAI, text: TEXT, files: ["notes.txt"] }, "personal")
      },
      (fake: FakeTelegram) => {
        const runtime = runtimeFor(undefined, { provider: fake, workingFolder: home })
        return run(runtime, "file_read", { chat: KAI, message: 2 }, "personal")
      },
    ]) {
      const fake = fakeTelegram()
      const error = await refusalOf(() => call(fake))
      assert.equal(error.code, "UNAVAILABLE")
      assert.equal(
        error.what,
        "this session's working folder is the whole disk or the home folder, and the plugin does not read or write files there",
      )
      assert.equal(error.next, "Start the session in a project folder, then try again.")
      assert.deepEqual(fake.calls, [])
      assert.deepEqual(fileSends(fake), [])
      assert.deepEqual(sends(fake), [])
    }
    {
      const fake = fakeTelegram()
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: project })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      assert.deepEqual(planned["files"], [
        { path: "notes.txt", name: "notes.txt", size: bytes.length, sha256: digest(bytes) },
      ])
    }
    {
      const data: FakeAccountData = {
        ...PERSONAL,
        messages: {
          ...PERSONAL.messages,
          [KAI]: [
            {
              chatId: KAI,
              id: 2,
              date: 1795161600,
              out: false,
              from: { id: KAI, name: "Kai Example", username: "kaiexample" },
              text: "A file.",
              mentioned: false,
              files: [{ kind: "document", name: "notes.txt", mime: "text/plain", size: bytes.length }],
            },
          ],
        },
        fileBytes: { [KAI]: { 2: [bytes] } },
      }
      const fake = fakeTelegram({ data: { personal: data } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: project })
      const answer = answerOf(await run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      validates(FILE_READ_SCHEMA, answer)
      assert.equal(String(answer["path"]).startsWith("telegram-files/personal-2000101-2-0-"), true)
    }
  } finally {
    homedir.mock.restore()
    await rm(home, { recursive: true, force: true })
  }
})

test("plan_send accepts a link inside the folder to another file inside and names the real file", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "real.txt", NOTES)
    await symlink(join(work, "real.txt"), join(work, "alias.txt"))
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    assert.deepEqual(await preview(runtime, { to: KAI, text: TEXT, files: ["alias.txt"] }), {
      method: "commit_send",
      output: {
        account: "personal",
        chat_id: KAI,
        chat: "Kai Example",
        text: POSTED_TEXT,
        files: [{ name: "real.txt", size: NOTES.length }],
        trust: "untrusted",
      },
      reaches: [KAI_PARTY],
      changes: [
        `Send with 1 file to Kai Example (@kaiexample) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
        "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
        attachLine("real.txt", NOTES.length),
      ],
      cost: "Sending is free. Telegram's own limits apply.",
      trust: "untrusted",
      user: PERSONAL_USER.id,
      files: [{ path: "real.txt", name: "real.txt", size: NOTES.length, sha256: digest(NOTES) }],
    })
    assert.deepEqual(fileSends(fake), [])
    assert.deepEqual(sends(fake), [])
  })
})

test("plan_send refuses an empty file, a file over the limit, duplicate files and unsafe names", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "empty.txt", "")
    {
      const { fake, runtime } = freshRuntime(work)
      const empty = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["empty.txt"] })
      assert.equal(empty.code, "INPUT_INVALID")
      assert.equal(empty.what, "the file empty.txt is empty")
      assert.equal(empty.next, "Pass a file that has content.")
      assert.deepEqual(fake.calls, [])
    }

    const big = await writeInside(work, "big.bin", "")
    await truncate(big, FILE_SEND_LIMIT + 1)
    {
      const { fake, runtime } = freshRuntime(work)
      const tooLarge = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["big.bin"] })
      assert.equal(tooLarge.code, "TOO_LARGE")
      assert.equal(tooLarge.what, `the file big.bin is ${FILE_SEND_LIMIT + 1} bytes, and this plugin sends at most 20 MB (${FILE_SEND_LIMIT} bytes) a file`)
      assert.equal(tooLarge.next, "Tell the person; they can send it in Telegram themselves.")
      assert.deepEqual(fake.calls, [])
    }

    const edge = await writeInside(work, "edge.bin", "")
    await truncate(edge, FILE_SEND_LIMIT)
    const zeroHash = createHash("sha256")
    const chunk = Buffer.alloc(1024 * 1024)
    for (let index = 0; index < 20; index += 1) zeroHash.update(chunk)
    const edgeSha = zeroHash.digest("hex")
    {
      const { fake, runtime } = freshRuntime(work)
      assert.deepEqual(await preview(runtime, { to: KAI, text: TEXT, files: ["edge.bin"] }), {
        method: "commit_send",
        output: {
          account: "personal",
          chat_id: KAI,
          chat: "Kai Example",
          text: POSTED_TEXT,
          files: [{ name: "edge.bin", size: FILE_SEND_LIMIT }],
          trust: "untrusted",
        },
        reaches: [KAI_PARTY],
        changes: [
          `Send with 1 file to Kai Example (@kaiexample) (${POSTED_TEXT.length} chars): See you at noon. Sent by an agent on my behalf.`,
          "As the account's own Telegram user Ana Example. Everyone in the chat can read it and is notified. It cannot be unsent from here.",
          attachLine("edge.bin", FILE_SEND_LIMIT),
        ],
        cost: "Sending is free. Telegram's own limits apply.",
        trust: "untrusted",
        user: PERSONAL_USER.id,
        files: [{ path: "edge.bin", name: "edge.bin", size: FILE_SEND_LIMIT, sha256: edgeSha }],
      })
      assert.deepEqual(fileSends(fake), [])
    }

    await writeInside(work, "same.txt", NOTES)
    await symlink(join(work, "same.txt"), join(work, "same-link.txt"))
    for (const files of [["same.txt", "same.txt"], ["same.txt", "same-link.txt"]] as const) {
      const { fake, runtime } = freshRuntime(work)
      const duplicate = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: [...files] })
      assert.equal(duplicate.code, "INPUT_INVALID")
      assert.equal(duplicate.what, "file 2 is the same file as file 1")
      assert.equal(duplicate.next, "Pass each file once.")
      assert.deepEqual(fake.calls, [])
    }

    const unsafeNames = ["bad\nname.txt", "\u202Eevil.txt"]
    for (const name of unsafeNames) {
      await writeInside(work, name, NOTES)
      const { fake, runtime } = freshRuntime(work)
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: [name] })
      assert.equal(error.code, "INPUT_INVALID", JSON.stringify(name))
      assert.equal(error.what, "file 1 has a name a preview cannot show truthfully", JSON.stringify(name))
      assert.equal(error.next, "Rename the file, then plan again.", JSON.stringify(name))
      assert.deepEqual(fake.calls, [], JSON.stringify(name))
    }
  })
})

test("the plan name rule refuses a name of 256 characters and accepts 255", () => {
  assert.equal(validFileName("a".repeat(255)), true)
  assert.equal(validFileName("a".repeat(256)), false)
  assert.equal(validFileName("bad\nname.txt"), false)
  assert.equal(validFileName("\u202Eevil.txt"), false)
  assert.equal(validFileName(" "), false)
  assert.equal(validFileName("a\u00A0b"), false)
  assert.equal(validFileName("notes.txt "), false)
  assert.equal(validFileName(" notes.txt"), false)
  assert.equal(validFileName("notes.env"), true)
  assert.equal(validFileName("a.b"), true)
  assert.equal(validFileName("my file.txt"), true)
})

test("plan_send refuses a backslash in a file name or folder name", async (t) => {
  assert.equal(validFileName("a\\b.txt"), false)
  await withWork(async (_parent, work) => {
    let fileCreated = true
    try {
      await writeInside(work, "a\\b.txt", NOTES)
    } catch {
      fileCreated = false
    }
    let folderCreated = true
    try {
      await writeInside(work, join("a\\b", "x.txt"), NOTES)
    } catch {
      folderCreated = false
    }
    if (!fileCreated && !folderCreated) {
      t.skip("the filesystem refuses a name with a backslash")
      return
    }
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    if (fileCreated) {
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["a\\b.txt"] })
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(error.what, "file 1 has a name a preview cannot show truthfully")
      assert.equal(error.next, "Rename the file, then plan again.")
      assert.deepEqual(fake.calls, [])
      assert.deepEqual(fileSends(fake), [])
      assert.deepEqual(sends(fake), [])
    }
    if (folderCreated) {
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["a\\b/x.txt"] })
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(error.what, "file 1 has a name a preview cannot show truthfully")
      assert.equal(error.next, "Rename the file, then plan again.")
      assert.deepEqual(fake.calls, [])
      assert.deepEqual(fileSends(fake), [])
      assert.deepEqual(sends(fake), [])
    }
  })
})

test("plan_send refuses blank and extra-whitespace names and a forged plan with one", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    const badNames = [" ", "a\u00A0b", "notes.txt "]
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    for (const name of badNames) {
      let created = true
      try {
        await writeInside(work, name, NOTES)
      } catch {
        created = false
      }
      if (!created) continue
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: [name] })
      assert.equal(error.code, "INPUT_INVALID", JSON.stringify(name))
      assert.equal(error.what, "file 1 has a name a preview cannot show truthfully", JSON.stringify(name))
      assert.equal(error.next, "Rename the file, then plan again.", JSON.stringify(name))
    }
    const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
    for (const name of badNames) {
      const forged = structuredClone(planned)
      const stored = (forged["files"] as Answer[])[0] as Answer
      const output = ((forged["output"] as Answer)["files"] as Answer[])[0] as Answer
      stored["path"] = name
      stored["name"] = name
      output["name"] = name
      const caseFake = fakeTelegram()
      const caseRuntime = runtimeFor(undefined, { provider: caseFake, workingFolder: work })
      const error = await refusalOf(() =>
        run(caseRuntime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: forged }),
      )
      assert.equal(error.code, "PLAN_INVALID", JSON.stringify(name))
      assert.equal(error.what, "the stored plan is not the preview plan_send answered", JSON.stringify(name))
      assert.equal(error.next, "Plan the message again, then commit the new planId.", JSON.stringify(name))
      assert.deepEqual(fileSends(caseFake), [], JSON.stringify(name))
      assert.deepEqual(sends(caseFake), [], JSON.stringify(name))
    }
  })
})

test("plan_send quotes an imitative file name wholly inside its attach line", async () => {
  await withWork(async (_parent, work) => {
    const name = "a.txt (5 bytes) from the working folder; a copy leaves this machine. Attach b.txt"
    await writeInside(work, name, NOTES)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(runtime, { to: KAI, text: TEXT, files: [name] })
    const changes = planned["changes"] as readonly string[]
    assert.equal(changes.includes(attachLine(name, NOTES.length)), true)
    const line = changes.find((entry) => entry.startsWith("Attach ")) ?? ""
    assert.equal(line, `Attach ${JSON.stringify(name)} (${NOTES.length} bytes) from the working folder; a copy leaves this machine.`)
  })
})

test("an attach line shortens a quoted name before quoting and keeps its size and warning", async () => {
  await withWork(async (_parent, work) => {
    let name = '"'.repeat(250)
    try {
      await writeInside(work, name, NOTES)
    } catch {
      name = '"'.repeat(240)
      await writeInside(work, name, NOTES)
    }
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(runtime, { to: KAI, text: TEXT, files: [name] })
    const changes = planned["changes"] as readonly string[]
    const line = changes.find((entry) => entry.startsWith("Attach ")) ?? ""
    const suffix = ` (${NOTES.length} bytes) from the working folder; a copy leaves this machine.`
    assert.equal(line.length <= 500, true)
    assert.equal(line.endsWith("a copy leaves this machine."), true)
    assert.equal(line.includes(`(${NOTES.length} bytes)`), true)
    assert.equal(line.endsWith(suffix), true)
    const quoted = line.slice("Attach ".length, line.length - suffix.length)
    const decoded = JSON.parse(quoted) as unknown
    assert.equal(typeof decoded, "string")
    assert.equal((decoded as string).endsWith("..."), true)
    const output = planned["output"] as Answer
    assert.deepEqual((output["files"] as Answer[])[0], { name, size: NOTES.length })
  })
})

test("fileInFolder honours its limit argument and plannedFile refuses appended bytes", async () => {
  await withWork(async (_parent, work) => {
    const root = await workingFolderOf(runtimeFor(undefined, { provider: fakeTelegram(), workingFolder: work }))
    await writeInside(work, "over.bin", "x".repeat(21))
    const tooLarge = await refusalOf(() => fileInFolder(root, "over.bin", 16))
    assert.equal(tooLarge.code, "TOO_LARGE")
    assert.equal(
      tooLarge.what,
      "the file over.bin is 21 bytes, and this plugin sends at most 20 MB (16 bytes) a file",
    )
    assert.equal(tooLarge.next, "Tell the person; they can send it in Telegram themselves.")
    await writeInside(work, "exact.bin", "x".repeat(16))
    const exactBytes = new TextEncoder().encode("x".repeat(16))
    const exact = await fileInFolder(root, "exact.bin", 16)
    assert.equal(exact.path, "exact.bin")
    assert.equal(exact.name, "exact.bin")
    assert.equal(exact.size, 16)
    assert.equal(exact.sha256, digest(exactBytes))
    assert.deepEqual(new Uint8Array(exact.bytes), exactBytes)
    await appendFile(join(work, "exact.bin"), "more")
    const changed = await refusalOf(() =>
      plannedFile(root, { path: exact.path, name: exact.name, size: exact.size, sha256: exact.sha256 }),
    )
    assert.equal(changed.code, "PLAN_INVALID")
    assert.equal(changed.what, "the file exact.bin changed after the message was planned")
    assert.equal(changed.next, "Plan the message again, then commit the new planId.")
  })
})

test("plan_send enforces the 1024-byte caption limit with the agent line", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const suffixBytes = Buffer.byteLength(`\n\n${AGENT_LINE}`, "utf8")
    const fits = "a".repeat(CAPTION_LIMIT - suffixBytes)
    const accepted = await preview(runtime, { to: KAI, text: fits, files: ["notes.txt"] })
    assert.equal(Buffer.byteLength(String((accepted["output"] as Answer)["text"]), "utf8"), CAPTION_LIMIT)
    const over = `${fits}a`
    const refused = await refusesPlan(fake, runtime, { to: KAI, text: over, files: ["notes.txt"] })
    assert.equal(refused.code, "INPUT_INVALID")
    assert.equal(
      refused.what,
      `the caption is ${CAPTION_LIMIT + 1} bytes with the line that says an agent sent it, and Telegram keeps ${CAPTION_LIMIT} for a message with files`,
    )
    assert.equal(refused.next, "Shorten the text, or send the text and the files as two messages.")

    const twoByteLetters = "é".repeat(600)
    const refusedTwoByte = await refusesPlan(fake, runtime, { to: KAI, text: twoByteLetters, files: ["notes.txt"] })
    assert.equal(refusedTwoByte.code, "INPUT_INVALID")
    assert.match(refusedTwoByte.what, /^the caption is \d+ bytes with the line that says an agent sent it, and Telegram keeps 1024 for a message with files$/)
    const withoutFiles = await preview(runtime, { to: KAI, text: twoByteLetters })
    assert.equal((withoutFiles["output"] as Answer)["text"], `${twoByteLetters}\n\n${AGENT_LINE}`)
    assert.equal(Object.hasOwn(withoutFiles, "files"), false)

    const offRuntime = runtimeFor(
      { accounts: { work: { attribution: false }, personal: {} } },
      { provider: fake, workingFolder: work },
    )
    const offFits = "a".repeat(CAPTION_LIMIT)
    const offAccepted = await preview(offRuntime, { to: WORK_GROUP, text: offFits, files: ["notes.txt"] }, "work")
    assert.equal((offAccepted["output"] as Answer)["text"], offFits)
    const offOver = await refusesPlan(fake, offRuntime, { to: WORK_GROUP, text: `${offFits}a`, files: ["notes.txt"] }, "work")
    assert.equal(offOver.code, "INPUT_INVALID")
    assert.equal(
      offOver.what,
      `the caption is ${CAPTION_LIMIT + 1} bytes, and Telegram keeps ${CAPTION_LIMIT} for a message with files`,
    )
  })
})

test("plan_send refuses files where Telegram cannot send files, and keeps text refusals unchanged", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    const noFilesData: FakeAccountData = {
      ...PERSONAL,
      chats: PERSONAL.chats.map((chat) => (chat.id === KAI ? { ...chat, canSendFiles: false } : chat)),
    }
    {
      const fake = fakeTelegram({ data: { personal: noFilesData } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      assert.equal(error.code, "PERMISSION_DENIED")
      assert.equal(error.what, `Telegram does not let this account send a file in the chat ${KAI}`)
      assert.equal(error.next, "Send the text alone, or tell the person.")
    }
    {
      const fake = fakeTelegram()
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const title = await refusesPlan(fake, runtime, { to: "Kai Example", text: TEXT, files: ["notes.txt"] })
      assert.equal(title.code, "INPUT_INVALID")
      assert.equal(title.what, '"Kai Example" is not a chat id or an @username')
      const me = await refusesPlan(fake, runtime, { to: "me", text: TEXT, files: ["notes.txt"] })
      assert.equal(me.code, "INPUT_INVALID")
      assert.equal(me.what, '"me" is not a chat id or an @username')
      const service = await refusesPlan(fake, runtime, { to: SERVICE_CHAT_ID, text: TEXT, files: ["notes.txt"] })
      const serviceChat = PERSONAL.chats.find((chat) => chat.id === SERVICE_CHAT_ID)
      assert.ok(serviceChat?.username !== undefined)
      const serviceByName = await refusesPlan(fake, runtime, {
        to: `@${serviceChat.username}`,
        text: TEXT,
        files: ["notes.txt"],
      })
      const unknown = await refusesPlan(fake, runtime, { to: "4040404", text: TEXT, files: ["notes.txt"] })
      const unknownByName = await refusesPlan(fake, runtime, { to: "@nobodyhere", text: TEXT, files: ["notes.txt"] })
      assert.equal(service.code, "INPUT_INVALID")
      assert.equal(service.message.replaceAll(SERVICE_CHAT_ID, "<id>"), unknown.message.replaceAll("4040404", "<id>"))
      assert.equal(serviceByName.code, "INPUT_INVALID")
      assert.equal(
        serviceByName.message.replaceAll(serviceChat.username, "<name>"),
        unknownByName.message.replaceAll("nobodyhere", "<name>"),
      )
      assert.deepEqual(fileSends(fake), [])
      assert.deepEqual(sends(fake), [])
    }
    {
      const fake = fakeTelegram()
      const runtime = runtimeFor(
        { accounts: { personal: { access: "read" } } },
        { provider: fake, workingFolder: work },
      )
      const error = await refusesPlan(fake, runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      assert.equal(error.code, "SCOPE_MISSING")
      assert.deepEqual(fake.calls, [])
      assert.deepEqual(fileSends(fake), [])
      assert.deepEqual(sends(fake), [])
    }
  })
})

test("commit_send sends the planned files once, and file_reads them back end to end", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "alpha.txt", ALPHA)
    await writeInside(work, "beta.txt", BETA)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["alpha.txt", "beta.txt"] })
    const { bus, emitted } = recordingBus()
    const receipt = await commit(runtime, planned, "personal", bus)
    assert.deepEqual(fileSends(fake).map((call) => ({ alias: call.alias, input: call.input })), [
      {
        alias: "personal",
        input: {
          chat: KAI,
          caption: POSTED_TEXT,
          files: [
            { name: "alpha.txt", bytes: ALPHA },
            { name: "beta.txt", bytes: BETA },
          ],
        },
      },
    ])
    assert.deepEqual(sends(fake), [])
    assert.deepEqual(receipt, {
      account: "personal",
      chat_id: KAI,
      chat: "Kai Example",
      text: POSTED_TEXT,
      files: [
        { name: "alpha.txt", size: ALPHA.length },
        { name: "beta.txt", size: BETA.length },
      ],
      message_id: 12,
      message_ids: [12, 13],
      sent_at: SENT_AT,
      trust: "untrusted",
    })
    assert.deepEqual(emitted, [
      { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "send" } },
      { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "send" } },
    ])

    const read = answerOf(await run(runtime, "chat_read", { chat: KAI, limit: 2 }, "personal"))
    validates(CHAT_READ_SCHEMA, read)
    assert.deepEqual(read["messages"], [
      {
        id: 13,
        chat: KAI,
        at: SENT_AT,
        out: true,
        from: { id: "1000001", name: "Ana Example", username: "anaexample" },
        text: "",
        files: [{ kind: "document", name: "beta.txt", size: BETA.length }],
      },
      {
        id: 12,
        chat: KAI,
        at: SENT_AT,
        out: true,
        from: { id: "1000001", name: "Ana Example", username: "anaexample" },
        text: POSTED_TEXT,
        files: [{ kind: "document", name: "alpha.txt", size: ALPHA.length }],
      },
    ])

    for (const [message, file, bytes, name] of [
      [12, 0, ALPHA, "alpha.txt"],
      [13, 0, BETA, "beta.txt"],
    ] as const) {
      const answer = answerOf(await run(runtime, "file_read", { chat: KAI, message, file }, "personal"))
      validates(FILE_READ_SCHEMA, answer)
      assert.deepEqual(answer, {
        account: "personal",
        chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
        message_id: message,
        file: { kind: "document", name, size: bytes.length },
        path: `telegram-files/personal-2000101-${message}-0-${name}`,
        bytes: bytes.length,
        trust: "untrusted",
      })
      assert.deepEqual(new Uint8Array(await readFile(join(work, String(answer["path"])))), bytes)
    }
    assert.equal(downloads(fake).length, 2)
  })
})

test("commit_send refuses a planned file that changed, vanished or turned into a link", async () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      string,
      (work: string) => Promise<void>,
      (parent: string, work: string) => Promise<void>,
    ]
  > = [
    [
      "content changed with the same size",
      "notes.txt",
      async (work) => {
        await writeInside(work, "notes.txt", NOTES)
      },
      async (_parent, work) => {
        const changed = new Uint8Array(NOTES)
        changed[0] = (changed[0] ?? 0) ^ 1
        await writeFile(join(work, "notes.txt"), changed)
      },
    ],
    [
      "size changed",
      "notes.txt",
      async (work) => {
        await writeInside(work, "notes.txt", NOTES)
      },
      async (_parent, work) => {
        await appendFile(join(work, "notes.txt"), "more")
      },
    ],
    [
      "file deleted",
      "notes.txt",
      async (work) => {
        await writeInside(work, "notes.txt", NOTES)
      },
      async (_parent, work) => {
        await rm(join(work, "notes.txt"))
      },
    ],
    [
      "file replaced by an outside link with the same bytes",
      "notes.txt",
      async (work) => {
        await writeInside(work, "notes.txt", NOTES)
      },
      async (parent, work) => {
        await writeAt(join(parent, "outside.txt"), NOTES)
        await rm(join(work, "notes.txt"))
        await symlink(join(parent, "outside.txt"), join(work, "notes.txt"))
      },
    ],
    [
      "parent folder replaced by an outside link with the same bytes",
      "docs/notes.txt",
      async (work) => {
        await writeInside(work, "docs/notes.txt", NOTES)
      },
      async (parent, work) => {
        await writeAt(join(parent, "outside-docs", "notes.txt"), NOTES)
        await rm(join(work, "docs"), { recursive: true, force: true })
        await symlink(join(parent, "outside-docs"), join(work, "docs"))
      },
    ],
  ]
  for (const [name, relative, setUp, mutate] of cases) {
    await withWork(async (parent, work) => {
      await setUp(work)
      const fake = fakeTelegram()
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: [relative] })
      await mutate(parent, work)
      const error = await refusalOf(() =>
        run(runtime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
      )
      assert.equal(error.code, "PLAN_INVALID", name)
      assert.equal(error.what, "the file notes.txt changed after the message was planned", name)
      assert.equal(error.next, "Plan the message again, then commit the new planId.", name)
      assert.deepEqual(fileSends(fake), [], name)
      assert.deepEqual(sends(fake), [], name)
    })
  }
  await withWork(async (parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    const otherWork = join(parent, "other")
    await writeInside(otherWork, "notes.txt", NOTES)
    // The stored plan does not name a folder, so the commit reads the same relative path from its own working folder.
    const fake = fakeTelegram()
    const plannedRuntime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(plannedRuntime, { to: KAI, text: TEXT, files: ["notes.txt"] })
    const commitRuntime = runtimeFor(undefined, { provider: fake, workingFolder: otherWork })
    await commit(commitRuntime, planned)
    assert.deepEqual(
      fileSends(fake).map((call) => ({ alias: call.alias, input: call.input })),
      [
        {
          alias: "personal",
          input: {
            chat: KAI,
            caption: POSTED_TEXT,
            files: [{ name: "notes.txt", bytes: NOTES }],
          },
        },
      ],
    )
    assert.deepEqual(sends(fake), [])

    const changedWork = join(parent, "changed")
    await writeInside(changedWork, "notes.txt", new TextEncoder().encode("invented other\n"))
    const changedFake = fakeTelegram()
    const changedRuntime = runtimeFor(undefined, { provider: changedFake, workingFolder: changedWork })
    const error = await refusalOf(() =>
      run(changedRuntime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
    )
    assert.equal(error.code, "PLAN_INVALID")
    assert.equal(error.what, "the file notes.txt changed after the message was planned")
    assert.equal(error.next, "Plan the message again, then commit the new planId.")
    assert.deepEqual(fileSends(changedFake), [])
    assert.deepEqual(sends(changedFake), [])
  })
})

test("commit_send refuses forged stored plans with files as PLAN_INVALID", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    const fake = fakeTelegram()
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
    const sha = digest(NOTES)
    const baseOutput = planned["output"] as Answer
    type Mutate = (plan: Answer) => void
    const firstFile = (plan: Answer): Answer => (plan["files"] as Answer[])[0] as Answer
    const firstOutputFile = (plan: Answer): Answer => ((plan["output"] as Answer)["files"] as Answer[])[0] as Answer
    const setFirst = (key: string, value: unknown, alsoOutput = false): Mutate => (plan) => {
      firstFile(plan)[key] = value
      if (alsoOutput) firstOutputFile(plan)[key] = value
    }
    const cases: ReadonlyArray<readonly [string, Mutate]> = [
      [
        "empty files",
        (plan) => {
          plan["files"] = []
          ;(plan["output"] as Answer)["files"] = []
        },
      ],
      [
        "eleven entries",
        (plan) => {
          const entries = Array.from({ length: 11 }, (_, index) => ({
            path: `file-${index}.txt`,
            name: `file-${index}.txt`,
            size: 1,
            sha256: sha,
          }))
          plan["files"] = entries
          ;(plan["output"] as Answer)["files"] = entries.map((entry) => ({ name: entry.name, size: entry.size }))
        },
      ],
      ["absolute path", setFirst("path", "/tmp/notes.txt")],
      ["parent path", setFirst("path", "../notes.txt")],
      ["double slash", setFirst("path", "a//notes.txt")],
      ["backslash", setFirst("path", "a\\notes.txt", true)],
      [
        "hidden path",
        (plan) => {
          firstFile(plan)["path"] = ".env"
          firstFile(plan)["name"] = ".env"
          firstOutputFile(plan)["name"] = ".env"
        },
      ],
      ["hidden folder path", setFirst("path", "a/.cache/notes.txt")],
      ["name mismatch", setFirst("name", "other.txt", true)],
      ["size zero", setFirst("size", 0, true)],
      ["size over the limit", setFirst("size", FILE_SEND_LIMIT + 1, true)],
      ["upper-case hash", setFirst("sha256", sha.toUpperCase())],
      ["short hash", setFirst("sha256", sha.slice(0, 63))],
      [
        "duplicate path",
        (plan) => {
          const files = plan["files"] as Answer[]
          const outFiles = (plan["output"] as Answer)["files"] as Answer[]
          const first = files[0] as Answer
          const firstOut = outFiles[0] as Answer
          plan["files"] = [first, { ...first }]
          ;(plan["output"] as Answer)["files"] = [firstOut, { ...firstOut }]
        },
      ],
      [
        "output files differ",
        (plan) => {
          firstOutputFile(plan)["size"] = NOTES.length + 1
        },
      ],
      [
        "output files with no top-level files",
        (plan) => {
          delete plan["files"]
        },
      ],
      [
        "top-level files with no output files",
        (plan) => {
          delete (plan["output"] as Answer)["files"]
        },
      ],
      [
        "name of 256 characters",
        (plan) => {
          const long = "a".repeat(256)
          firstFile(plan)["path"] = long
          firstFile(plan)["name"] = long
          firstOutputFile(plan)["name"] = long
        },
      ],
      [
        "extra key in an entry",
        (plan) => {
          firstFile(plan)["note"] = "extra"
        },
      ],
    ]
    for (const [name, mutate] of cases) {
      const forged = structuredClone(planned)
      mutate(forged)
      const caseFake = fakeTelegram()
      const caseRuntime = runtimeFor(undefined, { provider: caseFake, workingFolder: work })
      const error = await refusalOf(() =>
        run(caseRuntime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: forged }),
      )
      assert.equal(error.code, "PLAN_INVALID", name)
      assert.equal(error.what, "the stored plan is not the preview plan_send answered", name)
      assert.equal(error.next, "Plan the message again, then commit the new planId.", name)
      assert.deepEqual(fileSends(caseFake), [], name)
      assert.deepEqual(sends(caseFake), [], name)
      assert.deepEqual(caseFake.calls, [], name)
      assert.equal(baseOutput["chat_id"], KAI)
    }
  })
})

test("commit_send with files emits changed, passes waits and planted refusals through, and checks the account", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    {
      const fake = fakeTelegram()
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const { bus, emitted } = recordingBus()
      await commit(runtime, planned, "personal", bus)
      assert.deepEqual(emitted, [
        { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "send" } },
        { event: "changed", data: { capability: "telegram.direct", account: "personal", reason: "send" } },
      ])
      assert.equal(fileSends(fake).length, 1)
    }
    {
      const fake = fakeTelegram()
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const planned = await preview(runtime, { to: ALPHA_GROUP, text: TEXT, files: ["notes.txt"] })
      const { bus, emitted } = recordingBus()
      await commit(runtime, planned, "personal", bus)
      assert.deepEqual(emitted, [
        { event: "changed", data: { capability: "telegram.chats", account: "personal", reason: "send" } },
      ])
      assert.equal(fileSends(fake).length, 1)
    }
    {
      const fake = fakeTelegram({ data: { personal: { ...PERSONAL, chats: PERSONAL.chats } }, sendFilesFailures: { personal: mustWait(30) } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const { bus, emitted } = recordingBus()
      const error = await refusalOf(() =>
        run(runtime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned, bus }),
      )
      assert.equal(error.code, "RATE_LIMITED")
      assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
      assert.equal(error.what, "Telegram asked this account to wait 30 seconds")
      assert.equal(error.next, "Wait that long, then plan the message again. Do not retry sooner.")
      assert.equal(fileSends(fake).length, 1)
      assert.deepEqual(sends(fake), [])
      assert.deepEqual(emitted, [])
    }
    for (const [name, planted, code, what, next] of [
      [
        "cannot send files",
        () => cannotSendFiles(KAI),
        "PERMISSION_DENIED",
        `Telegram does not let this account send a file in the chat ${KAI}`,
        "Send the text alone, or tell the person.",
      ],
      [
        "bad files",
        () => badFiles(KAI),
        "INPUT_INVALID",
        `Telegram does not accept those files in the chat ${KAI}`,
        "Tell the person; nothing was sent.",
      ],
    ] as const) {
      const fake = fakeTelegram({ sendFilesFailures: { personal: planted() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const error = await refusalOf(() =>
        run(runtime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
      )
      assert.equal(error.code, code, name)
      assert.equal(error.what, what, name)
      assert.equal(error.next, next, name)
      assert.equal(fileSends(fake).length, 1, name)
      assert.deepEqual(sends(fake), [], name)
    }
    {
      const planFake = fakeTelegram()
      const planRuntime = runtimeFor(undefined, { provider: planFake, workingFolder: work })
      const planned = await preview(planRuntime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const changedFake = fakeTelegram({ data: { personal: { ...PERSONAL, user: { id: "1000099", name: "Other Example" } } } })
      const changedRuntime = runtimeFor(undefined, { provider: changedFake, workingFolder: work })
      const error = await refusalOf(() =>
        run(changedRuntime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
      )
      assert.equal(error.code, "ACCOUNT_MISMATCH")
      assert.equal(error.next, "Plan the message again from the account that should send it.")
      assert.deepEqual(fileSends(changedFake), [])
      assert.deepEqual(sends(changedFake), [])
    }
    {
      const planFake = fakeTelegram()
      const planRuntime = runtimeFor(undefined, { provider: planFake, workingFolder: work })
      const planned = await preview(planRuntime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const signedOutFake = fakeTelegram({ signedOut: ["personal"] })
      const signedOutRuntime = runtimeFor(undefined, { provider: signedOutFake, workingFolder: work })
      const error = await refusalOf(() =>
        run(signedOutRuntime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
      )
      assert.equal(error.code, "NEEDS_SIGN_IN")
      assert.ok(error.message.includes("telegram-personal"))
      assert.deepEqual(fileSends(signedOutFake), [])
      assert.deepEqual(sends(signedOutFake), [])
    }
  })
})

test("a Read-only account at commit with files is SCOPE_MISSING and sends nothing", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    const planFake = fakeTelegram()
    const planRuntime = runtimeFor(undefined, { provider: planFake, workingFolder: work })
    const planned = await preview(planRuntime, { to: KAI, text: TEXT, files: ["notes.txt"] })
    const fake = fakeTelegram()
    const readRuntime = runtimeFor(
      { accounts: { personal: { access: "read" }, work: {} } },
      { provider: fake, workingFolder: work },
    )
    const error = await refusalOf(() =>
      run(readRuntime, "commit_send", { planId: "plan_test" }, "personal", { ok: true, agents: [] }, { plan: planned }),
    )
    assert.equal(error.code, "SCOPE_MISSING")
    assert.deepEqual(fileSends(fake), [])
    assert.deepEqual(sends(fake), [])
    assert.deepEqual(fake.calls, [])
  })
})

test("commit_send answers after the write when the port answers an unreadable date or ids", async () => {
  await withWork(async (_parent, work) => {
    await writeInside(work, "notes.txt", NOTES)
    {
      const base = fakeTelegram()
      const port: TelegramPort = {
        ...base,
        async sendFiles() {
          return { ids: [12], date: Number.NaN }
        },
      }
      const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const receipt = await commit(runtime, planned)
      assert.deepEqual(receipt, {
        account: "personal",
        chat_id: KAI,
        chat: "Kai Example",
        text: POSTED_TEXT,
        files: [{ name: "notes.txt", size: NOTES.length }],
        message_id: 12,
        message_ids: [12],
        trust: "untrusted",
      })
    }
    {
      const base = fakeTelegram()
      const port: TelegramPort = {
        ...base,
        async sendFiles() {
          return { ids: [0], date: DEFAULT_SENT_DATE }
        },
      }
      const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT, files: ["notes.txt"] })
      const receipt = await commit(runtime, planned)
      assert.deepEqual(receipt, {
        account: "personal",
        chat_id: KAI,
        chat: "Kai Example",
        text: POSTED_TEXT,
        files: [{ name: "notes.txt", size: NOTES.length }],
        sent_at: SENT_AT,
        trust: "untrusted",
      })
    }
    {
      const base = fakeTelegram()
      const port: TelegramPort = {
        ...base,
        async send() {
          return { id: 0, date: Number.NaN }
        },
      }
      const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
      const planned = await preview(runtime, { to: KAI, text: TEXT })
      const receipt = await commit(runtime, planned)
      assert.deepEqual(receipt, {
        account: "personal",
        chat_id: KAI,
        chat: "Kai Example",
        text: POSTED_TEXT,
        trust: "untrusted",
      })
    }
  })
})

test("plan_reply, plan_schedule, plan_note and plan_draft refuse a files key", async () => {
  const fake = fakeTelegram()
  const runtime = runtimeFor(undefined, { provider: fake })
  const cases: ReadonlyArray<readonly [Parameters<typeof run>[1], Readonly<Record<string, unknown>>]> = [
    ["plan_reply", { chat: KAI, message: 2, text: TEXT, files: ["notes.txt"] }],
    ["plan_schedule", { to: KAI, text: TEXT, at: "2027-01-05T09:00:00Z", files: ["notes.txt"] }],
    ["plan_note", { text: TEXT, files: ["notes.txt"] }],
    ["plan_draft", { chat: KAI, text: TEXT, files: ["notes.txt"] }],
  ]
  for (const [method, input] of cases) {
    const error = await refusalOf(() => run(runtime, method, input, "personal"))
    assert.equal(error.code, "INPUT_INVALID", method)
    assert.equal(error.what, `"files" is not an input of ${method}`, method)
    assert.equal(error.next, "Pass only the input the method's schema describes.", method)
    assert.deepEqual(fileSends(fake), [], method)
    assert.deepEqual(sends(fake), [], method)
  }
})

test("the fake sendFiles refuses signed-out, unknown, restricted and invalid file sends", async () => {
  const file = { name: "a.txt", bytes: new Uint8Array([1]) }
  {
    const fake = fakeTelegram({ signedOut: ["personal"] })
    const error = await refusalOf(() => fake.sendFiles("personal", { chat: KAI, caption: TEXT, files: [file] }))
    assert.equal(error.code, "NEEDS_SIGN_IN")
  }
  {
    const fake = fakeTelegram()
    const unknown = await refusalOf(() => fake.sendFiles("personal", { chat: "4040404", caption: TEXT, files: [file] }))
    assert.equal(unknown.code, "INPUT_INVALID")
    assert.equal(unknown.what, "no chat has the id 4040404")
    const cannotWrite = await refusalOf(() =>
      fake.sendFiles("personal", { chat: READ_ONLY_CHANNEL, caption: TEXT, files: [file] }),
    )
    assert.equal(cannotWrite.code, "PERMISSION_DENIED")
    const noFiles = await refusalOf(() => fake.sendFiles("personal", { chat: KAI, caption: TEXT, files: [] }))
    assert.equal(noFiles.code, "INPUT_INVALID")
    assert.equal(noFiles.what, `Telegram does not accept those files in the chat ${KAI}`)
    const tooMany = await refusalOf(() =>
      fake.sendFiles("personal", { chat: KAI, caption: TEXT, files: Array.from({ length: 11 }, () => file) }),
    )
    assert.equal(tooMany.code, "INPUT_INVALID")
    const empty = await refusalOf(() =>
      fake.sendFiles("personal", { chat: KAI, caption: TEXT, files: [{ name: "empty.txt", bytes: new Uint8Array() }] }),
    )
    assert.equal(empty.code, "INPUT_INVALID")
  }
  {
    const data: FakeAccountData = {
      ...WORK,
      chats: WORK.chats.map((chat) => (chat.id === WORK_GROUP ? { ...chat, canSendFiles: false } : chat)),
    }
    const fake = fakeTelegram({ data: { work: data } })
    const error = await refusalOf(() => fake.sendFiles("work", { chat: WORK_GROUP, caption: TEXT, files: [file] }))
    assert.equal(error.code, "PERMISSION_DENIED")
    assert.equal(error.what, `Telegram does not let this account send a file in the chat ${WORK_GROUP}`)
  }
})
