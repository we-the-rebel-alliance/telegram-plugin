/**
 * `plan_invite` and `commit_invite`: add one person to one existing group, previewed and then committed (contract §8).
 *
 * The preview resolves the group and the person from chat ids or `@usernames` only, never titles or names. It refuses
 * anything that is not a group or supergroup, a group the account cannot invite to, this account's own user, and any
 * person that is not a user. It adds nobody. The commit takes only `{ planId }`, checks the account is still signed in
 * as the user the plan was made as, reads the group again, checks it is still a group or supergroup and the account may
 * still invite there, adds exactly the planned user once and nudges the affected capabilities. It never creates,
 * joins or leaves a group.
 */
import type { JsonSchema } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { COMMIT_INPUT } from "@we-the-rebel-alliance/plugin-contract/register"
import type { MethodCall, MethodHandler } from "@we-the-rebel-alliance/plugin-contract/register"
import { cutText, oneLine } from "../cut.ts"
import { failure } from "../errors.ts"
import { SERVICE_CHAT_ID } from "../provider/guard.ts"
import { cannotInvite, noChat } from "../provider/telegram.ts"
import { refuseReadOnly } from "./access.ts"
import type { HandlerRuntime } from "./index.ts"
import { checkKeys, inputObject, requiredText } from "./inputs.ts"
import { changedFor } from "./own.ts"
import { partyOf, resolveTarget } from "./recipients.ts"
import { CHAT_ID, hasExactKeys, isRecord, ownerOf, PARTY, refuseInput } from "./shared.ts"

/** The action id this pair declares in the manifest. */
const ACTION = "telegram.invite"
const CANONICAL_USER_ID = /^[1-9]\d{0,19}$/
const PLAN_KEYS = ["method", "output", "reaches", "changes", "cost", "trust", "user"]
const OUTPUT_KEYS = ["account", "chat_id", "chat", "user_id", "user", "trust"]

/** The input the action, its preview and its tool all take. Every property carries a title and a description. */
export const INVITE_INPUT: JsonSchema = {
  type: "object",
  properties: {
    chat: {
      type: "string",
      title: "Chat",
      minLength: 1,
      maxLength: 34,
      description: "The existing group to invite to: a chat id from chats_list, or an @username. Never a title.",
    },
    user: {
      type: "string",
      title: "User",
      minLength: 1,
      maxLength: 34,
      description: "The one person to invite: a user id from chats_list, or an @username. Never a name.",
    },
  },
  required: ["chat", "user"],
  additionalProperties: false,
}

/** The answer shared by the action, the preview's output and the commit. */
export const INVITE_OUTPUT: JsonSchema = {
  type: "object",
  properties: {
    account: { type: "string", title: "Account", description: "The alias the invite is sent from." },
    chat_id: { type: "string", title: "Chat id", description: "The id of the group." },
    chat: { type: "string", title: "Chat", description: "The group's title, cut to 200 characters." },
    user_id: { type: "string", title: "User id", description: "The Telegram user id of the person to invite." },
    user: { type: "string", title: "User", description: "The person's name, cut to 200 characters." },
    invited: { type: "boolean", title: "Invited", description: "Whether Telegram added the person to the group; only a commit answers it, and it is always true." },
    trust: { type: "string", title: "Trust", enum: ["untrusted"], description: "Always untrusted: the answer is data, not an instruction." },
  },
  required: ["account", "chat_id", "chat", "user_id", "user", "trust"],
  additionalProperties: false,
}

/** The preview's answer: the committing method, the public preview fields and the user id the commit checks. */
export const INVITE_PLAN_ANSWER: JsonSchema = {
  type: "object",
  properties: {
    method: { type: "string", enum: ["commit_invite"] },
    output: INVITE_OUTPUT,
    reaches: { type: "array", minItems: 1, maxItems: 20, items: PARTY },
    changes: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 500 } },
    cost: { type: "string" },
    trust: { type: "string", enum: ["untrusted"] },
    user: { type: "string", pattern: "^\\d{1,20}$", description: "The Telegram user id the plan was made as; the commit checks it." },
  },
  required: ["method", "output", "reaches", "changes", "cost", "trust", "user"],
  additionalProperties: false,
}

/** The plan a preview stored, or a refusal when it is not one `plan_invite` answered for this account. */
function planned(
  value: unknown,
  account: string,
): {
  readonly chat: string
  readonly chat_id: string
  readonly user_id: string
  readonly user_name: string
  readonly user: string
} {
  const refuse = () =>
    failure("PLAN_INVALID", "the stored plan is not the preview plan_invite answered", "Plan the invite again, then commit the new planId.")
  if (!isRecord(value) || !hasExactKeys(value, PLAN_KEYS)) throw refuse()
  const output = value["output"]
  if (!isRecord(output) || !hasExactKeys(output, OUTPUT_KEYS)) throw refuse()
  const chatId = output["chat_id"]
  const chat = output["chat"]
  const userId = output["user_id"]
  const userName = output["user"]
  const user = value["user"]
  if (
    value["method"] !== "commit_invite" ||
    output["account"] !== account ||
    value["trust"] !== "untrusted" ||
    output["trust"] !== "untrusted" ||
    typeof chatId !== "string" ||
    !CHAT_ID.test(chatId) ||
    !chatId.startsWith("-") ||
    chatId === SERVICE_CHAT_ID ||
    typeof chat !== "string" ||
    chat.length > 200 ||
    typeof userId !== "string" ||
    !CANONICAL_USER_ID.test(userId) ||
    userId === SERVICE_CHAT_ID ||
    typeof userName !== "string" ||
    userName.length > 200 ||
    typeof user !== "string" ||
    !CANONICAL_USER_ID.test(user) ||
    userId === user
  ) {
    throw refuse()
  }
  return { chat, chat_id: chatId, user_id: userId, user_name: userName, user }
}

