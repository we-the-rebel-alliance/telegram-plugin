/**
 * The own-message check and the `changed` nudge shared by the edit and delete pairs.
 *
 * An account may change only the messages its own Telegram user sent. Both conditions are needed: `out` must be true
 * and the sender must be the signed-in user. A group administrator's sign-in may delete other people's messages at
 * Telegram, and this plugin never does.
 */
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText } from "../cut.ts"
import { failure } from "../errors.ts"
import type { TelegramMessage, TelegramPort, TelegramUser } from "../provider/port.ts"
import { noMessage } from "../provider/telegram.ts"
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
  _action: "edit" | "delete",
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

/** Emit `changed` for the affected capabilities after an edit or delete. */
export async function changedFor(call: MethodCall, chatId: string, userId: string, reason: string): Promise<void> {
  await call.bus.emit("changed", { capability: CHATS_CAPABILITY, account: call.account, reason })
  if (!chatId.startsWith("-") && chatId !== userId) {
    await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason })
  }
}
