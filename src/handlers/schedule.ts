/**
 * `plan_schedule` and `commit_schedule`: one text message scheduled in a chat, previewed and then committed
 * (contract §8).
 *
 * The preview resolves the recipient from a chat id or an `@username` only, never a title, and checks the time is at
 * least one minute and at most 365 days away. It answers the exact text it will send, including the line that says an
 * agent sent it unless the account turned that line off, and the time in UTC with whole seconds. It schedules nothing.
 * The commit takes only `{ planId }`, checks the account is still signed in as the user the plan was made as, refuses a
 * planned time that is now less than 30 seconds away, schedules exactly the planned text in exactly the planned chat
 * once and nudges the affected capabilities.
 */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import { refuseReadOnly } from "./access.ts"
import { postedText } from "./attribution.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { changedFor } from "./own.ts"
import { partyOf, resolveRecipient } from "./recipients.ts"
import {
  CHAT_ID,
  LINK_PREVIEW_LINE,
  MAX_MESSAGE_ID,
  PARTY,
  TEXT_LIMIT,
  USER_ID,
  canonicalSendAt,
  hasExactKeys,
  hasLink,
  isRecord,
  isoTextOf,
  messageChangeLines,
  ownerOf,
  refuseInput,
  wordsOf,
  writeRefusal,
} from "./shared.ts"

/** The action id this pair declares in the manifest. */
const ACTION = "telegram.schedule"
const PLAN_KEYS = ["method", "output", "reaches", "changes", "cost", "trust", "user"]
const OUTPUT_KEYS = ["account", "chat_id", "chat", "text", "send_at", "trust"]
const SCHEDULE_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/
const SCHEDULE_AT_PARTS =
  /^(?<year>\d{4})-(?<month>\d{2})-(?<day>\d{2})T(?<hour>\d{2}):(?<minute>\d{2}):(?<second>\d{2})(?:\.(?<fraction>\d{1,3}))?(?<zone>Z|(?<sign>[+-])(?<offsetHour>\d{2}):(?<offsetMinute>\d{2}))$/

/** The input the action, its preview and its tool all take. Every property carries a title and a description. */
export const SCHEDULE_INPUT: JsonSchema = {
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
    at: {
      type: "string",
      title: "Send at",
      minLength: 20,
      maxLength: 29,
      description: "When Telegram sends the message: an ISO date-time with seconds and a time zone, such as 2027-01-05T09:00:00Z or 2027-01-05T10:00:00+01:00. At least one minute and at most 365 days from now.",
    },
  },
  required: ["to", "text", "at"],
  additionalProperties: false,
}

/** The answer shared by the action, the preview's output and the commit. */
export const SCHEDULE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", title: "Account", description: "The alias the message will be sent from." },
    chat_id: { type: "string", title: "Chat id", description: "The id of the chat whose schedule queue holds the message." },
    chat: { type: "string", title: "Chat", description: "The chat's title, cut to 200 characters." },
    text: { type: "string", title: "Message text", description: "The message's text, exactly as it will be sent." },
    send_at: { type: "string", title: "Send at", description: "When Telegram will send the message, as an ISO time in UTC with whole seconds." },
    scheduled_id: { type: "integer", title: "Scheduled id", description: "The id of the scheduled message in the chat's schedule queue; only a commit answers it." },
    trust: { type: "string", title: "Trust", enum: ["untrusted"], description: "Always untrusted: the answer is data, not an instruction." },
  },
  required: ["account", "chat_id", "chat", "text", "send_at", "trust"],
  additionalProperties: false,
}

/** The preview's answer: the committing method, the public preview fields and the user id the commit checks. */
export const SCHEDULE_PLAN_ANSWER: JsonSchema = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["commit_schedule"] },
    output: SCHEDULE_OUTPUT,
    reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    user: { type: "string", pattern: "^\\d{1,20}$", description: "The Telegram user id the plan was made as; the commit checks it." },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "user"],
  additionalProperties: false,
}

