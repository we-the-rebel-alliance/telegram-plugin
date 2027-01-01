/**
 * `saved_list` for the `saved` source: the account's personal Saved Messages chat, oldest first.
 *
 * Reads the signed-in user's own Saved Messages chat (`chat.id === user.id`) in ascending message id order with
 * effective dates, secret screening and strict page byte budgets. Takes no scope; cursors are bound to the plugin,
 * source, account and owner digest, and keep only the time and last message id, never the redundant owner chat id.
 */
import {
  EVENTS_LIST_INPUT_SCHEMA,
  PAGE_SCHEMA,
  SourceError,
  eventsListResult,
  startTime,
  type SourceEvent,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { packageName } from "../manifest.ts"
import type { TelegramChat, TelegramMessage, TelegramPort } from "../provider/port.ts"
import {
  SAVED_SOURCE,
  assertPageFits,
  checkCursorOwner,
  checkSource,
  decodeCursor,
  effectiveMessages,
  encodeCursor,
  fitPageItems,
  isAfterPosition,
  messageEvent,
  pageExtras,
  parsePageInput,
  parseSavedPosition,
  savedPositionState,
  screenMessageEvents,
  type Position,
} from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { ownerOf } from "./shared.ts"

async function runSaved(
  plugin: string,
  clock: () => number,
  provider: TelegramPort,
  request: ReturnType<typeof parsePageInput>,
  call: MethodCall,
) {
  const binding = {
    plugin,
    source: SAVED_SOURCE,
    account: call.account,
  }
  const cursor = decodeCursor(binding, request.cursor, "saved_list")
  const user = await provider.user(call.account, call.signal)
  const owner = ownerOf(user)
  const state = cursor === undefined ? undefined : checkCursorOwner(cursor, owner, "saved_list")
  const now = clock()
  const restored = state === undefined ? undefined : parseSavedPosition(state, "saved_list")
  const position: Position =
    restored === undefined
      ? { t: Math.floor(startTime(request, now) / 1000) }
      : restored.i === undefined
        ? { t: restored.t }
        : { t: restored.t, c: user.id, i: restored.i }
  const afterCursor = position.i !== undefined

  const savedChat: TelegramChat = {
    id: user.id,
    kind: "self",
    title: "Saved Messages",
    ...(user.username === undefined ? {} : { username: user.username }),
    unread: 0,
    mentions: 0,
  }
  const query: { readonly since: number } | { readonly afterId: number } =
    afterCursor && position.i !== undefined ? { afterId: position.i } : { since: position.t }

  let found: readonly TelegramMessage[]
  try {
    found = await provider.newer(
      call.account,
      { chat: user.id, limit: request.limit + 1, ...query },
      call.signal,
    )
  } catch (error) {
    if (error instanceof SourceError && error.code === "INPUT_INVALID") {
      throw new SourceError({
        code: "INPUT_INVALID",
        what: "the account's Saved Messages chat could not be read",
        next: "Check Saved Messages in Telegram, then try again.",
      })
    }
    throw error
  }
  const eligible = effectiveMessages(found, afterCursor ? { floor: position.t } : {})
  const anyFull = found.length > request.limit && eligible.length > 0

  const listed: Array<{
    readonly message: TelegramMessage
    readonly event: SourceEvent
    readonly at: number
  }> = []
  for (const item of eligible) {
    const order = { date: item.at, chatId: item.message.chatId, id: item.message.id }
    if (afterCursor && !isAfterPosition(order, position)) continue
    listed.push({
      message: item.message,
      event: messageEvent(SAVED_SOURCE, call.account, item.message, true, savedChat),
      at: item.at,
    })
  }

  const screened = screenMessageEvents(listed)
  const selected = fitPageItems(listed, screened.refusedById, request.limit, 65536, "saved_list", [], request.limit)
  const lastItem = selected.consumed > 0 ? listed[selected.consumed - 1] : undefined
  const nextPosition: Position =
    lastItem === undefined
      ? position
      : { t: lastItem.at, c: lastItem.message.chatId, i: lastItem.message.id }
  const encoded = encodeCursor(binding, savedPositionState(nextPosition), "saved_list", owner)
  const more = selected.consumed < listed.length || anyFull
  const extras = pageExtras(packageName, now, undefined, selected.refused)
  return assertPageFits(
    eventsListResult({ source: SAVED_SOURCE, account: call.account, owner }, selected.events, encoded, more, extras),
    65536,
    "saved_list",
  )
}

/** `saved_list`: the account's personal Saved Messages feed, oldest first. */
export function savedListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "List messages in the account's personal Telegram Saved Messages chat, oldest first. Optional: source (saved), cursor, since, limit, account. Not Slack, Messaging or GWS.",
    input: EVENTS_LIST_INPUT_SCHEMA,
    output: PAGE_SCHEMA,
    async run(input, call) {
      const request = parsePageInput(input, {}, "saved_list")
      checkSource(request.source, "saved_list", SAVED_SOURCE)
      return runtime.provider.withSession(call.account, call.signal, (provider: TelegramPort) => {
        return runSaved(runtime.manifest.plugin.name, runtime.now ?? Date.now, provider, request, call)
      })
    },
  }
}
