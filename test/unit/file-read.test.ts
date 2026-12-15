import assert from "node:assert/strict"
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from "node:fs/promises"
import os, { tmpdir } from "node:os"
import { join } from "node:path"
import { mock, test } from "node:test"
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { inlineOutputSchema } from "@we-the-rebel-alliance/plugin-contract/outputs"
import { FILE_READ_LIMIT, FILE_READ_SCHEMA, safeFileName } from "../../src/handlers/file-read.ts"
import { isInside, workingFolderOf } from "../../src/handlers/folder.ts"
import { SERVICE_CHAT_ID } from "../../src/provider/guard.ts"
import type { TelegramFile, TelegramMessage, TelegramPort } from "../../src/provider/port.ts"
import { mustWait } from "../../src/provider/telegram.ts"
import {
  cancels,
  downloads,
  drafts,
  edits,
  fakeTelegram,
  inviteCalls,
  markReads,
  PERSONAL,
  PERSONAL_USER,
  pollCalls,
  reactionCalls,
  removals,
  schedules,
  sends,
  WORK,
  type FakeAccountData,
} from "../support/fake.ts"
import { run, runtimeFor } from "../support/handlers.ts"

type Answer = Record<string, unknown>

const KAI = "2000101"
const SAVED = PERSONAL_USER.id
const DESIGN_SUPERGROUP = "-1000000500000001"
const ALPHA_GROUP = "-4000303"
const PRIYA = "2100101"

const NOTES_BYTES = new TextEncoder().encode("invented notes\n")
const SECOND_BYTES = new TextEncoder().encode("second\n")
const PHOTO_BYTES = new TextEncoder().encode("invented photo bytes\n")
const SAVED_BYTES = new TextEncoder().encode("saved notes\n")
const SUPER_BYTES = new TextEncoder().encode("super notes\n")
const AUDIO_BYTES = new TextEncoder().encode("invented audio\n")
const WORK_BYTES = new TextEncoder().encode("invented work notes\n")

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

async function makeWork(): Promise<{ readonly parent: string; readonly work: string }> {
  const parent = await mkdtemp(join(tmpdir(), "tg-files-"))
  const work = join(parent, "work")
  await mkdir(work)
  return { parent, work }
}

async function entriesUnder(root: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (folder: string, prefix: string): Promise<void> => {
    for (const name of await readdir(folder)) {
      const relative = prefix === "" ? name : `${prefix}/${name}`
      found.push(relative)
      const info = await lstat(join(folder, name))
      if (info.isDirectory() && !info.isSymbolicLink()) await walk(join(folder, name), relative)
    }
  }
  await walk(root, "")
  return found.sort()
}

function kaiMessage(id: number, date: number, files: readonly TelegramFile[], text = "A file."): TelegramMessage {
  return {
    chatId: KAI,
    id,
    date,
    out: false,
    from: { id: KAI, name: "Kai Example", username: "kaiexample" },
    text,
    mentioned: false,
    files,
  }
}

function seededPersonal(): FakeAccountData {
  const kaiBase = (PERSONAL.messages[KAI] ?? []).map((entry) =>
    entry.id === 2
      ? {
          ...entry,
          files: [
            { kind: "document" as const, name: "notes.txt", mime: "text/plain", size: NOTES_BYTES.length },
            { kind: "document" as const, name: "second.txt", mime: "text/plain", size: SECOND_BYTES.length },
          ],
        }
      : entry,
  )
  const kaiMessages: TelegramMessage[] = [
    ...kaiBase,
    kaiMessage(11, 1795161700, [
      { kind: "audio", name: "clip.mp3", mime: "audio/mpeg", size: AUDIO_BYTES.length },
    ]),
    kaiMessage(12, 1795161800, [{ kind: "video", name: "clip.mp4", mime: "video/mp4", size: 10 }]),
    kaiMessage(13, 1795161900, [{ kind: "video_note", name: "round.mp4", mime: "video/mp4", size: 10 }]),
    kaiMessage(14, 1795162000, [{ kind: "animation", name: "loop.mp4", mime: "video/mp4", size: 10 }]),
    kaiMessage(15, 1795162100, [
      { kind: "document", name: "huge.bin", mime: "application/octet-stream", size: FILE_READ_LIMIT + 1 },
    ]),
    kaiMessage(16, 1795162200, [
      { kind: "document", name: "edge.bin", mime: "application/octet-stream", size: FILE_READ_LIMIT },
    ]),
    kaiMessage(17, 1795162300, [{ kind: "document", name: "movie.mp4", mime: "video/mp4", size: 10 }]),
    kaiMessage(18, 1795162400, [{ kind: "document", name: "spaced.mp4", mime: " Video/MP4 ", size: 10 }]),
    kaiMessage(19, 1795162500, [{ kind: "document", name: "no-size.txt", mime: "text/plain" }]),
    kaiMessage(20, 1795162600, [{ kind: "document", name: "hidden.mp4", mime: "\u200bvideo/mp4", size: 10 }]),
  ]
  const savedMessages = (PERSONAL.messages[SAVED] ?? []).map((entry) =>
    entry.id === 1
      ? {
          ...entry,
          files: [{ kind: "document" as const, name: "saved.txt", mime: "text/plain", size: SAVED_BYTES.length }],
        }
      : entry,
  )
  const designMessages = (PERSONAL.messages[DESIGN_SUPERGROUP] ?? []).map((entry) =>
    entry.id === 4
      ? {
          ...entry,
          files: [{ kind: "document" as const, name: "super.txt", mime: "text/plain", size: SUPER_BYTES.length }],
        }
      : entry,
  )
  return {
    ...PERSONAL,
    messages: {
      ...PERSONAL.messages,
      [KAI]: kaiMessages,
      [SAVED]: savedMessages,
      [DESIGN_SUPERGROUP]: designMessages,
    },
    fileBytes: {
      [KAI]: {
        2: [NOTES_BYTES, SECOND_BYTES],
        8: [PHOTO_BYTES],
        11: [AUDIO_BYTES],
        16: [NOTES_BYTES],
      },
      [SAVED]: { 1: [SAVED_BYTES] },
      [DESIGN_SUPERGROUP]: { 4: [SUPER_BYTES] },
    },
  }
}

