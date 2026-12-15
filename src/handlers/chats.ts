/**
 * The documented chat matching rules, and the sender matching rules the reads share.
 *
 * A chat reference is trimmed first, then matched by these rules in order. A rule that applies never falls through to
 * a later one:
 *
 * 1. An empty reference is refused with INPUT_INVALID.
 * 2. `me` in any case is Saved Messages, read with `port.chat(alias, { id: (await port.user(alias)).id })`.
 * 3. A reference matching `^-?\d+$` is a chat id, read with `port.chat(alias, { id })`. None is refused with
 *    INPUT_INVALID, `no chat has the id <id>`. A numeric reference never matches a title.
 * 4. A reference starting with `@` is a username. The rest must match `^[A-Za-z0-9_]{1,32}$`, or it is refused with
 *    INPUT_INVALID. The username is lower-cased and read with `port.chat(alias, { username })`. None is refused with
 *    INPUT_INVALID.
 * 5. Otherwise the reference is a title. The chats are read with `port.chats`, 100 a page, at most 5 pages, so at most
 *    the newest 500 chats are searched. Titles are compared after `normalize("NFC")` and `toLowerCase()`.
 *    - Exactly one equal title wins. Several equal titles are refused as ambiguous, with the candidates.
 *    - With no equal title, the chats whose title contains the reference are taken. One wins; several are refused as
 *      ambiguous, with the candidates; none is refused with INPUT_INVALID, `no chat matches "<reference>" among the
 *      newest <n> chats`, next `Run chats_list and pass a chat id or @username from it.`
 *    - An ambiguous refusal names the count and at most 8 candidates, each as
 *      `<JSON string of the title, cut to 60 characters> (<id>)`, and its next step is
 *      `Pass one of these chat ids instead of the title.`
 *
 * The handlers always use the guarded port, so the login-code service chat can never match. A sender reference is
 * `me`, a positive numeric user id passed to the port unchanged, or an `@username` resolved with `port.chat`; a title
 * and a negative id are refused.
 */
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { TelegramChat, TelegramPort } from "../provider/port.ts"
import { noChat } from "../provider/telegram.ts"
import { cutText } from "./inputs.ts"

const NUMERIC_ID = /^-?\d+$/
const USERNAME = /^[A-Za-z0-9_]{1,32}$/

function normalized(value: string): string {
  return value.normalize("NFC").toLowerCase()
}

function refuseEmptyReference(): never {
  throw new SourceError({
    code: "INPUT_INVALID",
    what: "the chat reference is empty",
    next: "Pass a chat id, @username or title from chats_list.",
  })
}

function refuseBadUsername(reference: string): never {
  throw new SourceError({
    code: "INPUT_INVALID",
    what: `${JSON.stringify(cutText(reference, 60))} is not a username`,
    next: "Pass 1 to 32 letters, digits or underscores after @, or a chat id from chats_list.",
  })
}

function refuseNoUsername(username: string): never {
  throw new SourceError({
    code: "INPUT_INVALID",
    what: `no chat has the username @${cutText(username, 60)}`,
    next: "Run chats_list and pass a chat id or @username from it.",
  })
}

function refuseAmbiguous(reference: string, matches: readonly TelegramChat[]): never {
  const candidates = matches
    .slice(0, 8)
    .map((chat) => `${JSON.stringify(cutText(chat.title, 60))} (${cutText(chat.id, 60)})`)
    .join(", ")
  throw new SourceError({
    code: "INPUT_INVALID",
    what: `${JSON.stringify(cutText(reference, 60))} matches ${matches.length} chats: ${candidates}`,
    next: "Pass one of these chat ids instead of the title.",
  })
}

/** Resolve one chat reference by the documented matching rules. */
export async function resolveChat(port: TelegramPort, alias: string, reference: string, signal?: AbortSignal): Promise<TelegramChat> {
  const ref = reference.trim()
  if (ref === "") refuseEmptyReference()
  if (ref.toLowerCase() === "me") {
    const user = await port.user(alias, signal)
    const chat = await port.chat(alias, { id: user.id }, signal)
    if (chat === undefined) throw noChat(user.id)
    return chat
  }
  if (NUMERIC_ID.test(ref)) {
    const chat = await port.chat(alias, { id: ref }, signal)
    if (chat === undefined) throw noChat(ref)
    return chat
  }
  if (ref.startsWith("@")) {
    const username = ref.slice(1)
    if (!USERNAME.test(username)) refuseBadUsername(ref)
    const lower = username.toLowerCase()
    const chat = await port.chat(alias, { username: lower }, signal)
    if (chat === undefined) refuseNoUsername(lower)
    return chat
  }
  const chats: TelegramChat[] = []
  const seen = new Set<string>()
  let offset: string | undefined
  for (let page = 0; page < 5; page += 1) {
    const answer = await port.chats(alias, { limit: 100, ...(offset === undefined ? {} : { offset }) }, signal)
    for (const chat of answer.chats) {
      if (seen.has(chat.id)) continue
      seen.add(chat.id)
      chats.push(chat)
    }
    if (answer.next === undefined) break
    offset = answer.next
  }
  const wanted = normalized(ref)
  const exact = chats.filter((chat) => normalized(chat.title) === wanted)
  if (exact.length === 1) return exact[0] as TelegramChat
  if (exact.length > 1) refuseAmbiguous(ref, exact)
  const partial = chats.filter((chat) => normalized(chat.title).includes(wanted))
  if (partial.length === 1) return partial[0] as TelegramChat
  if (partial.length > 1) refuseAmbiguous(ref, partial)
  throw new SourceError({
    code: "INPUT_INVALID",
    what: `no chat matches ${JSON.stringify(cutText(ref, 60))} among the newest ${chats.length} chats`,
    next: "Run chats_list and pass a chat id or @username from it.",
  })
}

function refuseSender(what: string): never {
  throw new SourceError({
    code: "INPUT_INVALID",
    what,
    next: "Pass me, a numeric user id or an @username of a sender.",
  })
}

/** Resolve a sender reference to a Telegram user id. A title is refused. */
export async function resolveSender(port: TelegramPort, alias: string, reference: string, signal?: AbortSignal): Promise<string> {
  const ref = reference.trim()
  if (ref === "") refuseSender("the sender reference is empty")
  if (ref.toLowerCase() === "me") return (await port.user(alias, signal)).id
  if (ref.startsWith("@")) {
    const username = ref.slice(1)
    if (!USERNAME.test(username)) refuseSender(`${JSON.stringify(cutText(ref, 60))} is not a username`)
    const lower = username.toLowerCase()
    const chat = await port.chat(alias, { username: lower }, signal)
    if (chat === undefined) refuseSender(`no chat has the username @${cutText(lower, 60)}`)
    if (chat.kind === "group" || chat.kind === "supergroup" || chat.kind === "channel") {
      refuseSender(`@${cutText(lower, 60)} is not a person or a bot`)
    }
    return chat.id
  }
  if (/^-?\d+$/.test(ref)) {
    if (!/^[1-9]\d{0,15}$/.test(ref)) refuseSender(`${JSON.stringify(cutText(ref, 60))} is not a user id`)
    return ref
  }
  refuseSender(`${JSON.stringify(cutText(ref, 60))} is not a sender`)
}