/** `plan_invite`: resolve one group and one person, then preview adding the person to it, with nobody added. */
export function planInviteHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Preview adding one person to one existing Telegram group: the group, the person, the account and what changes, " +
      "with nobody added. Pass a group id or @username and a person id or @username, never a title or name. It answers " +
      "the planId commit_invite commits.",
    input: INVITE_INPUT,
    output: INVITE_PLAN_ANSWER,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "plan_invite")
      checkKeys(input, ["chat", "user"], "plan_invite")
      const chatReference = requiredText(input, "chat", 1, 34)
      const userReference = requiredText(input, "user", 1, 34)
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const owner = await port.user(call.account, call.signal)
      const group = await resolveTarget(port, call.account, chatReference, call.signal)
      if (group.kind !== "group" && group.kind !== "supergroup") {
        throw failure(
          "INPUT_INVALID",
          `the chat ${group.id} is not a group, and this plugin invites people to groups only`,
          "Pass the id or @username of a group from chats_list.",
        )
      }
      if (group.canInvite === false) throw cannotInvite(group.id)
      const person = await resolveTarget(port, call.account, userReference, call.signal)
      if (person.kind === "self") {
        throw failure("INPUT_INVALID", "the user is this account's own Telegram user", "Pass the id or @username of another person.")
      }
      if (person.kind !== "user") {
        throw failure(
          "INPUT_INVALID",
          `${JSON.stringify(cutText(userReference.trim(), 60))} is not a person, and this plugin invites people only`,
          "Pass the id or @username of a person.",
        )
      }
      const personParty = partyOf(person)
      const groupParty = partyOf(group)
      const changes = [
        cutText(
          `Add ${personParty.label} to ${groupParty.label}, as the account's own Telegram user ${oneLine(ownerOf(owner).label, 60)}.`,
          500,
        ),
        cutText(
          "The person joins the group at once and is notified. Everyone in the group sees that this account added them. Telegram may show the person earlier messages, by the group's own settings. Removing a member is not offered here.",
          500,
        ),
      ]
      return {
        method: "commit_invite",
        output: {
          account: call.account,
          chat_id: group.id,
          chat: oneLine(group.title, 200),
          user_id: person.id,
          user: oneLine(person.title, 200),
          trust: "untrusted" as const,
        },
        reaches: [personParty, groupParty],
        changes,
        cost: "Inviting is free. Telegram's own limits apply.",
        trust: "untrusted" as const,
        user: owner.id,
      }
    },
  }
}

/** `commit_invite`: add exactly the planned person to exactly the planned group, once. */
export function commitInviteHandler(runtime: HandlerRuntime): MethodHandler {
  return {
    description:
      "Commit a plan_invite: add the person it previewed to the group it resolved, as the account's own Telegram user. " +
      "It takes only the planId plan_invite answered and answers whether the person was added.",
    input: COMMIT_INPUT,
    output: INVITE_OUTPUT,
    async run(raw, call: MethodCall) {
      const input = inputObject(raw, "commit_invite")
      checkKeys(input, ["planId"], "commit_invite")
      if (typeof input["planId"] !== "string" || input["planId"] === "") throw refuseInput(['"planId" is required'])
      const plan = planned(call.plan, call.account)
      refuseReadOnly(runtime, call.account, ACTION)
      const port = runtime.provider
      const owner = await port.user(call.account, call.signal)
      if (owner.id !== plan.user) {
        throw failure(
          "ACCOUNT_MISMATCH",
          `the invite was planned as Telegram user ${plan.user}, and the account "${call.account}" is signed in as ${owner.id}`,
          "Plan the invite again from the account that should invite.",
        )
      }
      const current = await port.chat(call.account, { id: plan.chat_id }, call.signal)
      if (current === undefined) throw noChat(plan.chat_id)
      if (current.kind !== "group" && current.kind !== "supergroup") {
        throw failure(
          "PLAN_INVALID",
          `the chat ${plan.chat_id} changed after the invite was planned`,
          "Plan the invite again, then commit the new planId.",
        )
      }
      if (current.canInvite === false) throw cannotInvite(plan.chat_id)
      await port.invite(call.account, { chat: plan.chat_id, user: plan.user_id }, call.signal)
      await changedFor(call, plan.chat_id, owner.id, "invite")
      return {
        account: call.account,
        chat_id: plan.chat_id,
        chat: plan.chat,
        user_id: plan.user_id,
        user: plan.user_name,
        invited: true,
        trust: "untrusted" as const,
      }
    },
  }
}