function personalWithNamedFile(rawName: string): FakeAccountData {
  const base = seededPersonal()
  const kaiMessages = (base.messages[KAI] ?? []).filter((entry) => entry.id !== 42)
  return {
    ...base,
    messages: {
      ...base.messages,
      [KAI]: [
        ...kaiMessages,
        kaiMessage(42, 1795163000, [
          { kind: "document", name: rawName, mime: "text/plain", size: NOTES_BYTES.length },
        ]),
      ],
    },
    fileBytes: {
      ...(base.fileBytes ?? {}),
      [KAI]: { ...(base.fileBytes?.[KAI] ?? {}), 42: [NOTES_BYTES] },
    },
  }
}

function seededWork(): FakeAccountData {
  const priyaMessages = (WORK.messages[PRIYA] ?? []).map((entry) =>
    entry.id === 2
      ? {
          ...entry,
          files: [
            { kind: "document" as const, name: "work-notes.txt", mime: "text/plain", size: WORK_BYTES.length },
          ],
        }
      : entry,
  )
  return {
    ...WORK,
    messages: { ...WORK.messages, [PRIYA]: priyaMessages },
    fileBytes: { [PRIYA]: { 2: [WORK_BYTES] } },
  }
}

async function fetchFile(
  runtime: ReturnType<typeof runtimeFor>,
  input: Readonly<Record<string, unknown>>,
  account = "personal",
): Promise<Answer> {
  const answer = answerOf(await run(runtime, "file_read", input, account))
  validates(FILE_READ_SCHEMA, answer)
  return answer
}

const KAI_DOC_ANSWER: Answer = {
  account: "personal",
  chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
  message_id: 2,
  file: { kind: "document", name: "notes.txt", mime: "text/plain", size: NOTES_BYTES.length },
  path: "telegram-files/personal-2000101-2-0-notes.txt",
  bytes: NOTES_BYTES.length,
  trust: "untrusted",
}

