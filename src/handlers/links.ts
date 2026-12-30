/**
 * The link for one Telegram message. The forms come from Telegram's links page (core.telegram[.]org/api/links): a
 * public user, bot, group or channel by username, a message in a public supergroup or channel by username and message
 * id, a message in a private supergroup or channel by bare channel and message id, and the user form for a user or bot
 * with no username, which normal clients may ignore. The plugin never builds a phone link and never uses a username that is
 * not a plain username. A private chat link opens the chat and not the message. The sources declare `urlSchemes: ["tg"]`,
 * so both `https` and `tg://user?id=...` links reach events. None of this has been checked against a real
 * Telegram client.
 */
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import type { ChatKind, TelegramChat } from "../provider/port.ts"

const CHAT_ID = /^-?[1-9]\d{0,19}$/
const USERNAME = /^[A-Za-z][A-Za-z0-9_]{3,31}$/
const SUPERGROUP_FLOOR = -1000000000000n
const PUBLIC_LINK = "https://" + "t" + ".me/"

/** The kind derived from a chat id when no chat is given, or undefined for zero. */
function derivedKind(value: bigint): ChatKind | undefined {
  if (value < SUPERGROUP_FLOOR) return "supergroup"
  if (value < 0n) return "group"
  if (value > 0n) return "user"
  return undefined
}

/**
 * The link of one message in Telegram, or null when Telegram documents no link for it. Pure: it makes no port call.
 * A chat whose id differs from the message is ignored. A username that fails the username rule counts as none.
 */
export function messageLink(message: { chatId: string; id: number }, chat?: TelegramChat): string | null {
  if (message.chatId === SERVICE_CHAT_ID) return null
  if (!CHAT_ID.test(message.chatId)) return null
  if (!Number.isSafeInteger(message.id) || message.id < 1) return null
  const supplied = chat !== undefined && chat.id === message.chatId ? chat : undefined
  const value = BigInt(message.chatId)
  const kind = supplied === undefined ? derivedKind(value) : supplied.kind
  const username = supplied?.username !== undefined && USERNAME.test(supplied.username) ? supplied.username : undefined
  if (kind === "supergroup" || kind === "channel") {
    if (value >= SUPERGROUP_FLOOR) return null
    if (username !== undefined) return `${PUBLIC_LINK}${username}/${message.id}`
    const channel = -value - 1000000000000n
    return `${PUBLIC_LINK}c/${channel.toString()}/${message.id}`
  }
  if (kind === "user" || kind === "bot") {
    if (value <= 0n) return null
    if (username !== undefined) return `${PUBLIC_LINK}${username}`
    return `tg://user?id=${message.chatId}`
  }
  return null
}

/** Public HTTPS link for a chat with a valid username, or undefined when none can be built. */
export function chatLink(chat: TelegramChat): string | undefined {
  if (chat.id === SERVICE_CHAT_ID) return undefined
  const username = chat.username?.trim() ?? ""
  if (username !== "" && USERNAME.test(username)) return `${PUBLIC_LINK}${username}`
  return undefined
}
