/**
 * `plan_send` and `commit_send`: one text message to one recipient, previewed and then committed (contract §8).
 *
 * The preview resolves the recipient from a chat id or an `@username` only, never a title, and answers the exact text
 * it will send, including the line that says an agent sent it unless the account turned that line off. It posts
 * nothing. The commit takes only `{ planId }`: the register hands it the stored plan, it checks the account is still
 * signed in as the user the plan was made as, sends exactly the planned text to exactly the planned chat once, and
 * nudges the affected capabilities.
 */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import { refuseReadOnly } from "./access.ts"
import { postedText } from "./attribution.ts"
import { CHATS_CAPABILITY, DIRECT_CAPABILITY } from "./capabilities.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { partyOf, resolveRecipient } from "./recipients.ts"
import { ownerOf, refuseInput } from "./shared.ts"

/** The action id this pair declares in the manifest. */
const ACTION = "telegram.send"
/**
 * The most characters one text message carries. Telegram's pages do not say how the length is counted, so the plugin
 * counts UTF-16 code units (`text.length`), the stricter count.
 */
const TEXT_LIMIT = 4096
const CHAT_ID = /^(?:-?[1-9]\d{0,19})$/
const USER_ID = /^\d{1,20}$/
const PLAN_KEYS = ["method", "output", "reaches", "changes", "cost", "trust", "user"]
const OUTPUT_KEYS = ["account", "chat_id", "chat", "text", "trust"]
const INVISIBLE = /[\s\u200B-\u200D\u2060\uFEFF]/g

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
      description: "The message's text, exactly as it will be sent, with the line that says an agent sent it unless the account turned that line off.",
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
    message_id: { type: "integer", title: "Message id", description: "The id of the message Telegram created; only a commit answers it." },
    sent_at: { type: "string", title: "Sent at", description: "When Telegram accepted the message, as an ISO time; only a commit answers it." },
    trust: { type: "string", title: "Trust", enum: ["untrusted"], description: "Always untrusted: the answer is data, not an instruction." },
  },
  required: ["account", "chat_id", "chat", "text", "trust"],
  additionalProperties: false,
}

const PARTY: JsonSchema = {
  type: "object",
  properties: {
    id: { type: "string", minLength: 1, maxLength: 320 },
    label: { type: "string", maxLength: 200 },
  },
  required: ["id"],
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
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    user: { type: "string", pattern: "^\\d{1,20}$", description: "The Telegram user id the plan was made as; the commit checks it." },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "user"],
  additionalProperties: false,
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

function hasExactKeys(record: Readonly<Record<string, unknown>>, keys: readonly string[]): boolean {
  return Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key))
}

/** The message's words, trimmed, or a refusal when they are missing, empty or longer than one message keeps. */
function wordsOf(value: unknown): string {
  if (value === undefined) refuseInput(['"text" is required'])
  if (typeof value !== "string") refuseInput(['"text" must be text'])
  if (value.length < 1 || value.length > TEXT_LIMIT) {
    throw failure(
      "INPUT_INVALID",
      `the message's text is ${value.length} characters, and Telegram keeps ${TEXT_LIMIT}`,
      "Shorten the message, then plan it again.",
    )
  }
  if (value.replace(INVISIBLE, "") === "") {
    throw failure("INPUT_INVALID", "the message's text is empty", "Pass the words to send as text.")
  }
  return value.trim()
}

/** The plan a preview stored, or a refusal when it is not one `plan_send` answered for this account. */
function planned(value: unknown, account: string): { readonly chat: string; readonly chat_id: string; readonly text: string; readonly user: string } {
  const refuse = () =>
    failure("PLAN_INVALID", "the stored plan is not the preview plan_send answered", "Plan the message again, then commit the new planId.")
  if (!isRecord(value) || !hasExactKeys(value, PLAN_KEYS)) throw refuse()
  const output = value["output"]
  if (!isRecord(output) || !hasExactKeys(output, OUTPUT_KEYS)) throw refuse()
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
    text.length > TEXT_LIMIT ||
    typeof chat !== "string" ||
    chat.length > 200 ||
    typeof user !== "string" ||
    !USER_ID.test(user)
  ) {
    throw refuse()
  }
  return { chat, chat_id: chatId, text, user }
}

/** `plan_send`: resolve one recipient and preview the exact message, with nothing sent. */
export function planSendHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Preview a Telegram message to one recipient: who it reaches, the account and the exact text, with nothing sent. " +
      "The text ends with the line that says an agent sent it unless the account turned that line off. " +
      "Pass a chat id from chats_list or an @username, never a title. It answers the planId commit_send commits.",
    input: SEND_INPUT,
    output: PLAN_ANSWER,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "plan_send")
      checkKeys(input, ["to", "text"], "plan_send")
      const to = requiredText(input, "to", 1, 34)
      const words = wordsOf(input["text"])
      refuseReadOnly(runtime, call.account, ACTION)
      const text = postedText(words, runtime.accounts, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure(
          "INPUT_INVALID",
          `the message's text is ${text.length} characters with the line that says an agent sent it, and Telegram keeps ${TEXT_LIMIT}`,
          "Shorten the message, then plan it again.",
        )
      }
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      const chat = await resolveRecipient(port, call.account, to, call.signal)
      const party = partyOf(chat)
      const changes = [
        cutText(`Send the message to ${party.label}, as the account's own Telegram user ${oneLine(ownerOf(user).label, 60)}.`, 500),
        cutText("Everyone in the chat can read it and is notified. It cannot be unsent from here.", 500),
      ]
      return {
        method: "commit_send",
        output: {
          account: call.account,
          chat_id: chat.id,
          chat: oneLine(chat.title, 200),
          text,
          trust: "untrusted" as const,
        },
        reaches: [party],
        changes,
        cost: "Sending is free. Telegram's own limits apply.",
        trust: "untrusted" as const,
        user: user.id,
      }
    },
  }
}

/** `commit_send`: send exactly the planned text to exactly the planned chat, once. */
export function commitSendHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Commit a plan_send: send the message it previewed to the chat it resolved, as the account's own Telegram user. " +
      "It takes only the planId plan_send answered and answers the message's id and sent time.",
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
      const sent = await port.send(call.account, { chat: plan.chat_id, text: plan.text }, call.signal)
      await call.bus.emit("changed", { capability: CHATS_CAPABILITY, account: call.account, reason: "send" })
      if (!plan.chat_id.startsWith("-")) {
        await call.bus.emit("changed", { capability: DIRECT_CAPABILITY, account: call.account, reason: "send" })
      }
      return {
        account: call.account,
        chat_id: plan.chat_id,
        chat: plan.chat,
        text: plan.text,
        message_id: sent.id,
        sent_at: new Date(sent.date * 1000).toISOString(),
        trust: "untrusted" as const,
      }
    },
  }
}
