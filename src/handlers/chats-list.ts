/**
 * `chats_list`: the account's chats by recency as options, with unread counts and a cursor for older pages.
 *
 * The answer carries no message. A title is cut to 200 characters, and an empty title gives `@username` or the chat
 * id. `source`, when given, must be `chats`. Every answer is marked untrusted.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramChat } from "../provider/port.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkChatsSource, checkDigest, checkKeys, cursorBinding, cursorFor, cursorState, cutText, inputDigest, inputObject, optionalInteger, optionalText, stateNext } from "./inputs.ts"

const INPUT: JsonSchema = {
  type: "object",
  properties: {
    limit: { type: "integer", minimum: 1, maximum: 64, default: 50, description: "The most chats to return, 1 to 64. Default 50." },
    cursor: { type: "string", description: "The next cursor from the previous page." },
    source: { type: "string", description: 'The source this list is for: "chats".' },
  },
  additionalProperties: false,
}

export { INPUT as CHATS_LIST_INPUT }

/** The strict answer schema for `chats_list`. */
export const CHATS_LIST_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    options: {
      type: "array",
      items: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          label: { type: "string", maxLength: 200 },
          kind: { type: "string", enum: ["self", "user", "bot", "group", "supergroup", "channel"] },
          username: { type: "string", minLength: 1 },
          unread: { type: "integer", minimum: 0 },
          mentions: { type: "integer", minimum: 0 },
          lastMessageAt: { type: "string", minLength: 1 },
        },
        required: ["id", "label", "kind", "unread", "mentions"],
        additionalProperties: false,
      },
    },
    next: { type: "string", minLength: 1 },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["options", "trust"],
  additionalProperties: false,
}

function labelOf(chat: TelegramChat): string {
  const title = chat.title.trim()
  if (title !== "") return cutText(title, 200)
  const username = chat.username?.trim() ?? ""
  return username === "" ? chat.id : `@${username}`
}

function optionOf(chat: TelegramChat): Record<string, unknown> {
  const username = chat.username?.trim() ?? ""
  return {
    id: chat.id,
    label: labelOf(chat),
    kind: chat.kind,
    ...(username === "" ? {} : { username }),
    unread: chat.unread,
    mentions: chat.mentions,
    ...(chat.lastMessageAt === undefined ? {} : { lastMessageAt: new Date(chat.lastMessageAt * 1000).toISOString() }),
  }
}

/** `chats_list`: the account's chats by recency, with unread counts and a cursor for the next page. */
export function chatsListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List the account's Telegram chats by newest activity with unread and mention counts, reading no message. Optional: account, limit, cursor, source (chats). Use for Telegram, not Slack, Messaging or GWS.",
    input: INPUT,
    output: CHATS_LIST_SCHEMA,
    async run(input, call) {
      const data = inputObject(input, "chats_list")
      checkKeys(data, ["limit", "cursor", "source"], "chats_list")
      const limit = optionalInteger(data, "limit", 1, 64, 50)
      const cursor = optionalText(data, "cursor")
      const source = optionalText(data, "source")
      checkChatsSource(source, "chats_list")
      const binding = cursorBinding(runtime.manifest.plugin.name, "chats_list", call.account)
      const state = cursorState(binding, cursor)
      const digest = inputDigest({})
      if (state !== undefined) checkDigest(state, digest)
      const offset = state === undefined ? undefined : stateNext(state)
      let options: Array<Record<string, unknown>> = []
      let portNext: string | undefined
      let nextOffset = offset
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const page = await runtime.provider.chats(call.account, { limit, ...(nextOffset === undefined ? {} : { offset: nextOffset }) }, call.signal)
        options = page.chats.map(optionOf)
        portNext = page.next
        if (options.length > 0 || portNext === undefined) break
        nextOffset = portNext
      }
      return {
        options,
        ...(portNext === undefined ? {} : { next: cursorFor(binding, { next: portNext, digest }) }),
        trust: TRUST,
      }
    },
  }
}
