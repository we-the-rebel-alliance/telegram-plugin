/**
 * `scheduled_snapshot` for the `telegram.scheduled` snapshot source: upcoming scheduled messages as a contract `list`.
 *
 * Accepts an optional `chat` (chat id, `@username`, title or `me`) or `scope.chats` (1 to 16 chat ids); when omitted,
 * aggregates scheduled messages across up to 20 recently active writable chats, ordered soonest first and capped at the
 * contract `list` limit of 50 items. Writes nothing and marks nothing read.
 */
import { SourceError, TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramChat, TelegramScheduled } from "../provider/port.ts"
import { resolveChat } from "./chats.ts"
import { checkSource } from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, cutText, inputObject, optionalText } from "./inputs.ts"
import { screenedText } from "./screen.ts"
import { isoTimeOf, refuseInput } from "./shared.ts"

export const SCHEDULED_SOURCE = "scheduled"
const MAX_CHATS = 20
const MAX_LIST_ITEMS = 50
const MAX_SNAPSHOT_BYTES = 65536
const CANONICAL_CHAT_ID = /^-?[1-9]\d{0,19}$/

export const SCHEDULED_SNAPSHOT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    source: { type: "string", description: 'The source this snapshot is for: "scheduled".' },
    chat: {
      type: "string",
      minLength: 1,
      maxLength: 200,
      description: "Optional chat id, @username, title or me. Omit to aggregate across recent writable chats.",
    },
    scope: {
      type: "object",
      properties: {
        chats: {
          type: "array",
          minItems: 1,
          maxItems: 16,
          items: { type: "string", minLength: 1, maxLength: 34 },
          description: "Optional chat ids from chats_list whose scheduled messages to read.",
        },
      },
      additionalProperties: false,
      description: "Optional scope naming chats to read.",
    },
  },
  additionalProperties: false,
}

export const SCHEDULED_SNAPSHOT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", minLength: 1 },
    asOf: { type: "string", minLength: 1 },
    data: {
      type: "object",
      properties: {
        items: {
          type: "array",
          maxItems: MAX_LIST_ITEMS,
          items: {
            type: "object",
            properties: {
              id: { type: "string", minLength: 1, maxLength: 128 },
              text: { type: "string", maxLength: 200 },
              note: { type: "string", maxLength: 200 },
              due: { type: "string", minLength: 1 },
            },
            required: ["id", "text"],
            additionalProperties: false,
          },
        },
        editable: { type: "boolean" },
      },
      required: ["items", "editable"],
      additionalProperties: false,
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "asOf", "data", "trust"],
  additionalProperties: false,
}

function labelOf(chat: TelegramChat): string {
  const title = chat.title.trim()
  if (title !== "") return cutText(screenedText(title), 120)
  const username = chat.username?.trim() ?? ""
  return username === "" ? chat.id : `@${username}`
}

function parseScopeChats(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return undefined
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    refuseInput(['"scope" must be an object'])
  }
  const scope = raw as Record<string, unknown>
  checkKeys(scope, ["chats"], "scheduled_snapshot")
  const chats = scope["chats"]
  if (chats === undefined) refuseInput(['"scope" must name "chats"'])
  if (!Array.isArray(chats) || chats.length < 1 || chats.length > 16) {
    refuseInput(['"scope.chats" must hold 1 to 16 chat ids'])
  }
  const ids: string[] = []
  const seen = new Set<string>()
  for (const entry of chats) {
    if (typeof entry !== "string" || !CANONICAL_CHAT_ID.test(entry)) {
      refuseInput(['"scope.chats" entries must be canonical chat ids from chats_list'])
    }
    if (!seen.has(entry)) {
      seen.add(entry)
      ids.push(entry)
    }
  }
  return ids
}

function textOf(entry: TelegramScheduled): string {
  const screened = screenedText(entry.text).replace(/\s+/g, " ").trim()
  if (screened !== "") return cutText(screened, 200)
  const count = entry.files.length
  return count === 0 ? "(empty scheduled message)" : `[${count} ${count === 1 ? "file" : "files"}]`
}

/** `scheduled_snapshot`: upcoming scheduled Telegram messages as a contract `list` snapshot. */
export function scheduledSnapshotHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Read a list snapshot of upcoming scheduled Telegram messages for one chat, scoped chats, or recent writable chats. Optional: source (scheduled), chat, scope, account. Not Slack, Messaging or GWS.",
    input: SCHEDULED_SNAPSHOT_INPUT,
    output: SCHEDULED_SNAPSHOT_SCHEMA,
    async run(raw, call) {
      const input = inputObject(raw, "scheduled_snapshot")
      checkKeys(input, ["source", "chat", "scope"], "scheduled_snapshot")
      checkSource(optionalText(input, "source"), "scheduled_snapshot", SCHEDULED_SOURCE)
      const chatRef = optionalText(input, "chat")
      const scopeChats = parseScopeChats(input["scope"])
      if (chatRef !== undefined && scopeChats !== undefined) {
        refuseInput(['pass either "chat" or "scope", not both'])
      }
      const now = (runtime.now ?? Date.now)()
      const asOf = new Date(now).toISOString()
      const port = runtime.provider

      const targets: TelegramChat[] = []
      if (chatRef !== undefined) {
        targets.push(await resolveChat(port, call.account, chatRef, call.signal))
      } else if (scopeChats !== undefined) {
        for (const id of scopeChats) {
          targets.push(await resolveChat(port, call.account, id, call.signal))
        }
      } else {
        const page = await port.chats(call.account, { limit: 50 }, call.signal)
        for (const chat of page.chats) {
          if (chat.canSend === false) continue
          targets.push(chat)
          if (targets.length >= MAX_CHATS) break
        }
      }

      const entries: Array<{ readonly chat: TelegramChat; readonly entry: TelegramScheduled }> = []
      const explicit = chatRef !== undefined || scopeChats !== undefined
      for (const chat of targets) {
        try {
          const queue = await port.scheduled(call.account, { chat: chat.id }, call.signal)
          for (const entry of queue) entries.push({ chat, entry })
        } catch (error) {
          if (!explicit && error instanceof SourceError && (error.code === "PERMISSION_DENIED" || error.code === "INPUT_INVALID")) {
            continue
          }
          throw error
        }
      }

      entries.sort(
        (left, right) =>
          Math.floor(left.entry.sendAt) - Math.floor(right.entry.sendAt) ||
          left.entry.chatId.localeCompare(right.entry.chatId) ||
          left.entry.id - right.entry.id,
      )

      const items: Record<string, unknown>[] = []
      for (const { chat, entry } of entries.slice(0, MAX_LIST_ITEMS)) {
        const item = {
          id: `${entry.chatId}:${entry.id}`,
          text: textOf(entry),
          note: cutText(`${labelOf(chat)} (${entry.chatId})`, 200),
          due: isoTimeOf(entry.sendAt),
        }
        items.push(item)
        const candidate = {
          account: call.account,
          asOf,
          data: { items, editable: false },
          trust: TRUST,
        }
        if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > MAX_SNAPSHOT_BYTES) {
          items.pop()
          break
        }
      }

      return {
        account: call.account,
        asOf,
        data: {
          items,
          editable: false,
        },
        trust: TRUST,
      }
    },
  }
}
