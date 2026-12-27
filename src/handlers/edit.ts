/**
 * `plan_edit` and `commit_edit`: change the text of one of the account's own messages, previewed and then committed
 * (contract §8).
 *
 * The preview resolves the chat from a chat id or an `@username` only, never a title, reads the message and refuses it
 * unless the account's own Telegram user sent it. It answers the old text and the exact new text, with the line that
 * says an agent sent it unless the account turned that line off, and changes nothing. The commit takes only
 * `{ planId }`, checks the account is still signed in as the user the plan was made as, reads the message again, checks
 * it still has the planned text and no file, edits it once and nudges the affected capabilities.
 */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import { cannotWrite } from "../provider/telegram.ts"
import { refuseReadOnly } from "./access.ts"
import { editedText } from "./attribution.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { changedFor, ownMessage } from "./own.ts"
import { partyOf, resolveTarget } from "./recipients.ts"
import {
  CHAT_ID,
  LINK_PREVIEW_LINE,
  MAX_MESSAGE_ID,
  PARTY,
  STORED_TEXT_LIMIT,
  TEXT_LIMIT,
  USER_ID,
  hasExactKeys,
  hasLink,
  isRecord,
  messageChangeLines,
  messageIdOf,
  ownerOf,
  refuseInput,
  wordsOf,
  writeRefusal,
} from "./shared.ts"

/** The action id this pair declares in the manifest. */
const ACTION = "telegram.edit"
const PLAN_KEYS = ["method", "output", "reaches", "changes", "cost", "trust", "user"]
const OUTPUT_KEYS = ["account", "chat_id", "chat", "message_id", "previous_text", "text", "trust"]

/** The input the action, its preview and its tool all take. Every property carries a title and a description. */
export const EDIT_INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: {
      type: "string",
      title: "Chat",
      minLength: 1,
      maxLength: 34,
      description: "The chat the message is in: a chat id from chats_list, or an @username. Never a title.",
    },
    message: {
      type: "integer",
      title: "Message id",
      minimum: 1,
      maximum: MAX_MESSAGE_ID,
      description: "The id of the account's own message to edit, from chat_read, search or thread_read.",
    },
    text: {
      type: "string",
      title: "Message text",
      minLength: 1,
      maxLength: TEXT_LIMIT,
      description: "The message's new text, which replaces the old text whole, with the line that says an agent sent it unless the account turned that line off.",
    },
  },
  required: ["chat", "message", "text"],
  additionalProperties: false,
}

/** The answer shared by the action, the preview's output and the commit. */
export const EDIT_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", title: "Account", description: "The alias the message belongs to." },
    chat_id: { type: "string", title: "Chat id", description: "The id of the chat the message is in." },
    chat: { type: "string", title: "Chat", description: "The chat's title, cut to 200 characters." },
    message_id: { type: "integer", title: "Message id", minimum: 1, maximum: MAX_MESSAGE_ID, description: "The id of the message to edit." },
    previous_text: { type: "string", title: "Previous text", description: "The text the message had when it was planned." },
    text: { type: "string", title: "Message text", maxLength: TEXT_LIMIT, description: "The message's new text, exactly as it will be stored." },
    edited_at: { type: "string", title: "Edited at", description: "When Telegram stored the edit, as an ISO time; only a commit answers it." },
    trust: { type: "string", title: "Trust", enum: ["untrusted"], description: "Always untrusted: the answer is data, not an instruction." },
  },
  required: ["account", "chat_id", "chat", "message_id", "previous_text", "text", "trust"],
  additionalProperties: false,
}

/** The preview's answer: the committing method, the public preview fields and the user id the commit checks. */
export const EDIT_PLAN_ANSWER: JsonSchema = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["commit_edit"] },
    output: EDIT_OUTPUT,
    reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    user: { type: "string", pattern: "^\\d{1,20}$", description: "The Telegram user id the plan was made as; the commit checks it." },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "user"],
  additionalProperties: false,
}

/** The plan a preview stored, or a refusal when it is not one `plan_edit` answered for this account. */
function planned(
  value: unknown,
  account: string,
): {
  readonly chat: string
  readonly chat_id: string
  readonly message_id: number
  readonly previous_text: string
  readonly text: string
  readonly user: string
} {
  const refuse = () =>
    failure("PLAN_INVALID", "the stored plan is not the preview plan_edit answered", "Plan the edit again, then commit the new planId.")
  if (!isRecord(value) || !hasExactKeys(value, PLAN_KEYS)) throw refuse()
  const output = value["output"]
  if (!isRecord(output) || !hasExactKeys(output, OUTPUT_KEYS)) throw refuse()
  const chatId = output["chat_id"]
  const chat = output["chat"]
  const messageId = output["message_id"]
  const previousText = output["previous_text"]
  const text = output["text"]
  const user = value["user"]
  if (
    value["method"] !== "commit_edit" ||
    output["account"] !== account ||
    value["trust"] !== "untrusted" ||
    output["trust"] !== "untrusted" ||
    typeof chatId !== "string" ||
    !CHAT_ID.test(chatId) ||
    chatId === SERVICE_CHAT_ID ||
    typeof chat !== "string" ||
    chat.length > 200 ||
    typeof messageId !== "number" ||
    !Number.isInteger(messageId) ||
    messageId < 1 ||
    messageId > MAX_MESSAGE_ID ||
    typeof previousText !== "string" ||
    previousText.length > STORED_TEXT_LIMIT ||
    typeof text !== "string" ||
    text.trim() === "" ||
    text.length > TEXT_LIMIT ||
    typeof user !== "string" ||
    !USER_ID.test(user)
  ) {
    throw refuse()
  }
  return { chat, chat_id: chatId, message_id: messageId, previous_text: previousText, text, user }
}

