/**
 * `file_read`: one file of one message fetched into the working folder.
 *
 * The chat is resolved by the documented matching rules, so the guarded port keeps the login-code service chat out of the
 * answer. Only photo, document, audio and sticker files are fetched, a declared size over the limit is refused before
 * the port downloads, and the bytes are checked again before writing. The saved name comes from the account alias, the
 * chat, message and file position plus a safe form of Telegram's untrusted file name; the file lands inside
 * `telegram-files` in the working folder and never replaces an existing file or follows a link. The handler writes
 * nothing when any check fails and marks nothing read.
 */
import { lstat, mkdir, open, realpath, unlink } from "node:fs/promises"
import path from "node:path"
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import type { FileKind, TelegramFile } from "../provider/port.ts"
import { noFile, noMessage } from "../provider/telegram.ts"
import { resolveChat } from "./chats.ts"
import { isInside, workingFolderOf } from "./folder.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, optionalInteger, requiredText } from "./inputs.ts"
import { fileMetadataOf } from "./messages.ts"
import { INVISIBLE, messageIdOf } from "./shared.ts"

/** The largest file `file_read` fetches, in bytes: 20 MB. */
export const FILE_READ_LIMIT = 20 * 1024 * 1024

const SAFE_NAME_BYTES = 120
/** The kinds `file_read` and `file-export` fetch. */
export const FETCHED_KINDS: readonly FileKind[] = ["photo", "document", "audio", "sticker"]

/** The input schema for `file_read`. */
export const FILE_READ_INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: {
      type: "string",
      title: "Chat",
      minLength: 1,
      maxLength: 200,
      description: "The chat id, @username, title or me.",
    },
    message: {
      type: "integer",
      title: "Message id",
      minimum: 1,
      maximum: 2147483647,
      description: "The id of the message that carries the file.",
    },
    file: {
      type: "integer",
      title: "File",
      minimum: 0,
      maximum: 99,
      default: 0,
      description: "The position of the file in the message's files, counted from 0. Leave it out for the first file.",
    },
  },
  required: ["chat", "message"],
  additionalProperties: false,
}

const CHAT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1 },
    kind: { type: "string", enum: ["self", "user", "bot", "group", "supergroup", "channel"] },
    title: { type: "string" },
    username: { type: "string", minLength: 1 },
  },
  required: ["id", "kind", "title"],
  additionalProperties: false,
}

/** The strict answer schema for `file_read`. It carries a relative path and a byte count, never the file's bytes. */
export const FILE_READ_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", minLength: 1 },
    chat: CHAT_SCHEMA,
    message_id: { type: "integer" },
    file: {
      type: "object",
      properties: {
        kind: { type: "string", enum: FETCHED_KINDS },
        name: { type: "string", minLength: 1 },
        mime: { type: "string", minLength: 1 },
        size: { type: "integer", minimum: 0 },
      },
      required: ["kind"],
      additionalProperties: false,
    },
    path: {
      type: "string",
      minLength: 1,
      description:
        "The saved file's path relative to the working folder: telegram-files/<alias>-<chat>-<message>-<index>-<safe name>.",
    },
    bytes: { type: "integer", minimum: 0 },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "chat", "message_id", "file", "path", "bytes", "trust"],
  additionalProperties: false,
}

function fallbackName(kind: FileKind): string {
  if (kind === "photo") return "file.jpg"
  if (kind === "sticker") return "file.webp"
  return "file.bin"
}

function keepTailBytes(name: string, maxBytes: number): string {
  const chars = Array.from(name)
  let bytes = 0
  let start = chars.length
  while (start > 0) {
    const char = chars[start - 1] as string
    const size = Buffer.byteLength(char, "utf8")
    if (bytes + size > maxBytes) break
    bytes += size
    start -= 1
  }
  return chars.slice(start).join("")
}

/** A safe file name from Telegram's untrusted file metadata: one plain component, no leading dot, at most 120 UTF-8 bytes. */
export function safeFileName(file: TelegramFile): string {
  const raw = typeof file.name === "string" ? file.name : ""
  const normalized = raw.normalize("NFC")
  const lastSeparator = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"))
  const base = normalized.slice(lastSeparator + 1)
  let name = base.replace(/[^A-Za-z0-9._\p{L}\p{N}\p{M}-]/gu, "_")
  name = name.replace(/^[._-]+/u, "")
  name = keepTailBytes(name, SAFE_NAME_BYTES)
  name = name.replace(/^[._-]+/u, "")
  name = name.replace(/[. ]+$/u, "")
  return name === "" ? fallbackName(file.kind) : name
}

function aliasPart(alias: string): string {
  return alias.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 40)
}

/** Build the saved file name and relative path inside `telegram-files/` from untrusted metadata. */
export function savedFileTarget(
  alias: string,
  chatId: string,
  messageId: number,
  index: number,
  file: TelegramFile,
): { readonly savedName: string; readonly relativePath: string } {
  const chatPart = chatId.startsWith("-") ? `n${chatId.slice(1)}` : chatId
  const savedName = `${aliasPart(alias)}-${chatPart}-${messageId}-${index}-${safeFileName(file)}`
  return { savedName, relativePath: `telegram-files/${savedName}` }
}

/** Explain why a file cannot be fetched (voice, video, animation), or undefined when allowed. */
export function neverFetched(file: TelegramFile): string | undefined {
  if (!FETCHED_KINDS.includes(file.kind)) {
    return `the file is a ${oneLine(String(file.kind), 60)} file, and this plugin never fetches voice or video`
  }
  if (typeof file.mime !== "string") return undefined
  const mime = file.mime.replace(INVISIBLE, "").trim()
  if (mime.toLowerCase().startsWith("video/")) {
    return `the file is a video (${oneLine(mime, 60)}), and this plugin never fetches voice or video`
  }
  return undefined
}

