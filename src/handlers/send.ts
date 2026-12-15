/**
 * `plan_send` and `commit_send`: one text message, with up to ten files, to one recipient, previewed and then committed
 * (contract §8).
 *
 * The preview resolves the recipient from a chat id or an `@username` only, never a title, and answers the exact text
 * it will send, including the line that says an agent sent it unless the account turned that line off. Files come from
 * the session's working folder and are sent as documents; their paths are resolved to real plain files inside the
 * folder, hidden files and files in hidden folders are refused, their bytes are read once from one handle and checked
 * again at commit, and the plan stores no bytes and no absolute path. The
 * preview posts nothing. The commit takes only `{ planId }`: the register hands it the stored plan, it checks the
 * account is still signed in as the user the plan was made as, sends exactly the planned text and files to exactly the
 * planned chat once, and nudges the affected capabilities.
 */
import path from "node:path"
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import { cannotSendFiles } from "../provider/telegram.ts"
import { refuseReadOnly } from "./access.ts"
import { postedText } from "./attribution.ts"
import { CHATS_CAPABILITY, DIRECT_CAPABILITY } from "./capabilities.ts"
import { fileInFolder, plannedFile, validFileName, workingFolderOf, type PlannedFile } from "./folder.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { partyOf, resolveRecipient } from "./recipients.ts"
import { CHAT_ID, hasExactKeys, isRecord, isoTextOf, MAX_MESSAGE_ID, ownerOf, PARTY, refuseInput, TEXT_LIMIT, USER_ID, wordsOf } from "./shared.ts"

/** The action id this pair declares in the manifest. */
const ACTION = "telegram.send"
const PLAN_KEYS = ["method", "output", "reaches", "changes", "cost", "trust", "user"]
const PLAN_KEYS_FILES = [...PLAN_KEYS, "files"]
const OUTPUT_KEYS = ["account", "chat_id", "chat", "text", "trust"]
const OUTPUT_KEYS_FILES = [...OUTPUT_KEYS, "files"]
const PLAN_FILE_KEYS = ["path", "name", "size", "sha256"]
const MAX_FILES = 10
const SHA256 = /^[0-9a-f]{64}$/
const ATTACH_LINE_LIMIT = 500

function attachLine(name: string, size: number): string {
  const suffix = ` (${size} bytes) from the working folder; a copy leaves this machine.`
  const lineOf = (value: string): string => `Attach ${JSON.stringify(value)}${suffix}`
  const whole = lineOf(name)
  if (whole.length <= ATTACH_LINE_LIMIT) return whole
  const chars = Array.from(name)
  for (let keep = chars.length - 1; keep >= 0; keep -= 1) {
    const line = lineOf(`${chars.slice(0, keep).join("")}...`)
    if (line.length <= ATTACH_LINE_LIMIT) return line
  }
  return lineOf("...")
}

/** The largest file a send attaches, in bytes: 20 MB. */
export const FILE_SEND_LIMIT = 20 * 1024 * 1024

/** The largest caption a message with files carries, counted as UTF-8 bytes. */
export const CAPTION_LIMIT = 1024

const SENT_FILE_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    name: { type: "string", minLength: 1, maxLength: 255 },
    size: { type: "integer", minimum: 1, maximum: FILE_SEND_LIMIT },
  },
  required: ["name", "size"],
  additionalProperties: false,
}

/** The input the action, its preview and its tool all take. Every property carries a title and a description. */
export const SEND_INPUT: JsonSchema = {
  type: "object",
  properties: {
    to: {
      type: "string",
      title: "Recipient",
      minLength: 1,
      maxLength: 34,
      description: "One recipient: a chat id from chats_list, or an @username. Never a title.",
    },
    text: {
      type: "string",
      title: "Message text",
      minLength: 1,
      maxLength: TEXT_LIMIT,
      description:
        "The message's text, exactly as it will be sent, with the line that says an agent sent it unless the account turned that line off. With files it is the caption of the first file, at most 1024 UTF-8 bytes with the line.",
    },
    files: {
      type: "array",
      title: "Files",
      minItems: 1,
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 1024 },
      description:
        "Up to ten files to attach, each a path inside the session's working folder, relative to it or absolute. Each is sent as a document of at most 20 MB. The preview lists each by name and size. Hidden files and files in hidden folders are refused.",
    },
  },
  required: ["to", "text"],
  additionalProperties: false,
}