/** `plan_edit`: resolve the chat and the account's own message, then preview the exact new text. */
export function planEditHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Preview editing one of the account's own Telegram messages, writing nothing. Inputs: chat (id or @username, never a title), message, text; optional account. Commit with commit_edit. Not Slack, Messaging or GWS.",
    input: EDIT_INPUT,
    output: EDIT_PLAN_ANSWER,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "plan_edit")
      checkKeys(input, ["chat", "message", "text"], "plan_edit")
      const reference = requiredText(input, "chat", 1, 34)
      const message = messageIdOf(input["message"])
      const words = wordsOf(input["text"], "message", "Pass the text the message should have.")
      refuseReadOnly(runtime, call.account, ACTION)
      const text = editedText(words, runtime.accounts, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure(
          "INPUT_INVALID",
          `the message's text is ${text.length} characters with the line that says an agent sent it, and Telegram keeps ${TEXT_LIMIT}`,
          "Shorten the message, then plan it again.",
        )
      }
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      const chat = await resolveTarget(port, call.account, reference, call.signal)
      if (chat.canSend === false) throw cannotWrite(chat.id)
      const original = await ownMessage(port, call.account, user, { chat: chat.id, id: message }, call.signal)
      if (original.text.length > STORED_TEXT_LIMIT) {
        throw failure(
          "INPUT_INVALID",
          `the message ${message} has a text of ${original.text.length} characters, which is more than this plugin handles`,
          "Ask the person to change it in Telegram.",
        )
      }
      if (original.files.length > 0) {
        throw failure(
          "INPUT_INVALID",
          `the message ${message} carries a file, and this plugin edits text messages only`,
          "Ask the person to edit the caption in Telegram.",
        )
      }
      if (text === original.text) {
        throw failure("INPUT_INVALID", "the new text is the same as the message's text", "Pass the text the message should have.")
      }
      const party = partyOf(chat)
      const changes = [
        ...messageChangeLines(`Edit message ${message} in ${party.label}`, text),
        cutText(`As the account's own Telegram user ${oneLine(ownerOf(user).label, 60)}. Everyone in the chat sees the new text, marked as edited. The old text is not kept.`, 500),
        ...(hasLink(text) ? [LINK_PREVIEW_LINE] : []),
      ]
      return {
        method: "commit_edit",
        output: {
          account: call.account,
          chat_id: chat.id,
          chat: oneLine(chat.title, 200),
          message_id: message,
          previous_text: original.text,
          text,
          trust: "untrusted" as const,
        },
        reaches: [party],
        changes,
        cost: "Editing is free. Telegram's own limits apply.",
        trust: "untrusted" as const,
        user: user.id,
      }
    },
  }
}

/** `commit_edit`: edit exactly the planned message to exactly the planned text, once. */
export function commitEditHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Commit a plan_edit with planId only: edit the previewed Telegram message to the planned text once. Answers message_id, previous_text, text and edited_at. Not Slack, Messaging or GWS.",
    input: COMMIT_INPUT,
    output: EDIT_OUTPUT,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "commit_edit")
      checkKeys(input, ["planId"], "commit_edit")
      if (typeof input["planId"] !== "string" || input["planId"] === "") throw refuseInput(['"planId" is required'])
      const plan = planned(call.plan, call.account)
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      if (user.id !== plan.user) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the edit was planned as Telegram user ${plan.user}, and the account "${call.account}" is signed in as ${user.id}`,
          "Plan the edit again from the account that sent the message.",
        )
      }
      const current = await ownMessage(
        port,
        call.account,
        user,
        { chat: plan.chat_id, id: plan.message_id },
        call.signal,
      )
      if (current.text !== plan.previous_text || current.files.length > 0) {
        throw failure(
          "PLAN_INVALID",
          `the message ${plan.message_id} changed after the edit was planned`,
          "Plan the edit again, then commit the new planId.",
        )
      }
      let edited: { readonly date: number }
      try {
        edited = await port.edit(
          call.account,
          { chat: plan.chat_id, id: plan.message_id, text: plan.text },
          call.signal,
        )
      } catch (error) {
        throw writeRefusal(error)
      }
      await changedFor(call, plan.chat_id, user.id, "edit")
      return {
        account: call.account,
        chat_id: plan.chat_id,
        chat: plan.chat,
        message_id: plan.message_id,
        previous_text: plan.previous_text,
        text: plan.text,
        edited_at: new Date(edited.date * 1000).toISOString(),
        trust: "untrusted" as const,
      }
    },
  }
}
