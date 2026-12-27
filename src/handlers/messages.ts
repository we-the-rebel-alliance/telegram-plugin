/** The message answer shape every content read shares, and the thread key helpers. */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { screenedText } from "./screen.ts"
import type { FileKind, TelegramFile, TelegramMessage } from "../provider/port.ts"

const FILE_KINDS: readonly FileKind[] = ["photo", "document", "audio", "voice", "video", "video_note", "sticker", "animation"]

/** The strict answer schema for one message. It carries file metadata only, never file bytes, a path, a URL or a file id. */
export const MESSAGE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "integer", minimum: 0 },
    chat: { type: "string", minLength: 1 },
    at: { type: "string", minLength: 1 },
    out: { type: "boolean" },
    from: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        name: { type: "string", minLength: 1 },
        username: { type: "string", minLength: 1 },
      },
      required: ["id"],
      additionalProperties: false,
    },
    text: { type: "string" },
    replyTo: { type: "integer", minimum: 0 },
    thread: { type: "string", minLength: 1 },
    replies: { type: "integer", minimum: 0 },
    mentioned: { type: "boolean", enum: [true] },
    files: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          kind: { type: "string", enum: FILE_KINDS },
          name: { type: "string", minLength: 1 },
          mime: { type: "string", minLength: 1 },
          size: { type: "integer", minimum: 0 },
        },
        required: ["kind"],
        additionalProperties: false,
      },
    },
  },
  required: ["id", "chat", "at", "out", "text"],
  additionalProperties: false,
}

/** The thread key for a top message: `telegram-thread:<chat id>:<top message id>`. */
export function threadKey(chatId: string, id: number): string {
  return `telegram-thread:${chatId}:${id}`
}

const THREAD_KEY = /^telegram-thread:(-?[1-9]\d*):([1-9]\d*)$/

/** The chat id and top message id a thread key names, or undefined for any other string. */
export function threadOf(key: unknown): { readonly chatId: string; readonly id: number } | undefined {
  const match = typeof key === "string" ? THREAD_KEY.exec(key) : null
  if (match === null) return undefined
  const id = Number(match[2])
  if (!Number.isSafeInteger(id)) return undefined
  return { chatId: match[1] as string, id }
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

/** One file's metadata in the answer shape every content read uses. It never carries bytes or a path. */
export function fileMetadataOf(file: TelegramFile): Record<string, unknown> {
  const fileName = optionalText(file.name)
  const mime = optionalText(file.mime)
  const size = typeof file.size === "number" && Number.isInteger(file.size) && file.size >= 0 ? file.size : undefined
  return {
    kind: file.kind,
    ...(fileName === undefined ? {} : { name: fileName }),
    ...(mime === undefined ? {} : { mime }),
    ...(size === undefined ? {} : { size }),
  }
}

/** One message in the answer shape every content read uses. */
export function messageOf(message: TelegramMessage): Record<string, unknown> {
  const name = optionalText(message.from?.name)
  const username = optionalText(message.from?.username)
  const topId = message.threadId ?? (message.replies !== undefined && message.replies > 0 ? message.id : undefined)
  const files = message.files.map(fileMetadataOf)
  return {
    id: message.id,
    chat: message.chatId,
    at: new Date(message.date * 1000).toISOString(),
    out: message.out,
    ...(message.from === undefined
      ? {}
      : {
          from: {
            id: message.from.id,
            ...(name === undefined ? {} : { name }),
            ...(username === undefined ? {} : { username }),
          },
        }),
    text: screenedText(message.text),
    ...(message.replyToId === undefined ? {} : { replyTo: message.replyToId }),
    ...(topId === undefined ? {} : { thread: threadKey(message.chatId, topId) }),
    ...(message.replies === undefined ? {} : { replies: message.replies }),
    ...(message.mentioned ? { mentioned: true } : {}),
    ...(files.length === 0 ? {} : { files }),
  }
}