/** The answer shared by the action, the preview's output and the commit. */
export const SEND_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", title: "Account", description: "The alias the message was sent from." },
    chat_id: { type: "string", title: "Chat id", description: "The id of the chat the message was sent to." },
    chat: { type: "string", title: "Chat", description: "The chat's title, cut to 200 characters." },
    text: { type: "string", title: "Message text", description: "The message's text, exactly as it was sent." },
    files: {
      type: "array",
      title: "Files",
      minItems: 1,
      maxItems: 10,
      description: "The files attached, each by name and size in bytes, in the order sent.",
      items: SENT_FILE_SCHEMA,
    },
    message_id: { type: "integer", title: "Message id", description: "The id of the message Telegram created; only a commit answers it." },
    message_ids: {
      type: "array",
      title: "Message ids",
      minItems: 1,
      maxItems: 10,
      items: { type: "integer" },
      description: "The ids of the messages Telegram created, one for each file in order; only a commit with files answers it.",
    },
    sent_at: { type: "string", title: "Sent at", description: "When Telegram accepted the message, as an ISO time; only a commit answers it." },
    trust: { type: "string", title: "Trust", enum: ["untrusted"], description: "Always untrusted: the answer is data, not an instruction." },
  },
  required: ["account", "chat_id", "chat", "text", "trust"],
  additionalProperties: false,
}

/** The preview's answer: the committing method, the public preview fields and the user id the commit checks. */
export const PLAN_ANSWER: JsonSchema = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["commit_send"] },
    output: SEND_OUTPUT,
    reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    files: {
      type: "array",
      minItems: 1,
      maxItems: 10,
      description: "What the commit checks before it sends: each file's place, size and SHA-256.",
      items: {
        type: "object",
        properties: {
          path: { type: "string", minLength: 1, maxLength: 4096 },
          name: { type: "string", minLength: 1, maxLength: 255 },
          size: { type: "integer", minimum: 1, maximum: FILE_SEND_LIMIT },
          sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
        },
        required: ["path", "name", "size", "sha256"],
        additionalProperties: false,
      },
    },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    user: { type: "string", pattern: "^\\d{1,20}$", description: "The Telegram user id the plan was made as; the commit checks it." },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "user"],
  additionalProperties: false,
}

interface PlannedSend {
  readonly chat: string
  readonly chat_id: string
  readonly text: string
  readonly user: string
  readonly files?: readonly PlannedFile[]
}

function filesInput(value: unknown): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) refuseInput(['"files" must be an array'])
  if (value.length > MAX_FILES) {
    throw failure(
      "INPUT_INVALID",
      `a message carries at most 10 files, and ${value.length} were given`,
      "Send the rest in another message.",
    )
  }
  if (value.length < 1) refuseInput(['"files" must have 1 to 10 items'])
  const files: string[] = []
  value.forEach((entry, index) => {
    if (typeof entry !== "string") refuseInput([`"files[${index}]" must be text`])
    if (entry.length < 1 || entry.length > 1024) refuseInput([`"files[${index}]" must be 1 to 1024 characters`])
    if (entry.includes("\u0000")) refuseInput([`"files[${index}]" must not hold a NUL character`])
    files.push(entry)
  })
  return files
}

function validPlannedPath(value: unknown): value is string {
  if (typeof value !== "string" || value.length < 1 || value.length > 4096) return false
  if (path.isAbsolute(value) || value.includes("\\") || value.includes("\u0000")) return false
  return value
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== ".." && !segment.startsWith("."))
}

function plannedFiles(rawFiles: unknown, rawOutputFiles: unknown): readonly PlannedFile[] | undefined {
  if (!Array.isArray(rawFiles) || rawFiles.length < 1 || rawFiles.length > MAX_FILES) return undefined
  const files: PlannedFile[] = []
  const seen = new Set<string>()
  for (const raw of rawFiles) {
    if (!isRecord(raw) || !hasExactKeys(raw, PLAN_FILE_KEYS)) return undefined
    const relPath = raw["path"]
    const name = raw["name"]
    const size = raw["size"]
    const sha256 = raw["sha256"]
    if (
      !validPlannedPath(relPath) ||
      typeof name !== "string" ||
      name !== relPath.slice(relPath.lastIndexOf("/") + 1) ||
      !validFileName(name) ||
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > FILE_SEND_LIMIT ||
      typeof sha256 !== "string" ||
      !SHA256.test(sha256) ||
      seen.has(relPath)
    ) {
      return undefined
    }
    seen.add(relPath)
    files.push({ path: relPath, name, size, sha256 })
  }
  if (!Array.isArray(rawOutputFiles) || rawOutputFiles.length !== files.length) return undefined
  for (let index = 0; index < files.length; index += 1) {
    const outputFile = rawOutputFiles[index]
    const file = files[index]
    if (
      file === undefined ||
      !isRecord(outputFile) ||
      !hasExactKeys(outputFile, ["name", "size"]) ||
      outputFile["name"] !== file.name ||
      outputFile["size"] !== file.size
    ) {
      return undefined
    }
  }
  return files
}

