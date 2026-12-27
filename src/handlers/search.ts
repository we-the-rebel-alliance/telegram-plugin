/**
 * `search`: messages in one chat or across every chat, newest first.
 *
 * `chat`, `since`, `until` and `from` work as in `chat_read`. `from` without `chat` is refused because a search across
 * chats has no sender filter. The cursor carries the port's next value and a digest of the query and filters.
 */
import { SourceError, TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerRuntime } from "./index.ts"
import { resolveChat, resolveSender } from "./chats.ts"
import { checkDigest, checkKeys, cursorBinding, cursorFor, cursorState, inputDigest, inputObject, optionalInteger, optionalText, stateNext, timeWindow } from "./inputs.ts"
import { messageOf, MESSAGE_SCHEMA } from "./messages.ts"
import { refuseInput } from "./shared.ts"

const INPUT: JsonSchema = {
  type: "object",
  properties: {
    query: { type: "string", minLength: 1, maxLength: 256, description: "The text to search for, 1 to 256 characters after trim." },
    chat: { type: "string", minLength: 1, maxLength: 200, description: "The chat id, @username, title or me to search inside." },
    from: { type: "string", description: "A sender: me, a numeric user id or an @username. Needs chat." },
    since: { type: "string", description: "The oldest time to include: an ISO date or date-time. A bare date is the start of that UTC day." },
    until: { type: "string", description: "The newest time to include: an ISO date or date-time. A bare date is the end of that UTC day." },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 20, description: "The most messages to return, 1 to 100. Default 20." },
    cursor: { type: "string", description: "The next cursor from the previous page." },
  },
  required: ["query"],
  additionalProperties: false,
}

export { INPUT as SEARCH_INPUT }

/** The strict answer schema for `search`. */
export const SEARCH_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    messages: { type: "array", items: MESSAGE_SCHEMA },
    next: { type: "string", minLength: 1 },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["messages", "trust"],
  additionalProperties: false,
}

/** `search`: search messages inside one Telegram chat or across the account's chats, newest first. */
export function searchHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Search Telegram messages in one chat or across the account's chats, newest first. Inputs: query; optional chat, from (needs chat), since, until, limit, cursor, account. Use for Telegram, not Slack, Messaging or GWS.",
    input: INPUT,
    output: SEARCH_SCHEMA,
    async run(input, call) {
      const data = inputObject(input, "search")
      checkKeys(data, ["query", "chat", "from", "since", "until", "limit", "cursor"], "search")
      const rawQuery = data.query
      if (rawQuery === undefined) refuseInput(['"query" is required'])
      if (typeof rawQuery !== "string") refuseInput(['"query" must be text'])
      if (rawQuery.length > 256) refuseInput(['"query" must be 1 to 256 characters after trim'])
      const query = rawQuery.trim()
      if (query.length < 1) refuseInput(['"query" must be 1 to 256 characters after trim'])
      const chatReference = optionalText(data, "chat")
      if (chatReference !== undefined && (chatReference.length < 1 || chatReference.length > 200)) {
        refuseInput(['"chat" must be 1 to 200 characters'])
      }
      const fromReference = optionalText(data, "from")
      const limit = optionalInteger(data, "limit", 1, 100, 20)
      const cursor = optionalText(data, "cursor")
      const window = timeWindow(data)
      if (fromReference !== undefined && chatReference === undefined) {
        throw new SourceError({
          code: "INPUT_INVALID",
          what: "search across every chat cannot filter by sender",
          next: "Pass chat with from.",
        })
      }
      const binding = cursorBinding(runtime.manifest.plugin.name, "search", call.account)
      const state = cursorState(binding, cursor)
      const offset = state === undefined ? undefined : stateNext(state)
      const chat = chatReference === undefined ? undefined : await resolveChat(runtime.provider, call.account, chatReference, call.signal)
      const fromId = fromReference === undefined ? undefined : await resolveSender(runtime.provider, call.account, fromReference, call.signal)
      const digest = inputDigest({
        ...(chat === undefined ? {} : { chat: chat.id }),
        query,
        ...(fromId === undefined ? {} : { from: fromId }),
        ...(window.since === undefined ? {} : { since: window.since }),
        ...(window.until === undefined ? {} : { until: window.until }),
      })
      if (state !== undefined) checkDigest(state, digest)
      const page = await runtime.provider.search(
        call.account,
        {
          query,
          ...(chat === undefined ? {} : { chat: chat.id }),
          ...(fromId === undefined ? {} : { fromId }),
          ...(window.since === undefined ? {} : { since: window.since }),
          ...(window.until === undefined ? {} : { until: window.until }),
          limit,
          ...(offset === undefined ? {} : { offset }),
        },
        call.signal,
      )
      return {
        messages: page.messages.map(messageOf),
        ...(page.next === undefined ? {} : { next: cursorFor(binding, { next: page.next, digest }) }),
        trust: TRUST,
      }
    },
  }
}
