/**
 * The `chats` and `folders` scope keys that `events_list` and `thread_read` share.
 *
 * Each key takes a string or a list of 1 to 16 ids, each once: chats as signed decimal ids and folders as the
 * canonical decimal ids `folders_list` answers. A scope with neither key names nothing. Folder membership is read from
 * the port at each call and is never stored or cached.
 */
import { SourceError } from "@we-the-rebel-alliance/plugin-contract/events"
import type { TelegramChat, TelegramPort } from "../provider/port.ts"
import { noChat } from "../provider/telegram.ts"
import { cutText } from "./inputs.ts"
import { refuseInput } from "./shared.ts"

/** The scope keys `events_list` and `thread_read` accept, in the manifest's order. */
export const SCOPE_KEYS = ["chats", "folders"] as const

/** The most ids one scope key may name. */
export const MAX_SCOPE_IDS = 16

const CHAT_ID = /^-?\d+$/
const FOLDER_ID = /^(0|[1-9]\d{0,9})$/

type ScopeKey = "chats" | "folders"

/** A scope after checking its two keys, with the scope as given for the page extra and cursor binding. */
export interface ParsedScope {
  /** The explicit chat ids, in the order given. */
  readonly chats: readonly string[]
  /** The folder ids, in the order given. */
  readonly folders: readonly string[]
  /** The keys that were given as an empty list. */
  readonly emptyKeys: readonly ScopeKey[]
  /** The scope as given, with only its named keys; undefined when the call gave no scope. */
  readonly given?: Readonly<Record<string, string | readonly string[]>>
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function checkIds(
  value: unknown,
  key: ScopeKey,
  method: string,
): { readonly ids: readonly string[] | undefined; readonly given?: string | readonly string[] } {
  const kind = key === "chats" ? "chat" : "folder"
  const listName = key === "chats" ? "chats_list" : "folders_list"
  const pattern = key === "chats" ? CHAT_ID : FOLDER_ID
  if (value === undefined) return { ids: undefined }
  let raw: readonly string[]
  if (typeof value === "string") {
    raw = [value]
  } else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
    raw = value as readonly string[]
  } else {
    throw new SourceError({
      code: "INPUT_INVALID",
      what: `"scope.${key}" must be a list of ${kind} ids`,
      next: `Pass ${kind} ids from ${listName}.`,
    })
  }
  if (raw.length === 0) {
    return { ids: [], given: [] }
  }
  if (raw.length > MAX_SCOPE_IDS) {
    throw new SourceError({
      code: "INPUT_INVALID",
      what: `${method} names ${raw.length} ${kind}s, and one read takes at most ${MAX_SCOPE_IDS}`,
      next: `Keep the ${MAX_SCOPE_IDS} ${kind}s that matter most.`,
    })
  }
  const seen = new Set<string>()
  for (const id of raw) {
    if (!pattern.test(id)) {
      throw new SourceError({
        code: "INPUT_INVALID",
        what: `${JSON.stringify(cutText(id, 60))} is not a ${kind} id`,
        next: `Pass ${kind} ids from ${listName}.`,
      })
    }
    if (seen.has(id)) {
      throw new SourceError({
        code: "INPUT_INVALID",
        what: `the ${kind} id ${cutText(id, 60)} is repeated in scope.${key}`,
        next: `Pass each ${kind} id once.`,
      })
    }
    seen.add(id)
  }
  return { ids: raw, given: typeof value === "string" ? value : [...raw] }
}

/** Check the `chats` and `folders` scope keys of a feed read, refusing any malformed value. */
export function parseScopeKeys(rawScope: unknown, method: string): ParsedScope {
  if (rawScope === undefined) {
    return { chats: [], folders: [], emptyKeys: [] }
  }
  if (!isPlainObject(rawScope)) {
    refuseInput(['"scope" must be an object'])
  }
  const extra = Object.keys(rawScope).filter((key) => key !== "chats" && key !== "folders")
  if (extra.length > 0) {
    refuseInput(extra.map((key) => `"${cutText(key, 60)}" is not an input of ${method}.scope`))
  }
  const chats = checkIds(rawScope["chats"], "chats", method)
  const folders = checkIds(rawScope["folders"], "folders", method)
  const emptyKeys: ScopeKey[] = []
  if (rawScope["chats"] !== undefined && (chats.ids ?? []).length === 0) emptyKeys.push("chats")
  if (rawScope["folders"] !== undefined && (folders.ids ?? []).length === 0) emptyKeys.push("folders")
  const given: Record<string, string | readonly string[]> = {}
  if (chats.given !== undefined) given["chats"] = chats.given
  if (folders.given !== undefined) given["folders"] = folders.given
  return {
    chats: chats.ids ?? [],
    folders: folders.ids ?? [],
    emptyKeys,
    given,
  }
}

/** Refuse a key that was given as an empty list. */
export function refuseEmptyScopeKeys(parsed: ParsedScope): void {
  for (const key of parsed.emptyKeys) {
    const kind = key === "chats" ? "chat" : "folder"
    refuseInput([`"scope.${key}" must name at least one ${kind} id`])
  }
}

/** The chats a scope holds at the call: explicit chats plus every folder's chats. */
export interface ResolvedScope {
  /** Every chat id the scope holds, once. */
  readonly chatIds: ReadonlySet<string>
  /** The chat objects the port answered, by id. */
  readonly chats: ReadonlyMap<string, TelegramChat>
}

/** Resolve a parsed scope against the port. Explicit chats are checked with `chat` when `verifyChats` is true. */
export async function resolveScopeChats(
  provider: TelegramPort,
  alias: string,
  parsed: ParsedScope,
  options: { readonly verifyChats: boolean; readonly signal?: AbortSignal },
): Promise<ResolvedScope | undefined> {
  if (parsed.chats.length === 0 && parsed.folders.length === 0) return undefined
  const chatIds = new Set<string>()
  const chats = new Map<string, TelegramChat>()
  for (const chatId of parsed.chats) {
    if (options.verifyChats) {
      const found = await provider.chat(alias, { id: chatId }, options.signal)
      if (found === undefined) throw noChat(chatId)
      chatIds.add(found.id)
      if (!chats.has(found.id)) chats.set(found.id, found)
    } else {
      chatIds.add(chatId)
    }
  }
  for (const folderId of parsed.folders) {
    const found = await provider.folderChats(alias, { folder: Number(folderId) }, options.signal)
    if (found === undefined) {
      throw new SourceError({
        code: "INPUT_INVALID",
        what: `the account has no folder ${folderId}`,
        next: "List the folders with folders_list and confirm the scope again.",
      })
    }
    for (const chat of found) {
      chatIds.add(chat.id)
      if (!chats.has(chat.id)) chats.set(chat.id, chat)
    }
  }
  return { chatIds, chats }
}