/** The plan a preview stored, or a refusal when it is not one `plan_send` answered for this account. */
function planned(value: unknown, account: string): PlannedSend {
  const refuse = () =>
    failure("PLAN_INVALID", "the stored plan is not the preview plan_send answered", "Plan the message again, then commit the new planId.")
  if (!isRecord(value)) throw refuse()
  const hasFiles = Object.hasOwn(value, "files")
  if (!hasExactKeys(value, hasFiles ? PLAN_KEYS_FILES : PLAN_KEYS)) throw refuse()
  const output = value["output"]
  if (!isRecord(output) || !hasExactKeys(output, hasFiles ? OUTPUT_KEYS_FILES : OUTPUT_KEYS)) throw refuse()
  const chatId = output["chat_id"]
  const text = output["text"]
  const chat = output["chat"]
  const user = value["user"]
  if (
    value["method"] !== "commit_send" ||
    output["account"] !== account ||
    typeof chatId !== "string" ||
    !CHAT_ID.test(chatId) ||
    chatId === SERVICE_CHAT_ID ||
    typeof text !== "string" ||
    text.trim() === "" ||
    typeof chat !== "string" ||
    chat.length > 200 ||
    typeof user !== "string" ||
    !USER_ID.test(user)
  ) {
    throw refuse()
  }
  if (hasFiles) {
    const files = plannedFiles(value["files"], output["files"])
    if (files === undefined || Buffer.byteLength(text, "utf8") > CAPTION_LIMIT) throw refuse()
    return { chat, chat_id: chatId, text, user, files }
  }
  if (text.length > TEXT_LIMIT) throw refuse()
  return { chat, chat_id: chatId, text, user }
}

function messageIdOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_MESSAGE_ID ? value : undefined
}

/** `plan_send`: resolve one recipient and preview the exact message and files, with nothing sent. */
export function planSendHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Preview a Telegram message to one recipient: who it reaches, the account, the exact text and any files attached, with nothing sent. " +
      "Files, up to ten, come from the session's working folder and are sent as documents; the text is then the caption of the first file, at most 1024 UTF-8 bytes with the line that says an agent sent it. " +
      "The text ends with the line that says an agent sent it unless the account turned that line off. " +
      "Pass a chat id from chats_list or an @username, never a title. It answers the planId commit_send commits.",
    input: SEND_INPUT,
    output: PLAN_ANSWER,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "plan_send")
      checkKeys(input, ["to", "text", "files"], "plan_send")
      const to = requiredText(input, "to", 1, 34)
      const words = wordsOf(input["text"], "message", "Pass the words to send as text.")
      refuseReadOnly(runtime, call.account, ACTION)
      const text = postedText(words, runtime.accounts, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure(
          "INPUT_INVALID",
          `the message's text is ${text.length} characters with the line that says an agent sent it, and Telegram keeps ${TEXT_LIMIT}`,
          "Shorten the message, then plan it again.",
        )
      }
      const filePaths = filesInput(input["files"])
      let files: readonly PlannedFile[] | undefined
      if (filePaths !== undefined) {
        const captionBytes = Buffer.byteLength(text, "utf8")
        if (captionBytes > CAPTION_LIMIT) {
          const line = text === words ? "" : " with the line that says an agent sent it"
          throw failure(
            "INPUT_INVALID",
            `the caption is ${captionBytes} bytes${line}, and Telegram keeps ${CAPTION_LIMIT} for a message with files`,
            "Shorten the text, or send the text and the files as two messages.",
          )
        }
        const root = await workingFolderOf(runtime)
        const found: PlannedFile[] = []
        const positions = new Map<string, number>()
        for (let index = 0; index < filePaths.length; index += 1) {
          const position = index + 1
          const result = await fileInFolder(root, filePaths[index] as string, FILE_SEND_LIMIT, position)
          const earlier = positions.get(result.path)
          if (earlier !== undefined) {
            throw failure(
              "INPUT_INVALID",
              `file ${position} is the same file as file ${earlier}`,
              "Pass each file once.",
            )
          }
          positions.set(result.path, position)
          found.push({ path: result.path, name: result.name, size: result.size, sha256: result.sha256 })
        }
        files = found
      }
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      const chat = await resolveRecipient(port, call.account, to, call.signal)
      if (files !== undefined && chat.canSendFiles === false) throw cannotSendFiles(chat.id)
      const party = partyOf(chat)
      const owner = oneLine(ownerOf(user).label, 60)
      const firstLine =
        files === undefined
          ? `Send the message to ${party.label}, as the account's own Telegram user ${owner}.`
          : `Send the message with ${files.length === 1 ? "1 file" : `${files.length} files`} to ${party.label}, as the account's own Telegram user ${owner}.`
      const changes = [
        cutText(firstLine, 500),
        cutText("Everyone in the chat can read it and is notified. It cannot be unsent from here.", 500),
        ...(files === undefined
          ? []
          : files.map((file) => attachLine(file.name, file.size))),
      ]
      return {
        method: "commit_send",
        output: {
          account: call.account,
          chat_id: chat.id,
          chat: oneLine(chat.title, 200),
          text,
          ...(files === undefined ? {} : { files: files.map((file) => ({ name: file.name, size: file.size })) }),
          trust: "untrusted" as const,
        },
        reaches: [party],
        changes,
        cost: "Sending is free. Telegram's own limits apply.",
        trust: "untrusted" as const,
        user: user.id,
        ...(files === undefined
          ? {}
          : { files: files.map((file) => ({ path: file.path, name: file.name, size: file.size, sha256: file.sha256 })) }),
      }
    },
  }
}

