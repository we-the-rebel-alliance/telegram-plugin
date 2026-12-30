/**
 * `chats_snapshot` for the `telegram.chats.list` snapshot source: the account's chats as a contract `table`.
 *
 * Columns: id, title, kind, username, unread, mentions, last_activity, archived, muted. Titles are screened for secrets
 * and cut to 200 characters, and rows are bounded to stay strictly within the 65,536-byte snapshot budget.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramChat } from "../provider/port.ts"
import { checkSource } from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, cutText, inputObject, optionalInteger, optionalText } from "./inputs.ts"
import { screenedText } from "./screen.ts"
import { isoTimeOf } from "./shared.ts"

export const CHATS_LIST_SOURCE = "chats-list"
const MAX_SNAPSHOT_BYTES = 65536

export const CHATS_SNAPSHOT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    source: { type: "string", description: 'The source this snapshot is for: "chats-list".' },
    limit: { type: "integer", minimum: 1, maximum: 100, default: 50, description: "The most chats to include, 1 to 100. Default 50." },
  },
  additionalProperties: false,
}

const COLUMNS = [
  { key: "id", label: "Chat id" },
  { key: "title", label: "Title" },
  { key: "kind", label: "Kind" },
  { key: "username", label: "Username" },
  { key: "unread", label: "Unread" },
  { key: "mentions", label: "Mentions" },
  { key: "last_activity", label: "Last activity" },
  { key: "archived", label: "Archived" },
  { key: "muted", label: "Muted" },
] as const

export const CHATS_SNAPSHOT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", minLength: 1 },
    asOf: { type: "string", minLength: 1 },
    data: {
      type: "object",
      properties: {
        columns: {
          type: "array",
          items: {
            type: "object",
            properties: {
              key: { type: "string", minLength: 1 },
              label: { type: "string", maxLength: 40 },
            },
            required: ["key", "label"],
            additionalProperties: false,
          },
        },
        rows: {
          type: "array",
          items: { type: "object" },
        },
        asOf: { type: "string", minLength: 1 },
        rowCount: { type: "integer", minimum: 0 },
        truncated: { type: "boolean" },
      },
      required: ["columns", "rows", "asOf", "rowCount", "truncated"],
      additionalProperties: false,
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "asOf", "data", "trust"],
  additionalProperties: false,
}

function titleOf(chat: TelegramChat): string {
  const raw = chat.title.trim()
  if (raw !== "") return cutText(screenedText(raw), 200)
  const username = chat.username?.trim() ?? ""
  return username === "" ? chat.id : `@${username}`
}

function rowOf(chat: TelegramChat): Record<string, string | number | boolean | null> {
  const username = chat.username?.trim() ?? ""
  return {
    id: chat.id,
    title: titleOf(chat),
    kind: chat.kind,
    username: username === "" ? null : username,
    unread: chat.unread,
    mentions: chat.mentions,
    last_activity: chat.lastMessageAt === undefined ? null : isoTimeOf(chat.lastMessageAt),
    archived: chat.archived === true,
    muted: chat.muted === true,
  }
}

/** `chats_snapshot`: the account's chats as a contract `table` snapshot. */
export function chatsSnapshotHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Read a table snapshot of the account's Telegram chats (id, title, kind, username, unread, mentions, last_activity, archived, muted). Optional: source (chats-list), limit, account. Not Slack, Messaging or GWS.",
    input: CHATS_SNAPSHOT_INPUT,
    output: CHATS_SNAPSHOT_SCHEMA,
    async run(raw, call) {
      const input = inputObject(raw, "chats_snapshot")
      checkKeys(input, ["source", "limit"], "chats_snapshot")
      checkSource(optionalText(input, "source"), "chats_snapshot", CHATS_LIST_SOURCE)
      const limit = optionalInteger(input, "limit", 1, 100, 50)
      const now = (runtime.now ?? Date.now)()
      const asOf = new Date(now).toISOString()

      const page = await runtime.provider.chats(call.account, { limit }, call.signal)
      const allRows = page.chats.map(rowOf)
      let truncated = page.next !== undefined
      const rows: Record<string, string | number | boolean | null>[] = []
      for (const row of allRows) {
        rows.push(row)
        const candidate = {
          account: call.account,
          asOf,
          data: { columns: [...COLUMNS], rows, asOf, rowCount: rows.length, truncated },
          trust: TRUST,
        }
        if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > MAX_SNAPSHOT_BYTES) {
          rows.pop()
          truncated = true
          break
        }
      }
      return {
        account: call.account,
        asOf,
        data: {
          columns: [...COLUMNS],
          rows,
          asOf,
          rowCount: rows.length,
          truncated,
        },
        trust: TRUST,
      }
    },
  }
}
