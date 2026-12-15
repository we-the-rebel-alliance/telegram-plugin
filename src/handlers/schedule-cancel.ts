/**
 * `plan_schedule_cancel` and `commit_schedule_cancel`: cancel one of the account's own scheduled messages, previewed
 * and then committed (contract §8).
 *
 * The preview resolves the chat from a chat id or an `@username` only, never a title, reads the chat's whole schedule
 * queue and accepts an entry only when the account's own Telegram user scheduled it: `out` is true and the sender is
 * the signed-in user. It names the queue id, the text, the file count and the time Telegram would send it, and cancels
 * nothing. The commit takes only `{ planId }`, checks the account is still signed in as the user the plan was made as,
 * reads the queue again, checks the entry is still the account's own and unchanged, cancels it once and nudges the
 * affected capabilities.
 */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import { refuseReadOnly } from "./access.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { changedFor, ownScheduled } from "./own.ts"
import { partyOf, resolveTarget } from "./recipients.ts"
import {
  CHAT_ID,
  hasExactKeys,
  isRecord,
  MAX_MESSAGE_ID,
  ownerOf,
  refuseInput,
  scheduledIdOf,
  STORED_TEXT_LIMIT,
  USER_ID,
} from "./shared.ts"

/** The action id this pair declares in the manifest. */
const ACTION = "telegram.schedule-cancel"
const PLAN_KEYS = ["method", "output", "changes", "cost", "trust", "user"]
const OUTPUT_KEYS = ["account", "chat_id", "chat", "scheduled_id", "text", "files", "send_at", "trust"]

/** The input the action, its preview and its tool all take. Every property carries a title and a description. */
export const SCHEDULE_CANCEL_INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: {
      type: "string",
      title: "Chat",
      minLength: 1,
      maxLength: 34,
      description: "The chat whose schedule queue holds the message: a chat id from chats_list, or an @username. Never a title.",
    },
    scheduled: {
      type: "integer",
      title: "Scheduled id",
      minimum: 1,
      maximum: MAX_MESSAGE_ID,
      description: "The scheduled id of the account's own scheduled message, from scheduled_list or commit_schedule. It is not a message id.",
    },
  },
  required: ["chat", "scheduled"],
  additionalProperties: false,
}

/** The answer shared by the action, the preview's output and the commit. */
export const SCHEDULE_CANCEL_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", title: "Account", description: "The alias the message belongs to." },
    chat_id: { type: "string", title: "Chat id", description: "The id of the chat whose schedule queue holds the message." },
    chat: { type: "string", title: "Chat", description: "The chat's title, cut to 200 characters." },
    scheduled_id: { type: "integer", title: "Scheduled id", minimum: 1, maximum: MAX_MESSAGE_ID, description: "The id of the scheduled message in the chat's schedule queue; it is not a message id." },
    text: { type: "string", title: "Message text", description: "The message's text, as it was when planned; may be empty." },
    files: { type: "integer", title: "Files", minimum: 0, description: "How many files the message carries." },
    send_at: { type: "string", title: "Send at", description: "When Telegram would send the message, as an ISO time in UTC with whole seconds." },
    cancelled: { type: "boolean", title: "Cancelled", description: "Whether Telegram cancelled the scheduled message; only a commit answers it, and it is always true." },
    trust: { type: "string", title: "Trust", enum: ["untrusted"], description: "Always untrusted: the answer is data, not an instruction." },
  },
  required: ["account", "chat_id", "chat", "scheduled_id", "text", "files", "send_at", "trust"],
  additionalProperties: false,
}

/** The preview's answer: the committing method, the public preview fields and the user id the commit checks. */
export const SCHEDULE_CANCEL_PLAN_ANSWER: JsonSchema = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["commit_schedule_cancel"] },
    output: SCHEDULE_CANCEL_OUTPUT,
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    user: { type: "string", pattern: "^\\d{1,20}$", description: "The Telegram user id the plan was made as; the commit checks it." },
  },
  required: ["method", "output", "changes", "cost", "trust", "user"],
  additionalProperties: false,
}

/** A stored `send_at` as canonical ISO with whole seconds, or undefined for any other value. */
function canonicalSendAt(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return undefined
  if (date.toISOString() !== value || date.getUTCMilliseconds() !== 0) return undefined
  return value
}