/** The TOO_LARGE refusal for a file over FILE_READ_LIMIT. */
export function tooLargeFor(bytes: number) {
  return failure(
    "TOO_LARGE",
    `the file is ${bytes} bytes, and this plugin fetches at most 20 MB (${FILE_READ_LIMIT} bytes)`,
    "Tell the person; they can open it in Telegram themselves.",
  )
}

function writeUnavailable() {
  return failure(
    "UNAVAILABLE",
    "the file could not be written to the working folder",
    "Check the folder can be written to, then try again.",
  )
}

function notPlainFolder() {
  return failure(
    "PERMISSION_DENIED",
    "telegram-files in the working folder is not a plain folder",
    "Remove or rename it, then try again.",
  )
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { readonly code?: unknown }).code === code
}

export async function writeSafely(root: string, savedName: string, relativePath: string, bytes: Uint8Array): Promise<void> {
  const folder = path.join(root, "telegram-files")
  try {
    await mkdir(folder, { mode: 0o700 })
  } catch (error) {
    if (!isErrno(error, "EEXIST")) throw writeUnavailable()
  }
  let folderInfo: Awaited<ReturnType<typeof lstat>>
  try {
    folderInfo = await lstat(folder)
  } catch {
    throw writeUnavailable()
  }
  if (folderInfo.isSymbolicLink() || !folderInfo.isDirectory()) throw notPlainFolder()
  let realFolder: string
  try {
    realFolder = await realpath(folder)
  } catch {
    throw writeUnavailable()
  }
  if (!isInside(root, realFolder)) throw notPlainFolder()
  const target = path.join(realFolder, savedName)
  if (path.basename(target) !== savedName) {
    throw failure("INPUT_INVALID", "the file name is not a plain file name", "Try again later, and tell the person if it repeats.")
  }
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(target, "wx", 0o600)
  } catch (error) {
    if (isErrno(error, "EEXIST")) {
      throw failure(
        "INPUT_INVALID",
        `the file was already fetched to ${relativePath}`,
        "Read it there, or move it away and fetch it again.",
      )
    }
    throw writeUnavailable()
  }
  try {
    await handle.writeFile(bytes)
  } catch {
    await handle.close().catch(() => undefined)
    await unlink(target).catch(() => undefined)
    throw writeUnavailable()
  }
  try {
    await handle.close()
  } catch {
    await unlink(target).catch(() => undefined)
    throw writeUnavailable()
  }
}

/** `file_read`: fetch one file of one Telegram message into `telegram-files` in the working folder. */
export function fileReadHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Fetch one file from one Telegram message into telegram-files in the working folder; 20 MB maximum; photo, document, audio or sticker only. Inputs: chat, message; optional file (default 0), account. Asks before fetching; never run the file. Not Slack, Messaging or GWS.",
    input: FILE_READ_INPUT,
    output: FILE_READ_SCHEMA,
    async run(raw, call) {
      const data = inputObject(raw, "file_read")
      checkKeys(data, ["chat", "message", "file"], "file_read")
      const reference = requiredText(data, "chat", 1, 200)
      const message = messageIdOf(data["message"])
      const index = optionalInteger(data, "file", 0, 99, 0)
      const root = await workingFolderOf(runtime)
      const port = runtime.provider
      const chat = await resolveChat(port, call.account, reference, call.signal)
      const found = await port.message(call.account, { chat: chat.id, id: message }, call.signal)
      if (found === undefined) throw noMessage(chat.id, message)
      const file = found.files[index]
      if (file === undefined) throw noFile(chat.id, message, index)
      const forbidden = neverFetched(file)
      if (forbidden !== undefined) {
        throw failure("INPUT_INVALID", forbidden, "Tell the person; they can play it in Telegram themselves.")
      }
      if (
        typeof file.size === "number" &&
        Number.isInteger(file.size) &&
        file.size >= 0 &&
        file.size > FILE_READ_LIMIT
      ) {
        throw tooLargeFor(file.size)
      }
      const bytes = await port.download(
        call.account,
        { chat: chat.id, id: message, index, maxBytes: FILE_READ_LIMIT },
        call.signal,
      )
      if (!(bytes instanceof Uint8Array)) {
        throw failure(
          "SCHEMA_VIOLATION",
          "Telegram answered a file this plugin cannot read",
          "Try again later, and tell the person if it repeats.",
        )
      }
      if (bytes.length > FILE_READ_LIMIT) throw tooLargeFor(bytes.length)
      const chatPart = chat.id.startsWith("-") ? `n${chat.id.slice(1)}` : chat.id
      const savedName = `${aliasPart(call.account)}-${chatPart}-${message}-${index}-${safeFileName(file)}`
      const relativePath = `telegram-files/${savedName}`
      const username = typeof chat.username === "string" ? chat.username.trim() : ""
      const fileMetadata = fileMetadataOf(file)
      const answer = {
        account: call.account,
        chat: {
          id: chat.id,
          kind: chat.kind,
          title: chat.title,
          ...(username === "" ? {} : { username }),
        },
        message_id: message,
        file: fileMetadata,
        path: relativePath,
        bytes: bytes.length,
        trust: TRUST,
      }
      await writeSafely(root, savedName, relativePath, bytes)
      return answer
    },
  }
}