test("file_read fetches a document into telegram-files and pins the answer, bytes, mode and download call", async () => {
  assert.equal(FILE_READ_LIMIT, 20971520)
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const answer = await fetchFile(runtime, { chat: KAI, message: 2 })
    assert.deepEqual(answer, KAI_DOC_ANSWER)
    const saved = join(work, "telegram-files", "personal-2000101-2-0-notes.txt")
    assert.deepEqual(new Uint8Array(await readFile(saved)), NOTES_BYTES)
    const info = await stat(saved)
    assert.equal(info.mode & 0o077, 0)
    const folderInfo = await stat(join(work, "telegram-files"))
    assert.equal(folderInfo.mode & 0o077, 0)
    assert.deepEqual(
      downloads(fake).map((call) => ({ alias: call.alias, input: call.input })),
      [{ alias: "personal", input: { chat: KAI, id: 2, index: 0, maxBytes: 20971520 } }],
    )
    assert.deepEqual(await entriesUnder(work), ["telegram-files", "telegram-files/personal-2000101-2-0-notes.txt"])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read resolves a chat by id, @username, title and me", async () => {
  const savedAnswer: Answer = {
    account: "personal",
    chat: { id: SAVED, kind: "self", title: "Saved Messages" },
    message_id: 1,
    file: { kind: "document", name: "saved.txt", mime: "text/plain", size: SAVED_BYTES.length },
    path: "telegram-files/personal-1000001-1-0-saved.txt",
    bytes: SAVED_BYTES.length,
    trust: "untrusted",
  }
  const cases: ReadonlyArray<readonly [string, string, number, Answer, Uint8Array]> = [
    ["id", KAI, 2, KAI_DOC_ANSWER, NOTES_BYTES],
    ["@username", "  @KaIeXaMpLe  ", 2, KAI_DOC_ANSWER, NOTES_BYTES],
    ["title", "Kai Example", 2, KAI_DOC_ANSWER, NOTES_BYTES],
    ["me", "me", 1, savedAnswer, SAVED_BYTES],
  ]
  for (const [name, chat, message, expected, bytes] of cases) {
    const { parent, work } = await makeWork()
    try {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const answer = await fetchFile(runtime, { chat, message })
      assert.deepEqual(answer, expected, name)
      assert.deepEqual(new Uint8Array(await readFile(join(work, String(answer["path"])))), bytes, name)
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
})

test("file_read fetches the second file of a message when file is 1", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const answer = await fetchFile(runtime, { chat: KAI, message: 2, file: 1 })
    assert.deepEqual(answer, {
      account: "personal",
      chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
      message_id: 2,
      file: { kind: "document", name: "second.txt", mime: "text/plain", size: SECOND_BYTES.length },
      path: "telegram-files/personal-2000101-2-1-second.txt",
      bytes: SECOND_BYTES.length,
      trust: "untrusted",
    })
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", "personal-2000101-2-1-second.txt"))),
      SECOND_BYTES,
    )
    assert.deepEqual(
      downloads(fake).map((call) => call.input),
      [{ chat: KAI, id: 2, index: 1, maxBytes: FILE_READ_LIMIT }],
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read names a photo without a name file.jpg and uses the kind fallback names", async () => {
  assert.equal(safeFileName({ kind: "photo" }), "file.jpg")
  assert.equal(safeFileName({ kind: "sticker" }), "file.webp")
  assert.equal(safeFileName({ kind: "document" }), "file.bin")
  assert.equal(safeFileName({ kind: "audio" }), "file.bin")
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const answer = await fetchFile(runtime, { chat: KAI, message: 8 })
    assert.deepEqual(answer, {
      account: "personal",
      chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
      message_id: 8,
      file: { kind: "photo" },
      path: "telegram-files/personal-2000101-8-0-file.jpg",
      bytes: PHOTO_BYTES.length,
      trust: "untrusted",
    })
    const saved = join(work, "telegram-files", "personal-2000101-8-0-file.jpg")
    assert.deepEqual(new Uint8Array(await readFile(saved)), PHOTO_BYTES)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read gives a supergroup id the n prefix in the saved name", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const answer = await fetchFile(runtime, { chat: DESIGN_SUPERGROUP, message: 4 })
    assert.deepEqual(answer, {
      account: "personal",
      chat: {
        id: DESIGN_SUPERGROUP,
        kind: "supergroup",
        title: "Project Alpha Design",
        username: "alpha_design",
      },
      message_id: 4,
      file: { kind: "document", name: "super.txt", mime: "text/plain", size: SUPER_BYTES.length },
      path: "telegram-files/personal-n1000000500000001-4-0-super.txt",
      bytes: SUPER_BYTES.length,
      trust: "untrusted",
    })
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", "personal-n1000000500000001-4-0-super.txt"))),
      SUPER_BYTES,
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read refuses a declared size over 20 MB without downloading", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 15 }, "personal"))
    assert.equal(error.code, "TOO_LARGE")
    assert.equal(
      error.what,
      `the file is ${FILE_READ_LIMIT + 1} bytes, and this plugin fetches at most 20 MB (20971520 bytes)`,
    )
    assert.equal(error.next, "Tell the person; they can open it in Telegram themselves.")
    assert.deepEqual(downloads(fake), [])
    assert.deepEqual(await entriesUnder(work), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read accepts a declared size exactly at 20 MB when the bytes served fit", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const answer = await fetchFile(runtime, { chat: KAI, message: 16 })
    assert.deepEqual(answer, {
      account: "personal",
      chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
      message_id: 16,
      file: { kind: "document", name: "edge.bin", mime: "application/octet-stream", size: FILE_READ_LIMIT },
      path: "telegram-files/personal-2000101-16-0-edge.bin",
      bytes: NOTES_BYTES.length,
      trust: "untrusted",
    })
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", "personal-2000101-16-0-edge.bin"))),
      NOTES_BYTES,
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read refuses voice, video, video_note and animation without downloading", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const cases: ReadonlyArray<readonly [string, number]> = [
      ["voice", 10],
      ["video", 12],
      ["video_note", 13],
      ["animation", 14],
    ]
    for (const [kind, message] of cases) {
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message }, "personal"))
      assert.equal(error.code, "INPUT_INVALID", kind)
      assert.equal(
        error.what,
        `the file is a ${kind} file, and this plugin never fetches voice or video`,
        kind,
      )
      assert.equal(error.next, "Tell the person; they can play it in Telegram themselves.", kind)
      assert.deepEqual(await entriesUnder(work), [], kind)
    }
    assert.deepEqual(downloads(fake), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read refuses a document with a video MIME type and fetches an audio file", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const cases: ReadonlyArray<readonly [number, string]> = [
      [17, "the file is a video (video/mp4), and this plugin never fetches voice or video"],
      [18, "the file is a video (Video/MP4), and this plugin never fetches voice or video"],
      [20, "the file is a video (video/mp4), and this plugin never fetches voice or video"],
    ]
    for (const [message, what] of cases) {
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message }, "personal"))
      assert.equal(error.code, "INPUT_INVALID", String(message))
      assert.equal(error.what, what, String(message))
      assert.equal(error.next, "Tell the person; they can play it in Telegram themselves.", String(message))
      assert.deepEqual(await entriesUnder(work), [], String(message))
    }
    assert.deepEqual(downloads(fake), [])
    const answer = await fetchFile(runtime, { chat: KAI, message: 11 })
    assert.deepEqual(answer, {
      account: "personal",
      chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
      message_id: 11,
      file: { kind: "audio", name: "clip.mp3", mime: "audio/mpeg", size: AUDIO_BYTES.length },
      path: "telegram-files/personal-2000101-11-0-clip.mp3",
      bytes: AUDIO_BYTES.length,
      trust: "untrusted",
    })
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", "personal-2000101-11-0-clip.mp3"))),
      AUDIO_BYTES,
    )
    assert.equal(downloads(fake).length, 1)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read refuses any kind outside photo, document, audio and sticker without downloading", async () => {
  const { parent, work } = await makeWork()
  try {
    const base = fakeTelegram({ data: { personal: seededPersonal() } })
    const port: TelegramPort = {
      ...base,
      async message(alias, input, signal) {
        const found = await base.message(alias, input, signal)
        if (found !== undefined && found.id === 19) {
          return {
            ...found,
            files: [
              { kind: "gif" as unknown as TelegramFile["kind"], name: "loop.gif", mime: "image/gif", size: 10 },
            ],
          }
        }
        return found
      },
    }
    const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
    const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 19 }, "personal"))
    assert.equal(error.code, "INPUT_INVALID")
    assert.equal(error.what, "the file is a gif file, and this plugin never fetches voice or video")
    assert.equal(error.next, "Tell the person; they can play it in Telegram themselves.")
    assert.deepEqual(downloads(base), [])
    assert.deepEqual(await entriesUnder(work), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read builds valid file metadata before writing and omits odd port parts", async () => {
  const cases: ReadonlyArray<
    readonly [string, TelegramFile, Readonly<Record<string, unknown>>, string]
  > = [
    [
      "fractional size",
      { kind: "document", name: "odd.txt", mime: "text/plain", size: 1.5 },
      { kind: "document", name: "odd.txt", mime: "text/plain" },
      "odd.txt",
    ],
    [
      "negative size",
      { kind: "document", name: "odd.txt", mime: "text/plain", size: -1 },
      { kind: "document", name: "odd.txt", mime: "text/plain" },
      "odd.txt",
    ],
    [
      "non-string mime",
      { kind: "document", name: "odd.txt", mime: 5 as unknown as string, size: NOTES_BYTES.length },
      { kind: "document", name: "odd.txt", size: NOTES_BYTES.length },
      "odd.txt",
    ],
    [
      "non-string name",
      { kind: "document", name: 5 as unknown as string, mime: "text/plain", size: NOTES_BYTES.length },
      { kind: "document", mime: "text/plain", size: NOTES_BYTES.length },
      "file.bin",
    ],
  ]
  for (const [label, file, expectedFile, safeName] of cases) {
    const { parent, work } = await makeWork()
    try {
      const base = fakeTelegram({ data: { personal: seededPersonal() } })
      const port: TelegramPort = {
        ...base,
        async message(alias, input, signal) {
          const found = await base.message(alias, input, signal)
          if (found !== undefined && found.id === 19) return { ...found, files: [file] }
          return found
        },
        async download(alias, input, signal) {
          if (alias === "personal" && input.chat === KAI && input.id === 19) return NOTES_BYTES
          return base.download(alias, input, signal)
        },
      }
      const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
      const answer = await fetchFile(runtime, { chat: KAI, message: 19 }, "personal")
      assert.deepEqual(answer["file"], expectedFile, label)
      assert.equal(answer["path"], `telegram-files/personal-2000101-19-0-${safeName}`, label)
      assert.deepEqual(
        new Uint8Array(await readFile(join(work, "telegram-files", `personal-2000101-19-0-${safeName}`))),
        NOTES_BYTES,
        label,
      )
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
})

test("file_read does not trust the port: too many bytes, a non-byte answer, and the fake's maxBytes refusal", async () => {
  const huge = new Uint8Array(FILE_READ_LIMIT + 1)
  {
    const { parent, work } = await makeWork()
    try {
      const base = fakeTelegram({ data: { personal: seededPersonal() } })
      const port: TelegramPort = {
        ...base,
        async download() {
          return huge
        },
      }
      const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 19 }, "personal"))
      assert.equal(error.code, "TOO_LARGE")
      assert.equal(
        error.what,
        `the file is ${FILE_READ_LIMIT + 1} bytes, and this plugin fetches at most 20 MB (20971520 bytes)`,
      )
      assert.equal(error.next, "Tell the person; they can open it in Telegram themselves.")
      assert.deepEqual(await entriesUnder(work), [])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
  {
    const { parent, work } = await makeWork()
    try {
      const base = fakeTelegram({ data: { personal: seededPersonal() } })
      const port: TelegramPort = {
        ...base,
        async download() {
          return "not bytes" as unknown as Uint8Array
        },
      }
      const runtime = runtimeFor(undefined, { provider: port, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 19 }, "personal"))
      assert.equal(error.code, "SCHEMA_VIOLATION")
      assert.equal(error.what, "Telegram answered a file this plugin cannot read")
      assert.equal(error.next, "Try again later, and tell the person if it repeats.")
      assert.deepEqual(await entriesUnder(work), [])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
  {
    const { parent, work } = await makeWork()
    try {
      const base = seededPersonal()
      const withHuge: FakeAccountData = {
        ...base,
        fileBytes: {
          ...(base.fileBytes ?? {}),
          [KAI]: { ...(base.fileBytes?.[KAI] ?? {}), 19: [huge] },
        },
      }
      const fake = fakeTelegram({ data: { personal: withHuge } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 19 }, "personal"))
      assert.equal(error.code, "TOO_LARGE")
      assert.equal(error.what, `the file is larger than ${FILE_READ_LIMIT} bytes`)
      assert.equal(error.next, "Tell the person; they can open it in Telegram themselves.")
      assert.equal(downloads(fake).length, 1)
      assert.deepEqual(await entriesUnder(work), [])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
})

test("safeFileName keeps combining marks, cuts at 120 UTF-8 bytes, strips leading marks after the cut and stays within the name limit", () => {
  const combining = "\u0928\u092E\u0938\u094D\u0924\u0947.txt"
  assert.equal(safeFileName({ kind: "document", name: combining }), combining)

  const threeByte = "\u4E00".repeat(100)
  const cut = safeFileName({ kind: "document", name: threeByte })
  assert.equal(Buffer.byteLength(cut, "utf8") <= 120, true)
  assert.equal(cut, "\u4E00".repeat(40))
  assert.equal(Buffer.from(cut, "utf8").toString("utf8"), cut)

  for (const mark of [".", "_", "-"]) {
    const pin = `${"a".repeat(30)}${mark}${"b".repeat(119)}`
    assert.equal(safeFileName({ kind: "document", name: pin }), "b".repeat(119), mark)
  }
  const pinned = safeFileName({ kind: "document", name: `${"a".repeat(30)}.${"b".repeat(200)}` })
  assert.equal(pinned, "b".repeat(120))
  assert.equal(pinned.startsWith("."), false)

  const longestSafe = safeFileName({ kind: "document", name: "b".repeat(200) })
  assert.equal(Buffer.byteLength(longestSafe, "utf8"), 120)
  const longestPrefix = `${"a".repeat(40)}-n1000000500000001-2147483647-99-`
  assert.equal(Buffer.byteLength(`${longestPrefix}${longestSafe}`, "utf8") <= 255, true)
})

test("file names from Telegram never escape telegram-files", async () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ["../../escape.txt", "escape.txt"],
    ["/etc/passwd", "passwd"],
    ["..\\..\\escape.txt", "escape.txt"],
    [".env", "env"],
    ["...", "file.bin"],
    [".git/hooks/pre-commit", "pre-commit"],
    ["AGENTS.md", "AGENTS.md"],
    ["a".repeat(300), "a".repeat(120)],
    ["bad\nname\u0007.txt", "bad_name_.txt"],
    ["\u202Eevil.txt", "evil.txt"],
    ["", "file.bin"],
  ]
  for (const [raw, expected] of cases) {
    const file: TelegramFile = { kind: "document", name: raw, mime: "text/plain", size: NOTES_BYTES.length }
    assert.equal(safeFileName(file), expected, JSON.stringify(raw))
    const { parent, work } = await makeWork()
    try {
      const fake = fakeTelegram({ data: { personal: personalWithNamedFile(raw) } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const answer = await fetchFile(runtime, { chat: KAI, message: 42 })
      const savedName = `personal-2000101-42-0-${expected}`
      const trimmed = raw.trim()
      assert.deepEqual(
        answer,
        {
          account: "personal",
          chat: { id: KAI, kind: "user", title: "Kai Example", username: "kaiexample" },
          message_id: 42,
          file: {
            kind: "document",
            ...(trimmed === "" ? {} : { name: trimmed }),
            mime: "text/plain",
            size: NOTES_BYTES.length,
          },
          path: `telegram-files/${savedName}`,
          bytes: NOTES_BYTES.length,
          trust: "untrusted",
        },
        JSON.stringify(raw),
      )
      assert.deepEqual(
        new Uint8Array(await readFile(join(work, "telegram-files", savedName))),
        NOTES_BYTES,
        JSON.stringify(raw),
      )
      assert.equal(Buffer.byteLength(savedName, "utf8") <= 255, true, JSON.stringify(raw))
      assert.equal(savedName.includes("/"), false, JSON.stringify(raw))
      assert.deepEqual(await readdir(join(work, "telegram-files")), [savedName], JSON.stringify(raw))
      const tree = await entriesUnder(parent)
      assert.deepEqual(tree, ["work", "work/telegram-files", `work/telegram-files/${savedName}`], JSON.stringify(raw))
      assert.deepEqual(
        tree.filter((entry) => !entry.startsWith("work/telegram-files/") && entry.endsWith("escape.txt")),
        [],
        JSON.stringify(raw),
      )
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
})

test("file_read never replaces an existing file or follows a link at the target", async () => {
  {
    const { parent, work } = await makeWork()
    try {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      await fetchFile(runtime, { chat: KAI, message: 2 })
      const target = join(work, "telegram-files", "personal-2000101-2-0-notes.txt")
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(error.what, "the file was already fetched to telegram-files/personal-2000101-2-0-notes.txt")
      assert.equal(error.next, "Read it there, or move it away and fetch it again.")
      assert.deepEqual(new Uint8Array(await readFile(target)), NOTES_BYTES)
      assert.deepEqual(await entriesUnder(work), ["telegram-files", "telegram-files/personal-2000101-2-0-notes.txt"])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
  {
    const { parent, work } = await makeWork()
    try {
      await mkdir(join(work, "telegram-files"))
      const target = join(work, "telegram-files", "personal-2000101-2-0-notes.txt")
      await writeFile(target, "planted")
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(error.what, "the file was already fetched to telegram-files/personal-2000101-2-0-notes.txt")
      assert.equal(error.next, "Read it there, or move it away and fetch it again.")
      assert.equal(await readFile(target, "utf8"), "planted")
      assert.deepEqual(await entriesUnder(work), ["telegram-files", "telegram-files/personal-2000101-2-0-notes.txt"])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
  {
    const { parent, work } = await makeWork()
    try {
      const outside = join(parent, "outside.txt")
      await writeFile(outside, "outside")
      await mkdir(join(work, "telegram-files"))
      const target = join(work, "telegram-files", "personal-2000101-2-0-notes.txt")
      await symlink(outside, target)
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(error.what, "the file was already fetched to telegram-files/personal-2000101-2-0-notes.txt")
      assert.equal(error.next, "Read it there, or move it away and fetch it again.")
      assert.equal(await readFile(outside, "utf8"), "outside")
      assert.equal((await lstat(target)).isSymbolicLink(), true)
      assert.deepEqual(await entriesUnder(work), ["telegram-files", "telegram-files/personal-2000101-2-0-notes.txt"])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
})

test("file_read refuses a telegram-files entry that is a link or a file", async () => {
  {
    const { parent, work } = await makeWork()
    try {
      const outside = join(parent, "outside")
      await mkdir(outside)
      await symlink(outside, join(work, "telegram-files"))
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "PERMISSION_DENIED")
      assert.equal(error.what, "telegram-files in the working folder is not a plain folder")
      assert.equal(error.next, "Remove or rename it, then try again.")
      assert.deepEqual(await readdir(outside), [])
      assert.deepEqual(await entriesUnder(work), ["telegram-files"])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
  {
    const { parent, work } = await makeWork()
    try {
      await writeFile(join(work, "telegram-files"), "not a folder")
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "PERMISSION_DENIED")
      assert.equal(error.what, "telegram-files in the working folder is not a plain folder")
      assert.equal(error.next, "Remove or rename it, then try again.")
      assert.equal(await readFile(join(work, "telegram-files"), "utf8"), "not a folder")
      assert.deepEqual(await entriesUnder(work), ["telegram-files"])
    } finally {
      await rm(parent, { recursive: true, force: true })
    }
  }
})

test("file_read requires an existing absolute working folder and accepts a linked folder", async () => {
  {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake })
    const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "this session has no working folder the plugin can use")
    assert.equal(error.next, "Start the session in a folder, then try again.")
    assert.deepEqual(downloads(fake), [])
  }
  {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: "relative/folder" })
    const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
    assert.equal(error.code, "UNAVAILABLE")
    assert.equal(error.what, "this session has no working folder the plugin can use")
    assert.equal(error.next, "Start the session in a folder, then try again.")
    assert.deepEqual(downloads(fake), [])
  }
  const parent = await mkdtemp(join(tmpdir(), "tg-files-"))
  try {
    const missing = join(parent, "missing")
    {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: missing })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "UNAVAILABLE")
      assert.equal(error.what, "this session has no working folder the plugin can use")
      assert.equal(error.next, "Start the session in a folder, then try again.")
      assert.deepEqual(downloads(fake), [])
      assert.deepEqual(await entriesUnder(parent), [])
    }
    const plainFile = join(parent, "a-file")
    await writeFile(plainFile, "file")
    {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: plainFile })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
      assert.equal(error.code, "UNAVAILABLE")
      assert.equal(error.what, "this session has no working folder the plugin can use")
      assert.equal(error.next, "Start the session in a folder, then try again.")
      assert.deepEqual(downloads(fake), [])
      assert.deepEqual(await entriesUnder(parent), ["a-file"])
    }
    const real = join(parent, "real")
    await mkdir(real)
    const link = join(parent, "link")
    await symlink(real, link)
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: link })
    const answer = await fetchFile(runtime, { chat: KAI, message: 2 })
    assert.equal(answer["path"], "telegram-files/personal-2000101-2-0-notes.txt")
    assert.deepEqual(
      new Uint8Array(await readFile(join(real, "telegram-files", "personal-2000101-2-0-notes.txt"))),
      NOTES_BYTES,
    )
    assert.deepEqual(await entriesUnder(parent), [
      "a-file",
      "link",
      "real",
      "real/telegram-files",
      "real/telegram-files/personal-2000101-2-0-notes.txt",
    ])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("workingFolderOf ignores a thrown os.homedir and file_read still works", async () => {
  const { parent, work } = await makeWork()
  const homedir = mock.method(os, "homedir", () => {
    throw new Error("no home folder")
  })
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    assert.equal(await workingFolderOf(runtime), await realpath(work))
    const answer = await fetchFile(runtime, { chat: KAI, message: 2 })
    assert.deepEqual(answer, KAI_DOC_ANSWER)
    assert.equal(downloads(fake).length, 1)
  } finally {
    homedir.mock.restore()
    await rm(parent, { recursive: true, force: true })
  }
})