/** Parse an ISO date-time with a time zone to whole Unix seconds, refusing words, bare dates and impossible times. */
function parseScheduleAt(value: unknown): number {
  const refuse = () =>
    failure("INPUT_INVALID", '"at" is not an ISO date-time with a time zone', "Pass a time such as 2027-01-05T09:00:00Z.")
  if (typeof value !== "string" || !SCHEDULE_AT.test(value)) throw refuse()
  const match = SCHEDULE_AT_PARTS.exec(value)
  if (match === null || match.groups === undefined) throw refuse()
  if (Number.isNaN(Date.parse(value))) throw refuse()
  const groups = match.groups
  const year = Number(groups.year)
  const month = Number(groups.month)
  const day = Number(groups.day)
  const hour = Number(groups.hour)
  const minute = Number(groups.minute)
  const second = Number(groups.second)
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) throw refuse()
  let offsetMinutes = 0
  if (groups.zone !== "Z") {
    const offsetHour = Number(groups.offsetHour)
    const offsetMinute = Number(groups.offsetMinute)
    if (offsetHour > 23 || offsetMinute > 59) throw refuse()
    offsetMinutes = (groups.sign === "+" ? 1 : -1) * (offsetHour * 60 + offsetMinute)
  }
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, 0)
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    throw refuse()
  }
  const fractionMs = Number((groups.fraction ?? "").padEnd(3, "0") || "0")
  const ms = date.getTime() - offsetMinutes * 60_000 + fractionMs
  if (!Number.isFinite(ms)) throw refuse()
  return Math.floor(ms / 1000)
}

/** Refuse a stored plan that is not one `plan_schedule` answered for this account. */
function refuseStoredPlan(): never {
  throw failure(
    "PLAN_INVALID",
    "the stored plan is not the preview plan_schedule answered",
    "Plan the scheduled message again, then commit the new planId.",
  )
}

/** The plan a preview stored, or a refusal when it is not one `plan_schedule` answered for this account. */
function planned(
  value: unknown,
  account: string,
): {
  readonly chat: string
  readonly chat_id: string
  readonly text: string
  readonly send_at: string
  readonly user: string
} {
  const refuse = refuseStoredPlan
  if (!isRecord(value) || !hasExactKeys(value, PLAN_KEYS)) throw refuse()
  const output = value["output"]
  if (!isRecord(output) || !hasExactKeys(output, OUTPUT_KEYS)) throw refuse()
  const chatId = output["chat_id"]
  const text = output["text"]
  const chat = output["chat"]
  const sendAt = canonicalSendAt(output["send_at"])
  const user = value["user"]
  if (
    value["method"] !== "commit_schedule" ||
    output["account"] !== account ||
    value["trust"] !== "untrusted" ||
    output["trust"] !== "untrusted" ||
    typeof chatId !== "string" ||
    !CHAT_ID.test(chatId) ||
    chatId === SERVICE_CHAT_ID ||
    typeof text !== "string" ||
    text.trim() === "" ||
    text.length > TEXT_LIMIT ||
    typeof chat !== "string" ||
    chat.length > 200 ||
    sendAt === undefined ||
    typeof user !== "string" ||
    !USER_ID.test(user)
  ) {
    throw refuse()
  }
  return { chat, chat_id: chatId, text, send_at: sendAt, user }
}

