/**
 * Recipient resolution for writes: a chat id or an `@username` only, never a title.
 *
 * A write never matches a title, because a similar name must not receive a message meant for someone else. The
 * reference is trimmed, a chat id or username is read through the guarded port, and every other reference is refused
 * before any port call. `resolveRecipient` also refuses Saved Messages and a chat the user cannot write in;
 * `resolveTarget` only resolves the chat id or username for an action that changes an existing message.
 */
import type { TelegramChat, TelegramPort } from "../provider/port.ts"
import { cannotWrite, noChat } from "../provider/telegram.ts"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"

const CHAT_ID = /^-?\d{1,20}$/
const USERNAME = /^@[A-Za-z0-9_]{1,32}$/

/** One party a message reaches, for the preview's `reaches`. */
export interface Party {
  readonly id: string
  readonly label: string
}

/** Resolve one chat id or `@username` target, without refusing Saved Messages or a chat the user cannot write in. */
export async function resolveTarget(port: TelegramPort, alias: string, reference: string, signal?: AbortSignal): Promise<TelegramChat> {
  return resolved(port, alias, reference, signal, "A chat is never named by its title here. Run chats_list and pass the chat's id or @username.")
}

/** Resolve one recipient from its chat id or `@username`; a title, `me` or an empty text is refused. */
export async function resolveRecipient(port: TelegramPort, alias: string, reference: string, signal?: AbortSignal): Promise<TelegramChat> {
  const chat = await resolved(port, alias, reference, signal, "A recipient is never a title. Run chats_list and pass the chat's id or @username.")
  return checkedRecipient(chat)
}

async function resolved(
  port: TelegramPort,
  alias: string,
  reference: string,
  signal: AbortSignal | undefined,
  titleNext: string,
): Promise<TelegramChat> {
  const ref = reference.trim()
  if (CHAT_ID.test(ref)) {
    const chat = await port.chat(alias, { id: ref }, signal)
    if (chat === undefined) throw noChat(ref)
    return chat
  }
  if (USERNAME.test(ref)) {
    const username = ref.slice(1).toLowerCase()
    const chat = await port.chat(alias, { username }, signal)
    if (chat === undefined) {
      throw failure("INPUT_INVALID", `no chat has the username @${cutText(username, 60)}`, "Run chats_list and pass a chat id or @username from it.")
    }
    return chat
  }
  throw failure(
    "INPUT_INVALID",
    `${JSON.stringify(cutText(ref, 60))} is not a chat id or an @username`,
    titleNext,
  )
}

/** Refuse Saved Messages and a chat Telegram does not let the signed-in user write in. */
function checkedRecipient(chat: TelegramChat): TelegramChat {
  if (chat.kind === "self") {
    throw failure(
      "INPUT_INVALID",
      "the recipient is this account's own Saved Messages",
      "Pass the id or @username of a person, a group or a channel.",
    )
  }
  if (chat.canSend === false) throw cannotWrite(chat.id)
  return chat
}

/** The one party a message reaches, with the label a person confirms. */
export function partyOf(chat: TelegramChat): Party {
  const title = oneLine(chat.title, 200)
  let label: string
  if (chat.kind === "group" || chat.kind === "supergroup" || chat.kind === "channel") {
    const kind = chat.kind === "channel" ? "channel" : "group"
    if (title === "") {
      label = kind === "channel" ? "an untitled channel" : "an untitled group"
    } else {
      const count =
        chat.members === undefined ? "" : chat.members === 1 ? ", 1 member" : `, ${chat.members} members`
      label = `${title} (${kind}${count})`
    }
  } else {
    const username = oneLine(chat.username ?? "", 60)
    label = `${title}${username === "" ? "" : ` (@${username})`}`
  }
  return { id: `telegram:${chat.id}`, label: cutText(label, 200) }
}
