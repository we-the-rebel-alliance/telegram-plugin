/**
 * `thread_read` for the `chats` source: one reply thread, forum topic, channel post's comments or reply chain,
 * whole, oldest first.
 *
 * A call enters either with `chat` and `message` (an agent read) or with `fields.thread` (the listed event's own
 * thread field). The thread is read back to its oldest reply and is never cut: it refuses a thread whole when it is
 * over 65,536 bytes or over 500 replies, whichever comes first. Comments on a channel post keep the discussion group's
 * chat id in their events. A scope of chats, folders or both must hold every chat of the messages the page would
 * answer, and a folder's chats are resolved at each call. The cursor is bound to the scope the call gave, or the
 * thread's chat when it gave none.
 */
import {
  PAGE_SCHEMA,
  SourceError,
  eventsListResult,
  type PageExtras,
  type Scope,
} from "@we-the-rebel-alliance/plugin-contract/events"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import type { MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText } from "../cut.ts"
import { packageName } from "../manifest.ts"
import type { TelegramChat, TelegramMessage } from "../provider/port.ts"
import { noChat } from "../provider/telegram.ts"
import { resolveChat } from "./chats.ts"
import {
  CHATS_SOURCE,
  THREAD_SOURCE,
  checkSource,
  encodeCursor,
  isPlainObject,
  messageEvent,
  pageExtras,
  screenMessageEvents,
} from "./events.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, optionalText } from "./inputs.ts"
import { threadOf } from "./messages.ts"
import { parseScopeKeys, refuseEmptyScopeKeys, resolveScopeChats, type ParsedScope } from "./scope.ts"
import { ownerOf, refuseInput } from "./shared.ts"

const THREAD_PAGES = 5
const THREAD_PAGE_SIZE = 100
const MAX_REPLIES = THREAD_PAGES * THREAD_PAGE_SIZE
const MAX_BYTES = 65536
const MAX_CHAIN_STEPS = 20
const MAX_MESSAGE_ID = 2147483647

const INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: { type: "string", minLength: 1, description: "The chat id, @username, title or me, with message." },
    message: {
      type: "integer",
      minimum: 1,
      maximum: MAX_MESSAGE_ID,
      description: "The message id to read the thread of, with chat.",
    },
    fields: {
      type: "object",
      properties: { thread: { type: "string", description: "The listed event's own thread field." } },
      required: ["thread"],
      additionalProperties: false,
    },
    scope: {
      type: "object",
      properties: {
        chats: {
          oneOf: [
            { type: "string" },
            { type: "array", items: { type: "string" }, minItems: 1, maxItems: 16 },
          ],
        },
        folders: {
          oneOf: [
            { type: "string" },
            { type: "array", items: { type: "string" }, minItems: 1, maxItems: 16 },
          ],
        },
      },
      additionalProperties: false,
    },
    source: { type: "string", description: 'The source this read is for: "chats".' },
  },
  additionalProperties: false,
}

export { INPUT as THREAD_READ_INPUT }

function scopeRefusal(): SourceError {
  return new SourceError({
    code: "PERMISSION_DENIED",
    what: "the thread holds messages of a chat the scope does not confirm",
    next: "Confirm that chat too, or read the thread without a scope.",
  })
}

function checkScope(scopeIds: ReadonlySet<string> | undefined, chatId: string): void {
  if (scopeIds === undefined) return
  if (scopeIds.has(chatId)) return
  throw scopeRefusal()
}

/** Refuse an explicit-chat scope that cannot hold a known thread chat before any provider call. */
function precheckExplicitScope(parsed: ParsedScope, chatId: string): void {
  if (parsed.folders.length > 0) return
  if (parsed.chats.length === 0) return
  if (parsed.chats.includes(chatId)) return
  throw scopeRefusal()
}

function tooLarge(what: string): never {
  throw new SourceError({
    code: "TOO_LARGE",
    what,
    next: "Read the chat with chat_read in smaller pages.",
  })
}