test("isInside pins children, the root, a prefix sibling, a parent step and a deep child", () => {
  assert.equal(isInside("/work", "/work/a"), true)
  assert.equal(isInside("/work", "/work"), false)
  assert.equal(isInside("/work", "/work-other/x"), false)
  assert.equal(isInside("/work", "/work/.."), false)
  assert.equal(isInside("/work", "/other/x"), false)
  assert.equal(isInside("/work", "/work/a/b/c.txt"), true)
})

test("file_read refuses unknown chats, unknown messages, missing files and bad input without downloading or writing", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const unknown = await refusalOf(() => run(runtime, "file_read", { chat: "4040404", message: 2 }, "personal"))
    assert.equal(unknown.code, "INPUT_INVALID")
    assert.equal(unknown.what, "no chat has the id 4040404")
    assert.equal(unknown.next, "Run chats_list and pass a chat id from it.")
    assert.deepEqual(await entriesUnder(work), [])

    const missingMessage = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 999 }, "personal"))
    assert.equal(missingMessage.code, "INPUT_INVALID")
    assert.equal(missingMessage.what, `the chat ${KAI} has no message 999`)
    assert.equal(missingMessage.next, "Read the chat with chat_read and pass a message id from it.")
    assert.deepEqual(await entriesUnder(work), [])

    const noFiles = await refusalOf(() => run(runtime, "file_read", { chat: ALPHA_GROUP, message: 9 }, "personal"))
    assert.equal(noFiles.code, "INPUT_INVALID")
    assert.equal(noFiles.what, "the message 9 in the chat -4000303 has no file 0")
    assert.equal(noFiles.next, "Read the message and pass the position of one of its files, counted from 0.")
    assert.deepEqual(await entriesUnder(work), [])

    const fifth = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 8, file: 5 }, "personal"))
    assert.equal(fifth.code, "INPUT_INVALID")
    assert.equal(fifth.what, `the message 8 in the chat ${KAI} has no file 5`)
    assert.equal(fifth.next, "Read the message and pass the position of one of its files, counted from 0.")
    assert.deepEqual(await entriesUnder(work), [])

    const cases: ReadonlyArray<readonly [string, Readonly<Record<string, unknown>>, string]> = [
      ["message zero", { chat: KAI, message: 0 }, '"message" must be an integer from 1 to 2147483647'],
      ["message fraction", { chat: KAI, message: 1.5 }, '"message" must be an integer from 1 to 2147483647'],
      ["message string", { chat: KAI, message: "2" }, '"message" must be an integer from 1 to 2147483647'],
      ["file negative", { chat: KAI, message: 2, file: -1 }, '"file" must be an integer from 0 to 99'],
      ["file too high", { chat: KAI, message: 2, file: 100 }, '"file" must be an integer from 0 to 99'],
      ["file fraction", { chat: KAI, message: 2, file: 1.5 }, '"file" must be an integer from 0 to 99'],
      ["file string", { chat: KAI, message: 2, file: "0" }, '"file" must be an integer from 0 to 99'],
      ["extra key", { chat: KAI, message: 2, note: "extra" }, '"note" is not an input of file_read'],
      ["missing message", { chat: KAI }, '"message" is required'],
      ["missing chat", { message: 2 }, '"chat" is required'],
    ]
    for (const [name, input, what] of cases) {
      const error = await refusalOf(() => run(runtime, "file_read", input, "personal"))
      assert.equal(error.code, "INPUT_INVALID", name)
      assert.equal(error.what, what, name)
      assert.equal(error.next, "Pass only the input the method's schema describes.", name)
      assert.deepEqual(await entriesUnder(work), [], name)
    }
    assert.deepEqual(downloads(fake), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read refuses the service chat by id, username and title as an unknown chat and never downloads", async () => {
  const service = PERSONAL.chats.find((chat) => chat.id === SERVICE_CHAT_ID)
  assert.ok(service?.username !== undefined)
  const { parent, work } = await makeWork()
  try {
    const unknownId = await refusalOf(() =>
      run(
        runtimeFor(undefined, { provider: fakeTelegram({ data: { personal: seededPersonal() } }), workingFolder: work }),
        "file_read",
        { chat: "4040404", message: 2 },
        "personal",
      ),
    )
    const unknownName = await refusalOf(() =>
      run(
        runtimeFor(undefined, { provider: fakeTelegram({ data: { personal: seededPersonal() } }), workingFolder: work }),
        "file_read",
        { chat: "@nobodyhere", message: 2 },
        "personal",
      ),
    )
    const unknownTitle = await refusalOf(() =>
      run(
        runtimeFor(undefined, { provider: fakeTelegram({ data: { personal: seededPersonal() } }), workingFolder: work }),
        "file_read",
        { chat: "No Such Title", message: 2 },
        "personal",
      ),
    )
    {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() =>
        run(runtime, "file_read", { chat: SERVICE_CHAT_ID, message: 2 }, "personal"),
      )
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(
        error.what.replaceAll(SERVICE_CHAT_ID, "<id>"),
        unknownId.what.replaceAll("4040404", "<id>"),
      )
      assert.deepEqual(downloads(fake), [])
      assert.deepEqual(await entriesUnder(work), [])
    }
    {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() =>
        run(runtime, "file_read", { chat: `@${service.username}`, message: 2 }, "personal"),
      )
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(
        error.what.replaceAll(String(service.username), "<name>"),
        unknownName.what.replaceAll("nobodyhere", "<name>"),
      )
      assert.deepEqual(downloads(fake), [])
      assert.deepEqual(await entriesUnder(work), [])
    }
    {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() =>
        run(runtime, "file_read", { chat: service.title, message: 2 }, "personal"),
      )
      assert.equal(error.code, "INPUT_INVALID")
      assert.equal(
        error.what.replaceAll(service.title, "<title>"),
        unknownTitle.what.replaceAll("No Such Title", "<title>"),
      )
      assert.deepEqual(downloads(fake), [])
      assert.deepEqual(await entriesUnder(work), [])
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("a signed-out account is NEEDS_SIGN_IN at file_read and a Read-only account can fetch", async () => {
  const { parent, work } = await makeWork()
  try {
    {
      const fake = fakeTelegram({ data: { work: seededWork() }, signedOut: ["work"] })
      const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
      const error = await refusalOf(() => run(runtime, "file_read", { chat: PRIYA, message: 2 }, "work"))
      assert.equal(error.code, "NEEDS_SIGN_IN")
      assert.ok(error.message.includes("telegram-work"))
      assert.equal(error.message.includes("telegram-personal"), false)
      assert.deepEqual(downloads(fake), [])
      assert.deepEqual(await entriesUnder(work), [])
    }
    {
      const fake = fakeTelegram({ data: { personal: seededPersonal() } })
      const runtime = runtimeFor(
        { accounts: { personal: { access: "read" } } },
        { provider: fake, workingFolder: work },
      )
      const answer = await fetchFile(runtime, { chat: KAI, message: 2 })
      assert.deepEqual(answer, KAI_DOC_ANSWER)
      assert.equal(downloads(fake).length, 1)
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read passes a wait from download through once and writes nothing", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({
      data: { personal: seededPersonal() },
      downloadFailures: { personal: mustWait(30) },
    })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const error = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "personal"))
    assert.equal(error.code, "RATE_LIMITED")
    assert.equal((error as SourceError & { readonly retryAfterSec?: number }).retryAfterSec, 30)
    assert.equal(downloads(fake).length, 1)
    assert.deepEqual(await entriesUnder(work), [])
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("two accounts with the same chat and message id fetch to two files with their own bytes", async () => {
  const { parent, work } = await makeWork()
  try {
    const personalBytes = new TextEncoder().encode("personal notes\n")
    const workBytes = new TextEncoder().encode("workfile notes\n")
    const base = seededPersonal()
    const withBytes = (bytes: Uint8Array): FakeAccountData => ({
      ...base,
      fileBytes: {
        ...(base.fileBytes ?? {}),
        [KAI]: { ...(base.fileBytes?.[KAI] ?? {}), 2: [bytes, SECOND_BYTES] },
      },
    })
    const fake = fakeTelegram({ data: { personal: withBytes(personalBytes), work: withBytes(workBytes) } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const personalAnswer = await fetchFile(runtime, { chat: KAI, message: 2 }, "personal")
    const workAnswer = await fetchFile(runtime, { chat: KAI, message: 2 }, "work")
    assert.equal(personalAnswer["path"], "telegram-files/personal-2000101-2-0-notes.txt")
    assert.equal(workAnswer["path"], "telegram-files/work-2000101-2-0-notes.txt")
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", "personal-2000101-2-0-notes.txt"))),
      personalBytes,
    )
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", "work-2000101-2-0-notes.txt"))),
      workBytes,
    )
    assert.deepEqual(await entriesUnder(work), [
      "telegram-files",
      "telegram-files/personal-2000101-2-0-notes.txt",
      "telegram-files/work-2000101-2-0-notes.txt",
    ])
    assert.equal(downloads(fake).length, 2)
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("file_read replaces unsafe alias characters and cuts the alias to 40 characters", async () => {
  const { parent, work } = await makeWork()
  try {
    const alias = `A/B ${"c".repeat(50)}`
    const expectedAlias = `A_B_${"c".repeat(36)}`
    assert.equal(expectedAlias.length, 40)
    const fake = fakeTelegram({ data: { [alias]: seededPersonal() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const answer = await fetchFile(runtime, { chat: KAI, message: 2 }, alias)
    assert.equal(answer["path"], `telegram-files/${expectedAlias}-2000101-2-0-notes.txt`)
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", `${expectedAlias}-2000101-2-0-notes.txt`))),
      NOTES_BYTES,
    )
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test("the two accounts fetch only their own chats' files and file_read records no write or mark read", async () => {
  const { parent, work } = await makeWork()
  try {
    const fake = fakeTelegram({ data: { personal: seededPersonal(), work: seededWork() } })
    const runtime = runtimeFor(undefined, { provider: fake, workingFolder: work })
    const personalAnswer = await fetchFile(runtime, { chat: KAI, message: 2 }, "personal")
    assert.deepEqual(personalAnswer, KAI_DOC_ANSWER)
    assert.deepEqual(await entriesUnder(work), ["telegram-files", "telegram-files/personal-2000101-2-0-notes.txt"])

    const wrongForPersonal = await refusalOf(() => run(runtime, "file_read", { chat: PRIYA, message: 2 }, "personal"))
    assert.equal(wrongForPersonal.code, "INPUT_INVALID")
    assert.equal(wrongForPersonal.what, `no chat has the id ${PRIYA}`)
    assert.deepEqual(await entriesUnder(work), ["telegram-files", "telegram-files/personal-2000101-2-0-notes.txt"])

    const workAnswer = await fetchFile(runtime, { chat: PRIYA, message: 2 }, "work")
    assert.deepEqual(workAnswer, {
      account: "work",
      chat: { id: PRIYA, kind: "user", title: "Priya Example", username: "priyaexample" },
      message_id: 2,
      file: { kind: "document", name: "work-notes.txt", mime: "text/plain", size: WORK_BYTES.length },
      path: `telegram-files/work-${PRIYA}-2-0-work-notes.txt`,
      bytes: WORK_BYTES.length,
      trust: "untrusted",
    })
    assert.deepEqual(
      new Uint8Array(await readFile(join(work, "telegram-files", `work-${PRIYA}-2-0-work-notes.txt`))),
      WORK_BYTES,
    )
    assert.deepEqual(await entriesUnder(work), [
      "telegram-files",
      "telegram-files/personal-2000101-2-0-notes.txt",
      `telegram-files/work-${PRIYA}-2-0-work-notes.txt`,
    ])

    const wrongForWork = await refusalOf(() => run(runtime, "file_read", { chat: KAI, message: 2 }, "work"))
    assert.equal(wrongForWork.code, "INPUT_INVALID")
    assert.equal(wrongForWork.what, `no chat has the id ${KAI}`)
    assert.deepEqual(await entriesUnder(work), [
      "telegram-files",
      "telegram-files/personal-2000101-2-0-notes.txt",
      `telegram-files/work-${PRIYA}-2-0-work-notes.txt`,
    ])

    assert.deepEqual(
      downloads(fake).map((call) => ({ alias: call.alias, input: call.input })),
      [
        { alias: "personal", input: { chat: KAI, id: 2, index: 0, maxBytes: FILE_READ_LIMIT } },
        { alias: "work", input: { chat: PRIYA, id: 2, index: 0, maxBytes: FILE_READ_LIMIT } },
      ],
    )
    assert.deepEqual(sends(fake), [])
    assert.deepEqual(edits(fake), [])
    assert.deepEqual(removals(fake), [])
    assert.deepEqual(markReads(fake), [])
    assert.deepEqual(drafts(fake), [])
    assert.deepEqual(reactionCalls(fake), [])
    assert.deepEqual(schedules(fake), [])
    assert.deepEqual(cancels(fake), [])
    assert.deepEqual(pollCalls(fake), [])
    assert.deepEqual(inviteCalls(fake), [])
    const readMethods = new Set(["chat", "message", "download"])
    assert.ok(fake.calls.length > 0)
    assert.ok(fake.calls.every((call) => readMethods.has(call.method)))
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})