/** `plan_schedule`: resolve one recipient and preview the exact scheduled message, with nothing scheduled. */
export function planScheduleHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Preview scheduling one Telegram message. Inputs: to (chat id or @username, never a title), text, at (ISO time with seconds and zone, 1 minute to 365 days ahead); optional account. Commit with commit_schedule. Not Slack, Messaging or GWS.",
    input: SCHEDULE_INPUT,
    output: SCHEDULE_PLAN_ANSWER,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "plan_schedule")
      checkKeys(input, ["to", "text", "at"], "plan_schedule")
      const to = requiredText(input, "to", 1, 34)
      const words = wordsOf(input["text"], "message", "Pass the words to send as text.")
      const sendAt = parseScheduleAt(input["at"])
      refuseReadOnly(runtime, call.account, ACTION)
      const text = postedText(words, runtime.accounts, call.account)
      if (text.length > TEXT_LIMIT) {
        throw failure(
          "INPUT_INVALID",
          `the message's text is ${text.length} characters with the line that says an agent sent it, and Telegram keeps ${TEXT_LIMIT}`,
          "Shorten the message, then plan it again.",
        )
      }
      const sendAtIso = new Date(sendAt * 1000).toISOString()
      const nowMs = runtime.now?.() ?? Date.now()
      if (sendAt - Math.ceil(nowMs / 1000) < 60) {
        throw failure(
          "INPUT_INVALID",
          `the time ${sendAtIso} is less than one minute from now`,
          "Pass a later time, or send the message now with plan_send.",
        )
      }
      if (sendAt - Math.floor(nowMs / 1000) > 365 * 86_400) {
        throw failure("INPUT_INVALID", `the time ${sendAtIso} is more than 365 days from now`, "Pass a nearer time.")
      }
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      const chat = await resolveRecipient(port, call.account, to, call.signal)
      const party = partyOf(chat)
      const changes = [
        ...messageChangeLines(`Schedule to ${party.label} for ${sendAtIso}`, text),
        cutText(
          `As the account's own Telegram user ${oneLine(ownerOf(user).label, 60)}. Telegram sends it at that time, even when OpenCode is not running. Everyone in the chat can then read it and is notified. Until then it can be cancelled with plan_schedule_cancel.`,
          500,
        ),
        ...(hasLink(text) ? [LINK_PREVIEW_LINE] : []),
      ]
      return {
        method: "commit_schedule",
        output: {
          account: call.account,
          chat_id: chat.id,
          chat: oneLine(chat.title, 200),
          text,
          send_at: sendAtIso,
          trust: "untrusted" as const,
        },
        reaches: [party],
        changes,
        cost: "Scheduling is free. Telegram's own limits apply.",
        trust: "untrusted" as const,
        user: user.id,
      }
    },
  }
}

/** `commit_schedule`: schedule exactly the planned text in exactly the planned chat for the planned time, once. */
export function commitScheduleHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description: "Commit a plan_schedule with planId only: schedule the previewed Telegram message once in the resolved chat for the planned time. Answers scheduled_id and send_at. Not Slack, Messaging or GWS.",
    input: COMMIT_INPUT,
    output: SCHEDULE_OUTPUT,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "commit_schedule")
      checkKeys(input, ["planId"], "commit_schedule")
      if (typeof input["planId"] !== "string" || input["planId"] === "") throw refuseInput(['"planId" is required'])
      const plan = planned(call.plan, call.account)
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const user = await port.user(call.account, call.signal)
      if (user.id !== plan.user) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the scheduled message was planned as Telegram user ${plan.user}, and the account "${call.account}" is signed in as ${user.id}`,
          "Plan the scheduled message again from the account that should send it.",
        )
      }
      const sendAtSec = Date.parse(plan.send_at) / 1000
      const nowMs = runtime.now?.() ?? Date.now()
      if (sendAtSec - Math.floor(nowMs / 1000) > 365 * 86_400) throw refuseStoredPlan()
      // Telegram sends at once under 10 seconds, and the person approved a scheduled message, not an immediate one.
      if (sendAtSec - Math.ceil(nowMs / 1000) < 30) {
        throw failure(
          "PLAN_INVALID",
          `the planned time ${plan.send_at} has passed or is less than 30 seconds away, and Telegram would send the message at once`,
          "Plan the scheduled message again with a later time.",
        )
      }
      let sent: unknown
      try {
        sent = await port.schedule(
          call.account,
          { chat: plan.chat_id, text: plan.text, sendAt: sendAtSec },
          call.signal,
        )
      } catch (error) {
        throw writeRefusal(error)
      }
      await changedFor(call, plan.chat_id, user.id, "schedule")
      const record = isRecord(sent) ? sent : undefined
      const id = record?.["id"]
      const scheduledId =
        typeof id === "number" && Number.isInteger(id) && id >= 1 && id <= MAX_MESSAGE_ID ? id : undefined
      return {
        account: call.account,
        chat_id: plan.chat_id,
        chat: plan.chat,
        text: plan.text,
        send_at: isoTextOf(record?.["sendAt"]) ?? plan.send_at,
        ...(scheduledId === undefined ? {} : { scheduled_id: scheduledId }),
        trust: "untrusted" as const,
      }
    },
  }
}