/** `thread_read`: one thread whole, oldest first. */
export function threadReadHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Read one Telegram reply thread, forum topic, channel comments or reply chain whole, oldest first. Inputs: chat and message, or fields.thread; optional scope.chats, scope.folders, source, account. Not Slack, Messaging or GWS.",
    input: INPUT,
    output: PAGE_SCHEMA,
    async run(input, call) {
      const data = inputObject(input, "thread_read")
      checkKeys(data, ["chat", "message", "fields", "scope", "source"], "thread_read")
      const source = optionalText(data, "source")
      checkSource(source, "thread_read", CHATS_SOURCE)
      const chatReference = optionalText(data, "chat")

      let messageId: number | undefined
      const rawMessage = data["message"]
      if (rawMessage !== undefined) {
        if (
          typeof rawMessage !== "number" ||
          !Number.isSafeInteger(rawMessage) ||
          rawMessage < 1 ||
          rawMessage > MAX_MESSAGE_ID
        ) {
          refuseInput([`"message" must be an integer from 1 to ${MAX_MESSAGE_ID}`])
        }
        messageId = rawMessage
      }

      let threadValue: string | undefined
      const rawFields = data["fields"]
      if (rawFields !== undefined) {
        if (!isPlainObject(rawFields)) refuseInput(['"fields" must be an object'])
        const extra = Object.keys(rawFields).filter((key) => key !== "thread")
        if (extra.length > 0) refuseInput(extra.map((key) => `"${cutText(key, 60)}" is not an input of thread_read.fields`))
        const value = rawFields["thread"]
        if (value === undefined) refuseInput(['"fields.thread" is required'])
        if (typeof value !== "string") refuseInput(['"fields.thread" must be text'])
        threadValue = value
      }

      let scopeNamed = false
      const rawScope = data["scope"]
      const parsedScope = parseScopeKeys(rawScope, "thread_read")
      if (rawScope !== undefined) {
        scopeNamed = true
        refuseEmptyScopeKeys(parsedScope)
        if (parsedScope.chats.length === 0 && parsedScope.folders.length === 0) {
          refuseInput(['"scope" must name at least one chat or folder id'])
        }
      }

      const hasChat = data["chat"] !== undefined
      const hasMessage = messageId !== undefined
      const hasFields = rawFields !== undefined
      const messageWay = hasChat && hasMessage && !hasFields
      const fieldsWay = !hasChat && !hasMessage && hasFields
      if (!messageWay && !fieldsWay) {
        throw new SourceError({
          code: "INPUT_INVALID",
          what: "thread_read takes either chat with message, or fields.thread, and not both",
          next: "Pass chat with message, or fields with the listed event's thread field.",
        })
      }

      const provider = runtime.provider
      const signal = call.signal
      let chatId: string
      let topId: number
      let namedMessage: TelegramMessage | undefined
      let scopeIds: ReadonlySet<string> | undefined
      let threadChat: TelegramChat | undefined
      if (messageWay) {
        const reference = (chatReference as string).trim()
        const numeric = /^-?\d+$/.test(reference)
        if (numeric) precheckExplicitScope(parsedScope, reference)
        scopeIds = (
          await resolveScopeChats(provider, call.account, parsedScope, { verifyChats: false, signal })
        )?.chatIds
        const chat = await resolveChat(provider, call.account, reference, signal)
        chatId = chat.id
        threadChat = chat
        checkScope(scopeIds, chatId)
        const found = await provider.message(call.account, { chat: chatId, id: messageId as number }, signal)
        if (found === undefined) {
          throw new SourceError({
            code: "INPUT_INVALID",
            what: `no message has the id ${messageId} in chat ${cutText(chatId, 60)}`,
            next: "Run chat_read and pass a message id from it.",
          })
        }
        namedMessage = found
        topId = found.threadId ?? found.id
      } else {
        const parsed = threadOf(threadValue)
        if (parsed === undefined) {
          throw new SourceError({
            code: "INPUT_INVALID",
            what: "fields.thread is not a thread key this plugin wrote",
            next: "Pass the listed event's own thread field, such as telegram-thread:2000101:2.",
          })
        }
        chatId = parsed.chatId
        topId = parsed.id
        precheckExplicitScope(parsedScope, chatId)
        scopeIds = (
          await resolveScopeChats(provider, call.account, parsedScope, { verifyChats: false, signal })
        )?.chatIds
        checkScope(scopeIds, chatId)
        const foundChat = await provider.chat(call.account, { id: chatId }, signal)
        if (foundChat === undefined) throw noChat(chatId)
        threadChat = foundChat
      }

      const owner = ownerOf(await provider.user(call.account, signal))
      const now = (runtime.now ?? Date.now)()
      let topMessage: TelegramMessage | undefined
      if (messageWay && namedMessage !== undefined && namedMessage.id === topId) {
        topMessage = namedMessage
      } else {
        topMessage = await provider.message(call.account, { chat: chatId, id: topId }, signal)
      }

      const replies: TelegramMessage[] = []
      let beforeId: number | undefined
      for (let page = 0; page <= THREAD_PAGES; page += 1) {
        const probe = page === THREAD_PAGES
        const found = await provider.thread(
          call.account,
          {
            chat: chatId,
            rootId: topId,
            limit: probe ? 1 : THREAD_PAGE_SIZE,
            ...(beforeId === undefined ? {} : { beforeId }),
          },
          signal,
        )
        if (probe) {
          if (found.length > 0) tooLarge(`the thread has more than ${MAX_REPLIES} replies`)
          break
        }
        replies.push(...found)
        if (found.length < THREAD_PAGE_SIZE) break
        let lowest = beforeId
        for (const message of found) {
          if (lowest === undefined || message.id < lowest) lowest = message.id
        }
        beforeId = lowest
      }

      const primary = messageWay ? namedMessage : topMessage
      let chain: TelegramMessage[] | undefined
      if (
        replies.length === 0 &&
        primary !== undefined &&
        primary.threadId === undefined &&
        primary.replyToId !== undefined
      ) {
        chain = [primary]
        const seen = new Set([`${primary.chatId}:${primary.id}`])
        let current = primary
        for (let step = 0; step < MAX_CHAIN_STEPS; step += 1) {
          if (current.replyToId === undefined) break
          const parent = await provider.message(call.account, { chat: chatId, id: current.replyToId }, signal)
          if (parent === undefined) break
          const key = `${parent.chatId}:${parent.id}`
          if (seen.has(key)) break
          seen.add(key)
          chain.push(parent)
          current = parent
        }
        chain.reverse()
      }

      let topForPage: TelegramMessage | undefined = topMessage
      let rest: TelegramMessage[] = replies
      if (chain !== undefined) {
        topForPage = chain[0]
        rest = chain.slice(1)
      }
      const orderedRest = [...rest].sort(
        (left, right) =>
          left.date - right.date ||
          left.id - right.id ||
          (left.chatId < right.chatId ? -1 : left.chatId > right.chatId ? 1 : 0),
      )
      const seenMessages = new Set<string>()
      const pageMessages: TelegramMessage[] = []
      const add = (message: TelegramMessage): void => {
        const key = `${message.chatId}:${message.id}`
        if (seenMessages.has(key)) return
        seenMessages.add(key)
        pageMessages.push(message)
      }
      if (topForPage !== undefined) add(topForPage)
      for (const message of orderedRest) add(message)
      if (scopeIds !== undefined) {
        for (const message of pageMessages) {
          if (!scopeIds.has(message.chatId)) throw scopeRefusal()
        }
      }

      const screened = screenMessageEvents(
        pageMessages.map((message) => ({
          message,
          event: messageEvent(CHATS_SOURCE, call.account, message, true, threadChat),
        })),
      )
      const pageScope: Scope | undefined = scopeNamed ? parsedScope.given : undefined
      const extras: PageExtras = pageExtras(packageName, now, pageScope, screened.refused)
      const binding = {
        plugin: runtime.manifest.plugin.name,
        source: THREAD_SOURCE,
        account: call.account,
        scope: pageScope ?? { chats: [chatId] },
      }
      const cursor = encodeCursor(binding, { t: topId }, "thread_read", owner)
      const page = eventsListResult(
        { source: CHATS_SOURCE, account: call.account, owner },
        screened.events,
        cursor,
        false,
        extras,
      )
      const bytes = Buffer.byteLength(JSON.stringify(page))
      if (bytes > MAX_BYTES) tooLarge(`the thread page is ${bytes} bytes, over the ${MAX_BYTES}-byte limit`)
      return page
    },
  }
}
