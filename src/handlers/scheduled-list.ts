/**
 * `scheduled_list`: one chat's schedule queue, soonest first.
 *
 * The chat is resolved by the documented matching rules, so the guarded port keeps the login-code service chat out of
 * the answer. The queue is read whole in one call: Telegram's method has no offset and no limit. Every entry is marked
 * `mine` only when the account's own Telegram user scheduled it: `out` is true and its sender is the signed-in user.
 * The handler writes nothing and marks nothing read.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramScheduled, TelegramUser } from "../provider/port.ts"
import { screenedText } from "./screen.ts"
import type { HandlerRuntime } from "./index.ts"
import { resolveChat } from "./chats.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { isoTimeOf } from "./shared.ts"

const INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: { type: "string", minLength: 1, maxLength: 200, description: "The chat id, @username, title or me." },
  },
  required: ["chat"],
  additionalProperties: false,
}

export { INPUT as SCHEDULED_LIST_INPUT }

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

const FILE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    kind: { type: "string", enum: ["photo", "document", "audio", "voice", "video", "video_note", "sticker", "animation"] },
    name: { type: "string", minLength: 1 },
    mime: { type: "string", minLength: 1 },
    size: { type: "integer", minimum: 0 },
  },
  required: ["kind"],
  additionalProperties: false,
}

/** The strict answer schema for `scheduled_list`. */
export const SCHEDULED_LIST_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    chat: CHAT_SCHEMA,
    scheduled: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "integer" },
          send_at: { type: "string", minLength: 1 },
          mine: { type: "boolean" },
          text: { type: "string" },
          files: { type: "array", minItems: 1, items: FILE_SCHEMA },
        },
        required: ["id", "send_at", "mine", "text"],
        additionalProperties: false,
      },
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["chat", "scheduled", "trust"],
  additionalProperties: false,
}

function optionalText(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function scheduledOf(entry: TelegramScheduled, user: TelegramUser): Record<string, unknown> {
  const files = entry.files.map((file) => {
    const name = optionalText(file.name)
    const mime = optionalText(file.mime)
    return {
      kind: file.kind,
      ...(name === undefined ? {} : { name }),
      ...(mime === undefined ? {} : { mime }),
      ...(file.size === undefined ? {} : { size: file.size }),
    }
  })
  return {
    id: entry.id,
    send_at: isoTimeOf(entry.sendAt),
    mine: entry.out === true && entry.from?.id === user.id,
    text: screenedText(entry.text),
    ...(files.length === 0 ? {} : { files }),
  }
}

/** `scheduled_list`: one chat's whole schedule queue, soonest first. It never marks the chat read. */
export function scheduledListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List one Telegram chat's whole schedule queue soonest first, reading no message. Inputs: chat (id, @username, title or me); optional account. Ids are scheduled ids for plan_schedule_cancel, not message ids. Not Slack, Messaging or GWS.",
    input: INPUT,
    output: SCHEDULED_LIST_SCHEMA,
    async run(raw, call) {
      const data = inputObject(raw, "scheduled_list")
      checkKeys(data, ["chat"], "scheduled_list")
      const reference = requiredText(data, "chat", 1, 200)
      const port = runtime.provider
      const chat = await resolveChat(port, call.account, reference, call.signal)
      const user = await port.user(call.account, call.signal)
      const queue = await port.scheduled(call.account, { chat: chat.id }, call.signal)
      const ordered = [...queue].sort(
        (left, right) => Math.floor(left.sendAt) - Math.floor(right.sendAt) || left.id - right.id,
      )
      const username = chat.username?.trim() ?? ""
      return {
        chat: {
          id: chat.id,
          kind: chat.kind,
          title: chat.title,
          ...(username === "" ? {} : { username }),
        },
        scheduled: ordered.map((entry) => scheduledOf(entry, user)),
        trust: TRUST,
      }
    },
  }
}