/** The plan a preview stored, or a refusal when it is not one `plan_schedule_cancel` answered for this account. */
function planned(
  value: unknown,
  account: string,
): {
  readonly chat: string
  readonly chat_id: string
  readonly scheduled_id: number
  readonly text: string
  readonly files: number
  readonly send_at: string
  readonly user: string
} {
  const refuse = () =>
    failure(
      "PLAN_INVALID",
      "the stored plan is not the preview plan_schedule_cancel answered",
      "Plan the cancellation again, then commit the new planId.",
    )
  if (!isRecord(value) || !hasExactKeys(value, PLAN_KEYS)) throw refuse()
  const output = value["output"]
  if (!isRecord(output) || !hasExactKeys(output, OUTPUT_KEYS)) throw refuse()
  const chatId = output["chat_id"]
  const chat = output["chat"]
  const scheduledId = output["scheduled_id"]
  const text = output["text"]
  const files = output["files"]
  const sendAt = canonicalSendAt(output["send_at"])
  const user = value["user"]
  if (
    value["method"] !== "commit_schedule_cancel" ||
    output["account"] !== account ||
    value["trust"] !== "untrusted" ||
    output["trust"] !== "untrusted" ||
    typeof chatId !== "string" ||
    !CHAT_ID.test(chatId) ||
    chatId === SERVICE_CHAT_ID ||
    typeof chat !== "string" ||
    chat.length > 200 ||
    typeof scheduledId !== "number" ||
    !Number.isInteger(scheduledId) ||
    scheduledId < 1 ||
    scheduledId > MAX_MESSAGE_ID ||
    typeof text !== "string" ||
    text.length > STORED_TEXT_LIMIT ||
    typeof files !== "number" ||
    !Number.isInteger(files) ||
    files < 0 ||
    sendAt === undefined ||
    typeof user !== "string" ||
    !USER_ID.test(user)
  ) {
    throw refuse()
  }
  return { chat, chat_id: chatId, scheduled_id: scheduledId, text, files, send_at: sendAt, user }
}

/** `plan_schedule_cancel`: resolve the chat and the account's own scheduled message, then preview the cancellation. */
export function planScheduleCancelHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Preview cancelling one of the account's own scheduled Telegram messages: the chat, the scheduled id, its text, " +
      "its files and when Telegram would send it, with nothing cancelled. Pass a chat id or an @username, never a " +
      "title. It answers the planId commit_schedule_cancel commits.",
    input: SCHEDULE_CANCEL_INPUT,
    output: SCHEDULE_CANCEL_PLAN_ANSWER,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "plan_schedule_cancel")
      checkKeys(input, ["chat", "scheduled"], "plan_schedule_cancel")
      const reference = requiredText(input, "chat", 1, 34)
      const scheduled = scheduledIdOf(input["scheduled"])
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      const chat = await resolveTarget(port, call.account, reference, call.signal)
      const original = await ownScheduled(port, call.account, user, { chat: chat.id, id: scheduled }, call.signal)
      if (original.text.length > STORED_TEXT_LIMIT) {
        throw failure(
          "INPUT_INVALID",
          `the message ${scheduled} has a text of ${original.text.length} characters, which is more than this plugin handles`,
          "Ask the person to change it in Telegram.",
        )
      }
      const party = partyOf(chat)
      const sendAtIso = new Date(original.sendAt * 1000).toISOString()
      const changes = [
        cutText(
          `Cancel the account's own scheduled message ${scheduled} in ${party.label}, which Telegram would send at ${sendAtIso}, as the account's own Telegram user ${oneLine(ownerOf(user).label, 60)}.`,
          500,
        ),
        cutText("It is taken out of the schedule queue and is never sent. Nobody else is told.", 500),
      ]
      return {
        method: "commit_schedule_cancel",
        output: {
          account: call.account,
          chat_id: chat.id,
          chat: oneLine(chat.title, 200),
          scheduled_id: scheduled,
          text: original.text,
          files: original.files.length,
          send_at: sendAtIso,
          trust: "untrusted" as const,
        },
        changes,
        cost: "Cancelling is free. Telegram's own limits apply.",
        trust: "untrusted" as const,
        user: user.id,
      }
    },
  }
}

/** `commit_schedule_cancel`: cancel exactly the planned scheduled message, once. */
export function commitScheduleCancelHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Commit a plan_schedule_cancel: cancel the scheduled message it previewed in the chat it resolved, as the " +
      "account's own Telegram user. It takes only the planId plan_schedule_cancel answered and answers whether it was " +
      "cancelled.",
    input: COMMIT_INPUT,
    output: SCHEDULE_CANCEL_OUTPUT,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "commit_schedule_cancel")
      checkKeys(input, ["planId"], "commit_schedule_cancel")
      if (typeof input["planId"] !== "string" || input["planId"] === "") throw refuseInput(['"planId" is required'])
      const plan = planned(call.plan, call.account)
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      if (user.id !== plan.user) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the cancellation was planned as Telegram user ${plan.user}, and the account "${call.account}" is signed in as ${user.id}`,
          "Plan the cancellation again from the account that scheduled the message.",
        )
      }
      const current = await ownScheduled(
        port,
        call.account,
        user,
        { chat: plan.chat_id, id: plan.scheduled_id },
        call.signal,
      )
      if (
        current.text !== plan.text ||
        current.files.length !== plan.files ||
        current.sendAt !== Date.parse(plan.send_at) / 1000
      ) {
        throw failure(
          "PLAN_INVALID",
          `the scheduled message ${plan.scheduled_id} changed after the cancellation was planned`,
          "Plan the cancellation again, then commit the new planId.",
        )
      }
      await port.cancelScheduled(call.account, { chat: plan.chat_id, id: plan.scheduled_id }, call.signal)
      await changedFor(call, plan.chat_id, user.id, "schedule_cancel")
      return {
        account: call.account,
        chat_id: plan.chat_id,
        chat: plan.chat,
        scheduled_id: plan.scheduled_id,
        text: plan.text,
        files: plan.files,
        send_at: plan.send_at,
        cancelled: true,
        trust: "untrusted" as const,
      }
    },
  }
}
