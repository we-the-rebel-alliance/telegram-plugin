/**
 * The own-message and own-scheduled checks and the `changed` nudge shared by the change pairs.
 *
 * An account may change only the messages and scheduled messages its own Telegram user sent. Both conditions are
 * needed: `out` must be true and the sender must be the signed-in user. A group administrator's sign-in may delete
 * other people's messages at Telegram, and this plugin never does.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText } from "../cut.ts"
import { failure } from "../errors.ts"
import type { TelegramMessage, TelegramPort, TelegramScheduled, TelegramUser } from "../provider/port.ts"
import { noMessage, noScheduled } from "../provider/telegram.ts"
import { CHATS_CAPABILITY, DIRECT_CAPABILITY } from "./capabilities.ts"

/**
 * Read one message and return it only when the account's own Telegram user sent it. Both `out: true` and
 * `from.id === user.id` are required: a group administrator's sign-in may delete other people's messages at Telegram,
 * and this plugin never does.
 */
export async function ownMessage(
  port: TelegramPort,
  alias: string,
  user: TelegramUser,
  where: { readonly chat: string; readonly id: number },
  signal?: AbortSignal,
): Promise<TelegramMessage> {
  const message = await port.message(alias, { chat: where.chat, id: where.id }, signal)
  if (message === undefined) throw noMessage(where.chat, where.id)
  if (message.out !== true || message.from?.id !== user.id) {
    throw failure(
      "PERMISSION_DENIED",
      `the message ${where.id} in the chat ${cutText(where.chat, 60)} was not sent by this account's Telegram user, and this plugin changes only the account's own messages`,
      "Ask its sender to change it, or let the person do it in Telegram.",
    )
  }
  return message
}

/**
 * Read one chat's schedule queue and return the entry whose id is `where.id`, only when the account's own Telegram
 * user scheduled it. Both `out: true` and `from.id === user.id` are required.
 */
export async function ownScheduled(
  port: TelegramPort,
  alias: string,
  user: TelegramUser,
  where: { readonly chat: string; readonly id: number },
  signal?: AbortSignal,
): Promise<TelegramScheduled> {
  const queue = await port.scheduled(alias, { chat: where.chat }, signal)
  const entry = queue.find((item) => item.id === where.id)
  if (entry === undefined) throw noScheduled(where.chat, where.id)
  if (entry.out !== true || entry.from?.id !== user.id) {
    throw failure(
      "PERMISSION_DENIED",
      `the scheduled message ${where.id} in the chat ${cutText(where.chat, 60)} was not scheduled by this account's Telegram user, and this plugin changes only the account's own messages`,
      "Ask the person who scheduled it, or let the person do it in Telegram.",
    )
  }
  return entry
}

/** Emit `changed` for the affected capabilities after a write. */
export async function changedFor(call: MethodCall, chatId: string, userId: string, reason: string): Promise<void> {
  await call.bus.emit("changed", { capability: CHATS_CAPABILITY, account: call.account, reason })
  if (!chatId.startsWith("-") && chatId !== userId) {
    await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason })
  }
}
