/** The handlers, driven through their real entry, with a fixed clock and no host. */
import { accountsOf, type AccountTelemetry } from "@we-the-rebel-alliance/plugin-contract/accounts"
import type { UnguardedAgentsResult } from "@we-the-rebel-alliance/plugin-contract/access"
import type { Bus, BusEmitResult } from "@we-the-rebel-alliance/plugin-contract/bus"
import type { MethodCall } from "@we-the-rebel-alliance/plugin-contract/register"
import { manifest, maxBytes, packageName, version } from "../../src/manifest.ts"
import { handlersFor, type HandlerRuntime } from "../../src/handlers/index.ts"
import { createProvider } from "../../src/provider/client.ts"

/** The fixed time every recorded answer is stamped with. */
export const NOW = Date.parse("2026-11-25T09:00:00.000Z")

/** The options the fixture and the T1 host use: two aliases. */
const OPTIONS = { accounts: { work: {}, personal: {} } } as const

/** A recorder that writes nothing, so a test about an answer never touches the real event log. */
const silent: AccountTelemetry = { record: () => undefined }

/** A runtime with the real manifest, the fake provider and a fixed clock. */
export function runtimeFor(options: Readonly<Record<string, unknown>> = OPTIONS, overrides: Partial<HandlerRuntime> = {}): HandlerRuntime {
  const plan = accountsOf(manifest, options)
  if (!plan.ok) throw new Error(plan.problems.join("; "))
  return {
    manifest,
    version,
    hostVersion: "2.5.1",
    accounts: plan.value.accounts,
    maxBytes,
    provider: createProvider({ plugin: manifest.plugin.name, package: packageName }),
    clock: () => NOW,
    problems: [],
    accountTelemetry: silent,
    ...overrides,
  }
}

/** One bus event a call emitted, as the test saw it. */
export interface Emitted {
  readonly event: string
  readonly data: unknown
}

/** A bus that records each event a handler emits, so a test can prove the `changed` nudge was sent. */
export function recordingBus(emitted: Emitted[]): Bus {
  return {
    name: manifest.plugin.name,
    emit: async (event: string, data: unknown): Promise<BusEmitResult> => {
      emitted.push({ event, data })
      return { ok: true }
    },
  } as Bus
}

/** The bus `register` gives every call; a test that does not read emissions gets a silent one. */
const silentBus: Bus = { name: manifest.plugin.name, emit: async () => ({ ok: true }) }

/** The call context a handler sees, as `register` builds it. */
function callFor(account: string, unguardedAgents: UnguardedAgentsResult, options: { readonly plan?: unknown; readonly bus?: Bus } = {}): MethodCall {
  return {
    sessionID: "ses_test",
    agent: "build",
    messageID: "msg_test",
    id: "call_test",
    signal: new AbortController().signal,
    progress: async () => undefined,
    account,
    bus: options.bus ?? silentBus,
    ...(options.plan === undefined ? {} : { plan: options.plan }),
    unguardedAgents: async () => unguardedAgents,
    door: "tool",
    traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
  }
}

/** Every method the handlers serve. */
export type Method = "status" | "probe" | "events_list" | "list_channels" | "plan_send" | "send_message"

/** What a commit and a bus test pass beyond the account and the agents. */
export interface ExtraCall {
  readonly plan?: unknown
  readonly bus?: Bus
}

/** Run one handler with an account and the input `register` would pass. */
export async function run(
  runtime: HandlerRuntime,
  method: Method,
  input: Readonly<Record<string, unknown>>,
  account = "work",
  unguardedAgents: UnguardedAgentsResult = { ok: true, agents: [] },
  extra: ExtraCall = {},
): Promise<unknown> {
  const handler = handlersFor(runtime)[method]
  if (handler === undefined) throw new Error(`the handler table has no ${method}`)
  return handler.run(input, callFor(account, unguardedAgents, extra))
}
