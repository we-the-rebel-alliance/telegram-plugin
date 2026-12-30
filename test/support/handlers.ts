/** The handlers, driven through their real entry, with a fake Telegram port and no host. */
import { accountsOf, type AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { UnguardedAgentsResult } from "@we-the-rebel-alliance/plugin-contract/access"
import type { Bus, BusEmitResult } from "@we-the-rebel-alliance/plugin-contract/bus"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { handlersFor, type HandlerRuntime } from "../../src/handlers/index.ts"
import { manifest, version } from "../../src/manifest.ts"
import type { Nudges } from "../../src/nudges.ts"
import { fakeTelegram } from "./fake.ts"

/** The options the fixture and the host tests use: two aliases. */
const OPTIONS = { accounts: { work: {}, personal: {} } } as const

/** The fixed clock the conformance fixture records pages at, and replays them with. */
export const FIXTURE_NOW = Date.parse("2026-12-02T12:00:00Z")

/** A recorder that writes nothing, so a test about an answer never touches the real event log. */
const silent: AccountTelemetry = { record: () => undefined }

/** A runtime with the real manifest, the fake port and no host. */
export function runtimeFor(options: Readonly<Record<string, unknown>> = OPTIONS, overrides: Partial<HandlerRuntime> = {}): HandlerRuntime {
  const plan = accountsOf(manifest, options)
  if (!plan.ok) throw new Error(plan.problems.join("; "))
  return {
    manifest,
    version,
    hostVersion: "2.6.7",
    accounts: plan.value.accounts,
    provider: fakeTelegram(),
    problems: [],
    accountTelemetry: silent,
    ...overrides,
  }
}

/** The bus `register` gives every call; a test that does not read emissions gets a silent one. */
const silentBus: Bus = { name: manifest.plugin.name, emit: async () => ({ ok: true }) }

/** One emitted bus event, as a test reads it. */
export interface Emitted {
  readonly event: string
  readonly data: unknown
}

/** A bus writer that records every nudge and accepts it. */
export function recordingBus(): { readonly bus: Bus; readonly emitted: Emitted[] } {
  const emitted: Emitted[] = []
  const bus: Bus = {
    name: manifest.plugin.name,
    async emit(event, data): Promise<BusEmitResult> {
      emitted.push({ event, data })
      return { ok: true }
    },
  }
  return { bus, emitted }
}

/** What a call carries beside its input: the stored plan, the bus writer and an optional message watch. */
export interface RunOptions {
  readonly plan?: unknown
  readonly bus?: Bus
  readonly nudges?: Nudges
}

/** The call context a handler sees, as `register` builds it. */
function callFor(account: string, unguardedAgents: UnguardedAgentsResult, options: RunOptions = {}): MethodCall {
  return {
    sessionID: "ses_test",
    agent: "build",
    messageID: "msg_test",
    id: "call_test",
    signal: new AbortController().signal,
    progress: async () => undefined,
    account,
    bus: options.bus ?? silentBus,
    unguardedAgents: async () => unguardedAgents,
    door: "tool",
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
    ...(options.plan === undefined ? {} : { plan: options.plan }),
  }
}

/** Every method the handlers serve. */
export type Method =
  | "status"
  | "accounts_list"
  | "probe"
  | "chats_list"
  | "folders_list"
  | "chat_read"
  | "search"
  | "thread_read"
  | "events_list"
  | "direct_list"
  | "mentions_list"
  | "saved_list"
  | "chats_snapshot"
  | "inbox_snapshot"
  | "folders_snapshot"
  | "scheduled_snapshot"
  | "plan_send"
  | "commit_send"
  | "plan_reply"
  | "commit_reply"
  | "plan_edit"
  | "commit_edit"
  | "plan_delete"
  | "commit_delete"
  | "plan_mark_read"
  | "commit_mark_read"
  | "plan_draft"
  | "commit_draft"
  | "plan_note"
  | "commit_note"
  | "plan_react"
  | "commit_react"
  | "plan_schedule"
  | "commit_schedule"
  | "scheduled_list"
  | "plan_schedule_cancel"
  | "commit_schedule_cancel"
  | "plan_poll"
  | "commit_poll"
  | "poll_read"
  | "file_read"
  | "plan_invite"
  | "commit_invite"
  | "plan_forward"
  | "commit_forward"
  | "plan_pin"
  | "commit_pin"
  | "plan_unpin"
  | "commit_unpin"
  | "plan_archive"
  | "commit_archive"
  | "plan_poll_close"
  | "commit_poll_close"
  | "plan_file_export"
  | "commit_file_export"

/** Run one handler with an account and the input `register` would pass. */
export async function run(
  runtime: HandlerRuntime,
  method: Method,
  input: Readonly<Record<string, unknown>> = {},
  account = "work",
  unguardedAgents: UnguardedAgentsResult = { ok: true, agents: [] },
  options: RunOptions = {},
): Promise<unknown> {
  const handler = handlersFor(runtime, options.nudges)[method]
  if (handler === undefined) throw new Error(`the handler table has no ${method}`)
  return handler.run(input, callFor(account, unguardedAgents, options))
}