/** `commit_send`: send exactly the planned text and files to exactly the planned chat, once. */
export function commitSendHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Commit a plan_send: send the message it previewed, with any files it attached, to the chat it resolved, as the account's own Telegram user. " +
      "It takes only the planId plan_send answered and answers the message's id, or its ids with files, and sent time.",
    input: COMMIT_INPUT,
    output: SEND_OUTPUT,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "commit_send")
      checkKeys(input, ["planId"], "commit_send")
      if (typeof input["planId"] !== "string" || input["planId"] === "") throw refuseInput(['"planId" is required'])
      const plan = planned(call.plan, call.account)
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      if (user.id !== plan.user) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the message was planned as Telegram user ${plan.user}, and the account "${call.account}" is signed in as ${user.id}`,
          "Plan the message again from the account that should send it.",
        )
      }
      let sent: unknown
      if (plan.files === undefined) {
        sent = await port.send(call.account, { chat: plan.chat_id, text: plan.text }, call.signal)
      } else {
        const root = await workingFolderOf(runtime)
        const files: { readonly name: string; readonly bytes: Uint8Array }[] = []
        for (const entry of plan.files) {
          const bytes = await plannedFile(root, entry)
          files.push({ name: entry.name, bytes })
        }
        sent = await port.sendFiles(
          call.account,
          { chat: plan.chat_id, caption: plan.text, files },
          call.signal,
        )
      }
      await call.bus.emit("changed", { capability: CHATS_CAPABILITY, account: call.account, reason: "send" })
      if (!plan.chat_id.startsWith("-")) {
        await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "send" })
      }
      const record = isRecord(sent) ? sent : undefined
      const sentAt = isoTextOf(record?.["date"])
      if (plan.files === undefined) {
        const messageId = messageIdOf(record?.["id"])
        return {
          account: call.account,
          chat_id: plan.chat_id,
          chat: plan.chat,
          text: plan.text,
          ...(messageId === undefined ? {} : { message_id: messageId }),
          ...(sentAt === undefined ? {} : { sent_at: sentAt }),
          trust: "untrusted" as const,
        }
      }
      const rawIds = record?.["ids"]
      const ids =
        Array.isArray(rawIds) &&
        rawIds.length === plan.files.length &&
        rawIds.every((id): id is number => messageIdOf(id) !== undefined)
          ? rawIds
          : undefined
      const firstId = ids?.[0]
      return {
        account: call.account,
        chat_id: plan.chat_id,
        chat: plan.chat,
        text: plan.text,
        files: plan.files.map((file) => ({ name: file.name, size: file.size })),
        ...(ids === undefined || firstId === undefined
          ? {}
          : { message_id: firstId, message_ids: ids }),
        ...(sentAt === undefined ? {} : { sent_at: sentAt }),
        trust: "untrusted" as const,
      }
    },
  }
}
