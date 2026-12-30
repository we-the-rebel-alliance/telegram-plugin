/**
 * `inbox_snapshot` for the `telegram.inbox` snapshot source: unread Telegram chats as a contract `inbox`.
 *
 * Scans up to five pages of 100 dialogs and keeps chats with `unread > 0` or `mentions > 0`, sorted by most recent
 * activity first, up to the contract `inbox` maximum of 30 items. Reads no message content and marks nothing read.
 */
import { TRUST } from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import type { TelegramChat } from "../provider/port.ts"
import { checkSource } from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, cutText, inputObject, optionalText } from "./inputs.ts"
import { chatLink } from "./links.ts"
import { screenedText } from "./screen.ts"
import { isoTimeOf } from "./shared.ts"

export const INBOX_SOURCE = "inbox"
const MAX_CHAT_PAGES = 5
const MAX_INBOX_ITEMS = 30
const MAX_SNAPSHOT_BYTES = 65536

export const INBOX_SNAPSHOT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    source: { type: "string", description: 'The source this snapshot is for: "inbox".' },
  },
  additionalProperties: false,
}

export const INBOX_SNAPSHOT_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", minLength: 1 },
    asOf: { type: "string", minLength: 1 },
    data: {
      type: "object",
      properties: {
        unread: { type: ["integer", "null"], minimum: 0 },
        unit: { type: "string", maxLength: 20 },
        label: { type: "string", maxLength: 60 },
        items: {
          type: "array",
          maxItems: MAX_INBOX_ITEMS,
          items: {
            type: "object",
            properties: {
              id: { type: "string", minLength: 1, maxLength: 128 },
              title: { type: "string", maxLength: 120 },
              from: { type: "string", maxLength: 60 },
              preview: { type: "string", maxLength: 200 },
              at: { type: "string", minLength: 1 },
              count: { type: "integer", minimum: 0 },
              important: { type: "boolean" },
              url: { type: "string", maxLength: 2048 },
            },
            required: ["id", "title", "at"],
            additionalProperties: false,
          },
        },
      },
      required: ["unread", "items"],
      additionalProperties: false,
    },
    trust: { type: "string", enum: ["untrusted"] },
  },
  required: ["account", "asOf", "data", "trust"],
  additionalProperties: false,
}

function titleOf(chat: TelegramChat): string {
  const raw = chat.title.trim()
  if (raw !== "") return cutText(screenedText(raw), 120)
  const username = chat.username?.trim() ?? ""
  return username === "" ? chat.id : cutText(`@${username}`, 120)
}

function previewOf(chat: TelegramChat): string {
  const parts: string[] = []
  if (chat.unread > 0) parts.push(`${chat.unread} unread`)
  if (chat.mentions > 0) parts.push(`${chat.mentions} ${chat.mentions === 1 ? "mention" : "mentions"}`)
  if (chat.archived === true) parts.push("archived")
  if (chat.muted === true) parts.push("muted")
  return cutText(parts.join(", "), 200)
}

/** `inbox_snapshot`: unread Telegram chats as a contract `inbox` snapshot. */
export function inboxSnapshotHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Read an unread Telegram inbox snapshot listing chats with unread messages or mentions, reading no message content. Optional: source (inbox), account. Not Slack, Messaging or GWS.",
    input: INBOX_SNAPSHOT_INPUT,
    output: INBOX_SNAPSHOT_SCHEMA,
    async run(raw, call) {
      const input = inputObject(raw, "inbox_snapshot")
      checkKeys(input, ["source"], "inbox_snapshot")
      checkSource(optionalText(input, "source"), "inbox_snapshot", INBOX_SOURCE)
      const now = (runtime.now ?? Date.now)()
      const asOf = new Date(now).toISOString()

      const unreadChats: TelegramChat[] = []
      const seen = new Set<string>()
      let offset: string | undefined
      for (let pageIndex = 0; pageIndex < MAX_CHAT_PAGES; pageIndex += 1) {
        const page = await runtime.provider.chats(
          call.account,
          { limit: 100, ...(offset === undefined ? {} : { offset }) },
          call.signal,
        )
        for (const chat of page.chats) {
          if (seen.has(chat.id)) continue
          seen.add(chat.id)
          if (chat.unread > 0 || chat.mentions > 0) unreadChats.push(chat)
        }
        if (page.next === undefined) break
        offset = page.next
      }

      unreadChats.sort(
        (left, right) =>
          Number(right.mentions > 0) - Number(left.mentions > 0) ||
          (right.lastMessageAt ?? -1) - (left.lastMessageAt ?? -1) ||
          right.unread - left.unread ||
          left.id.localeCompare(right.id),
      )

      const totalUnread = unreadChats.reduce((sum, chat) => sum + Math.max(0, chat.unread), 0)
      const items: Record<string, unknown>[] = []
      for (const chat of unreadChats.slice(0, MAX_INBOX_ITEMS)) {
        const username = chat.username?.trim() ?? ""
        const url = chatLink(chat)
        const item: Record<string, unknown> = {
          id: chat.id,
          title: titleOf(chat),
          ...(username === "" ? {} : { from: cutText(`@${username}`, 60) }),
          preview: previewOf(chat),
          at: chat.lastMessageAt === undefined ? asOf : isoTimeOf(chat.lastMessageAt),
          count: Math.max(0, chat.unread),
          important: chat.mentions > 0,
          ...(url === undefined ? {} : { url }),
        }
        items.push(item)
        const candidate = {
          account: call.account,
          asOf,
          data: { unread: totalUnread, unit: "messages", label: "Telegram unread", items },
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
          unread: totalUnread,
          unit: "messages",
          label: "Telegram unread",
          items,
        },
        trust: TRUST,
      }
    },
  }
}
