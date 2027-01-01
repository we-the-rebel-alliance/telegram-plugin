/**
 * `mentions_list` for the `mentions` source: the messages that mention the signed-in user, oldest first.
 *
 * The person's own messages are not mentions and are dropped. The cursor keeps a position in the total order of
 * mentions: date, numeric chat id, then message id. A mention dated in the current second is held back for the next
 * call, so a late mention in that second is not skipped. Each event carries a link built from the chat id alone, since
 * this read holds no chat object, and the Decisions labels: `mention`, `direct` and `dm` for a positive chat id or
 * `group` for a negative one, then `channel:<chat id>`. A message holding a secret is refused for good and the cursor
 * moves past it.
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
import type { TelegramMessage, TelegramPort } from "../provider/port.ts"
import {
  MENTIONS_SOURCE,
  assertPageFits,
  checkCursorOwner,
  checkSource,
  compareMessages,
  decodeCursor,
  encodeCursor,
  fitPageItems,
  isAfterPosition,
  messageEvent,
  pageExtras,
  parsePageInput,
  parsePosition,
  positionOf,
  positionState,
  screenMessageEvents,
  type Position,
} from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { ownerOf } from "./shared.ts"

const MENTION_PAGES = 5
const MENTION_PAGE_SIZE = 100

async function runMentions(
  plugin: string,
  clock: () => number,
  provider: TelegramPort,
  request: ReturnType<typeof parsePageInput>,
  call: MethodCall,
) {
  const binding = {
    plugin,
    source: MENTIONS_SOURCE,
    account: call.account,
  }
  const cursor = decodeCursor(binding, request.cursor, "mentions_list")
  const owner = ownerOf(await provider.user(call.account, call.signal))
  const state = cursor === undefined ? undefined : checkCursorOwner(cursor, owner, "mentions_list")
  const now = clock()
  const currentSecond = Math.floor(now / 1000)
  let position: Position
  if (state === undefined) {
    position = { t: Math.floor(startTime(request, now) / 1000) }
  } else {
    position = parsePosition(state, "mentions_list", owner)
  }
  const isNew = (message: TelegramMessage): boolean => isAfterPosition(message, position)

  const found = new Map<string, TelegramMessage>()
  let offset: string | undefined
  for (let page = 0; page < MENTION_PAGES; page += 1) {
    const answer = await provider.mentions(
      call.account,
      { since: position.t, limit: MENTION_PAGE_SIZE, ...(offset === undefined ? {} : { offset }) },
      call.signal,
    )
    for (const message of answer.messages) {
      if (message.out) continue
      if (message.date >= currentSecond) continue
      if (!isNew(message)) continue
      const externalId = `${message.chatId}:${message.id}`
      found.set(externalId, message)
    }
    offset = answer.next
    if (offset === undefined) break
  }
  if (offset !== undefined) {
    throw new SourceError({
      code: "TOO_LARGE",
      what: `mentions_list needed more than ${MENTION_PAGES} mention pages for its window`,
      next: "Call mentions_list again with a later since, without a cursor.",
    })
  }

  const listed: Array<{ readonly message: TelegramMessage; readonly event: SourceEvent }> = [...found.values()]
    .map((message) => ({ message, event: messageEvent(MENTIONS_SOURCE, call.account, message) }))
    .sort((left, right) => compareMessages(left.message, right.message))
  const screened = screenMessageEvents(listed)
  const selected = fitPageItems(listed, screened.refusedById, request.limit, 65536, "mentions_list")
  const last = selected.consumed > 0 ? listed[selected.consumed - 1] : undefined
  const nextState = positionState(last !== undefined ? positionOf(last.message) : position, owner)
  const encoded = encodeCursor(binding, nextState, "mentions_list", owner)
  const more = selected.consumed < listed.length
  const extras = pageExtras(packageName, now, undefined, selected.refused)
  return assertPageFits(
    eventsListResult({ source: MENTIONS_SOURCE, account: call.account, owner }, selected.events, encoded, more, extras),
    65536,
    "mentions_list",
  )
}

/** `mentions_list`: the messages that mention the signed-in user, across chats, oldest first. */
export function mentionsListHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "List Telegram messages mentioning the signed-in user, oldest first; own messages are not mentions. Optional: source (mentions), cursor, since, limit, account. Not Slack, Messaging or GWS.",
    input: EVENTS_LIST_INPUT_SCHEMA,
    output: PAGE_SCHEMA,
    async run(input, call) {
      const request = parsePageInput(input, {}, "mentions_list")
      checkSource(request.source, "mentions_list", MENTIONS_SOURCE)
      return runtime.provider.withSession(call.account, call.signal, (provider) =>
        runMentions(runtime.manifest.plugin.name, runtime.now ?? Date.now, provider, request, call),
      )
    },
  }
}
