/**
 * Remembers that Telegram accepted a text message.
 *
 * After Telegram accepts a message to a private chat, the library may still ask Telegram about the people in it. When
 * that later question fails, its error must not look like a refusal of the message, which has already been sent.
 */
import { AsyncLocalStorage } from "node:async_hooks"
import type { RpcCallMiddleware } from "@mtcute/core"

/** Telegram's own answer to the send, once it accepted the message. */
export interface AcceptedSend {
  answer?: unknown
}

const sending = new AsyncLocalStorage<AcceptedSend>()

/** Run one text send so that `held.answer` is set as soon as Telegram accepted the message. */
export function trackSend<T>(held: AcceptedSend, run: () => Promise<T>): Promise<T> {
  return sending.run(held, run)
}

/** The middleware that sees every answer and keeps the one that accepted a tracked message. */
export const rememberAccepted: RpcCallMiddleware = async (ctx, next) => {
  const answer = await next(ctx)
  const held = sending.getStore()
  const kind = (answer as { readonly _?: unknown } | undefined)?._
  if (held !== undefined && ctx.request._ === "messages.sendMessage" && kind !== "mt_rpc_error") held.answer = answer
  return answer
}
