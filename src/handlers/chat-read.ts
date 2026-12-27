/**
 * `chat_read`: one chat's messages, newest first, with a cursor for older pages.
 *
 * The chat is resolved by the documented matching rules. `since` and `until` are inclusive, and a bare date means the
 * start of that UTC day for `since` and the end of it for `until`. `from` is `me`, a numeric user id or an `@username`.
 * The handler asks for `limit + 1` messages to learn whether an older message exists, and it never marks anything read.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerRuntime } from "./index.ts"
import { resolveChat, resolveSender } from "./chats.ts"
import { checkDigest, checkKeys, cursorBinding, cursorFor, cursorState, inputDigest, inputObject, optionalInteger, optionalText, requiredText, stateLastId, timeWindow } from "./inputs.ts"
import { messageOf, MESSAGE_SCHEMA } from "./messages.ts"

const INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: { type: "string", minLength: 1, maxLength: 200, description: "The chat id, @username, title or me." },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 50, description: "The most messages to return, 1 to 100. Default 50." },
    cursor: { type: "string", description: "The next cursor from the previous page." },
    since: { type: "string", description: "The oldest time to include: an ISO date or date-time. A bare date is the start of that UTC day." },
    until: { type: "string", description: "The newest time to include: an ISO date or date-time. A bare date is the end of that UTC day." },
    from: { type: "string", description: "A sender: me, a numeric user id or an @username." },
  },
  required: ["chat"],
  additionalProperties: false,
}

export { INPUT as CHAT_READ_INPUT }

/** The strict answer schema for `chat_read`. */
export const CHAT_READ_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    chat: {
      type: "object",
      properties: {
        id: { type: "string", minLength: 1 },
        kind: { type: "string", enum: ["self", "user", "bot", "group", "supergroup", "channel"] },
        title: { type: "string" },
        username: { type: "string", minLength: 1 },
      },
      required: ["id", "kind", "title"],
      additionalProperties: false,
    },
    messages: { type: "array", items: MESSAGE_SCHEMA },
    next: { type: "string", minLength: 1 },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["chat", "messages", "trust"],
  additionalProperties: false,
}

/** `chat_read`: one chat's messages, newest first, with a cursor for older pages. It never marks the chat read. */
export function chatReadHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Read one Telegram chat's messages newest first without marking it read. Inputs: chat (id, @username, title or me); optional account, limit, cursor, since, until, from. Use for Telegram, not Slack, Messaging or GWS.",
    input: INPUT,
    output: CHAT_READ_SCHEMA,
    async run(input, call) {
      const data = inputObject(input, "chat_read")
      checkKeys(data, ["chat", "limit", "cursor", "since", "until", "from"], "chat_read")
      const chatReference = requiredText(data, "chat", 1, 200)
      const limit = optionalInteger(data, "limit", 1, 100, 50)
      const cursor = optionalText(data, "cursor")
      const fromReference = optionalText(data, "from")
      const window = timeWindow(data)
      const binding = cursorBinding(runtime.manifest.plugin.name, "chat_read", call.account)
      const state = cursorState(binding, cursor)
      const beforeId = state === undefined ? undefined : stateLastId(state)
      const chat = await resolveChat(runtime.provider, call.account, chatReference, call.signal)
      const fromId = fromReference === undefined ? undefined : await resolveSender(runtime.provider, call.account, fromReference, call.signal)
      const digest = inputDigest({ chat: chat.id, ...(fromId === undefined ? {} : { from: fromId }), ...(window.since === undefined ? {} : { since: window.since }), ...(window.until === undefined ? {} : { until: window.until }) })
      if (state !== undefined) checkDigest(state, digest)
      const found = await runtime.provider.history(
        call.account,
        {
          chat: chat.id,
          limit: limit + 1,
          ...(beforeId === undefined ? {} : { beforeId }),
          ...(window.since === undefined ? {} : { since: window.since }),
          ...(window.until === undefined ? {} : { until: window.until }),
          ...(fromId === undefined ? {} : { fromId }),
        },
        call.signal,
      )
      const messages = found.slice(0, limit)
      const next =
        found.length > limit
          ? cursorFor(binding, { lastId: (messages[messages.length - 1] as { readonly id: number }).id, digest })
          : undefined
      const username = chat.username?.trim() ?? ""
      return {
        chat: {
          id: chat.id,
          kind: chat.kind,
          title: chat.title,
          ...(username === "" ? {} : { username }),
        },
        messages: messages.map(messageOf),
        ...(next === undefined ? {} : { next }),
        trust: TRUST,
      }
    },
  }
}
