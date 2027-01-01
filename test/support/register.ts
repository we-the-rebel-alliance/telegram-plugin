/**
 * The handler table wired through the contract's own `register`, over a small fake host context.
 *
 * A test calls a method the way an agent does: through its tool, with the register's input check, plan store and
 * permission gate. The gate records every assertion and evaluates the rules the register generated on the agent, as
 * the host does: `allow` answers a rule allow, `ask` is answered from `options.answer`, and a generated deny refuses.
 * Nothing here talks to a network.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { evaluate, type AgentLike, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { createHostExecution, openExecutionJournal } from "@we-the-rebel-alliance/plugin-contract/execution"
import { createHostRegistration, type GrantWiring, type RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerRuntime } from "../../src/handlers/index.ts"
import type { NudgeTiming } from "../../src/nudges.ts"
import { wireTelegram } from "../../src/wiring.ts"

/** The host-asserted principal every synthetic call runs under. */
export const TEST_PRINCIPAL = {
  actor: { kind: "agent", id: "build" },
  onBehalfOf: { kind: "person", id: "acct_test" },
} as const

/** Where a host keeps its execution journal: a fresh temporary directory, or a shared path for a restart test. */
export interface TestHostOptions {
  /** A durable journal path the test owns, so a second host can reopen it after a plugin restart. */
  readonly journalPath?: string
}

/** One host execution provider and its registrar, cleaned up when the test ends. */
export function createTestHost(options: TestHostOptions = {}): {
  readonly register: ReturnType<typeof createHostRegistration>["register"]
  readonly principal: typeof TEST_PRINCIPAL
  readonly journalPath: string
  dispose(): void
} {
  const owned = options.journalPath === undefined
  const journalPath = options.journalPath ?? join(mkdtempSync(join(tmpdir(), "tg-host-")), "execution.sqlite")
  const directory = dirname(journalPath)
  mkdirSync(directory, { recursive: true })
  const journal = openExecutionJournal({ path: journalPath })
  // The host recovers any dispatch a stopped process left in flight before the plugin can commit again.
  journal.recover()
  const hostExecution = createHostExecution({
    journal,
    authorize(request) {
      return {
        operationId: `op:test:${request.plugin}:${request.method}:${request.planId ?? request.account}`,
        package: request.package,
        principal: TEST_PRINCIPAL,
        credential: `credential:${request.account}`,
        policyVersion: "policy:test:1",
        authority: { grantRev: 1, scope: "test" },
        authorityExpiresAt: 4_102_444_800_000,
        targets: { package: request.package, plugin: request.plugin, account: request.account, resource: request.action ?? "plugin" },
      }
    },
  })
  const hostRegistration = createHostRegistration({
    execution: hostExecution,
    authenticateInvocation(request) {
      return { sessionID: request.claimedSessionID, agent: "build", consumer: request.claimedConsumer ?? "build", messageID: "msg_unit" }
    },
  })
  return {
    register: hostRegistration.register,
    principal: TEST_PRINCIPAL,
    journalPath,
    dispose() {
      try {
        journal.close()
      } finally {
        if (owned) rmSync(directory, { recursive: true, force: true })
      }
    },
  }
}

/** One tool as the register adds it. */
interface Tool {
  readonly name: string
  readonly options?: { readonly permission?: string; readonly namespace?: string; readonly codemode?: boolean }
  execute(input: unknown, context: unknown): Promise<{ readonly output: unknown; readonly content: string }>
}

/** One permission assertion the gate received. */
export interface Asked {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly save?: readonly string[]
  readonly source?: unknown
}

/** One permission question's metadata and save offer, as the gate received it. */
export interface Question {
  readonly action: string
  readonly metadata?: unknown
  readonly save?: readonly string[]
}

/** One entry in the shared chronology of permission assertions and provider requests. */
export type ChronologyEntry =
  | {
      readonly kind: "permission"
      readonly sessionID: string
      readonly agent?: string
      readonly action: string
      readonly resources: readonly string[]
      readonly source?: unknown
      readonly ruleEffect: "allow" | "ask" | "deny"
      readonly effect: "allow" | "ask" | "deny"
      readonly required: boolean
      readonly decision: "allow" | "deny"
      readonly allowed: boolean
    }
  | {
      readonly kind: "provider"
      readonly method: string
      readonly alias: string
    }

/** One fresh evaluated permission assertion, including the effective ask and decision for that invocation. */
export interface PermissionCheck {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly source?: unknown
  readonly ruleEffect: "allow" | "ask" | "deny"
  readonly effect: "allow" | "ask" | "deny"
  readonly required: boolean
  readonly decision: "allow" | "deny"
  readonly allowed: boolean
}

/** One bus event the registered RPC registration emitted. */
export interface RpcEmitted {
  readonly id: string
  readonly event: string
  readonly data: unknown
}

/** A registered plugin whose tools and RPC methods a test calls by method name. */
export interface Registered {
  /** Call one method's tool, as an agent would; a refusal rejects with the contract's message. */
  call(method: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Call one method through the RPC door, as an app would; a refusal rejects with its contract data. */
  rpc(method: string, input: Readonly<Record<string, unknown>>, envelope?: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Every permission the gate was asked for. */
  readonly asked: readonly Asked[]
  /** Metadata and save offers the gate received, one per assertion. */
  readonly questions: readonly Question[]
  /** Fresh evaluated permission checks, one per assertion invocation. */
  readonly permissionChecks: readonly PermissionCheck[]
  /** Permission assertions and provider requests in the order they happened, including refusals. */
  readonly chronology: readonly ChronologyEntry[]
  /** Every bus event the registered RPC registration emitted. */
  readonly emitted: readonly RpcEmitted[]
  /** Append one permission rule to the agent after the generated rules, as an agent's own rule sits there. */
  addAgentRule(rule: PermissionRule): void
  /** Change how the next ask is answered, for decline-then-approve flows. */
  setAnswer(value: "allow" | "deny"): void
  dispose(): Promise<void>
}

/** How the fake host answers and which options the plugin registers with. */
export interface RegisteredOptions {
  readonly access?: "all" | "ask-changes" | "read-only"
  readonly accounts?: Readonly<Record<string, unknown>>
  readonly answer?: "allow" | "deny"
  readonly timing?: NudgeTiming
  /** Host-owned grant wiring passed to the contract register, never plugin or user configuration. */
  readonly grant?: GrantWiring
  /** Extra options a user puts in configuration, to prove they cannot grant authority. */
  readonly pluginOptions?: Readonly<Record<string, unknown>>
  /** A durable execution journal path shared with another host to prove replay across a restart. */
  readonly journalPath?: string
}

/** Register `runtime`'s handlers over the fake host context, with the gate answering as `options.answer` says. */
export async function registered(runtime: HandlerRuntime, options: RegisteredOptions = {}): Promise<Registered> {
  const agents: { id: string; permissions: PermissionRule[] }[] = [{ id: "build", permissions: [] }]
  const asked: Asked[] = []
  const questions: Question[] = []
  const permissionChecks: PermissionCheck[] = []
  const chronology: ChronologyEntry[] = []
  const emitted: RpcEmitted[] = []
  const tools = new Map<string, Tool>()
  let rpcMethods: Record<
    string,
    (raw: unknown, call: { readonly signal: AbortSignal; error(type: string, message: string, data?: unknown): Error }) => Promise<unknown>
  > = {}
  const hooks = new Set<(event: { effect: "allow" | "ask" | "deny"; source?: { readonly id: string } }) => void | Promise<void>>()
  let answer = options.answer ?? "allow"
  const accounts = options.accounts ?? { work: {}, personal: {} }
  const host = createTestHost(options.journalPath === undefined ? {} : { journalPath: options.journalPath })
  const context = {
    options: { accounts, ...(options.access === undefined ? {} : { access: options.access }), ...(options.pluginOptions ?? {}) },
    principal: host.principal,
    agent: {
      async list() {
        return { data: agents as readonly AgentLike[] }
      },
      async get({ agentID }: { readonly agentID: string }) {
        return { data: { permissions: agents.find((agent) => agent.id === agentID)?.permissions ?? [] } }
      },
      async transform(callback: (editor: {
        list(): typeof agents
        update(id: string, change: (agent: { permissions: PermissionRule[] }) => void): void
      }) => void) {
        callback({
          list: () => agents,
          update(id, change) {
            const agent = agents.find((held) => held.id === id)
            if (agent !== undefined) change(agent)
          },
        })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      async transform(callback: (editor: {
        namespace(value: { readonly name: string; readonly description: string }): void
        add(tool: Tool): void
        list(): { readonly id: string; readonly options?: Tool["options"] }[]
        update(id: string, change: (tool: Tool) => void): void
      }) => void) {
        callback({
          namespace() {},
          add(tool) {
            tools.set(tool.name, tool)
          },
          list() {
            return [...tools.values()].map((tool) => ({
              id: tool.name,
              ...(tool.options === undefined ? {} : { options: tool.options }),
            }))
          },
          update(id, change) {
            const tool = tools.get(id)
            if (tool !== undefined) change(tool)
          },
        })
        return {
          async dispose() {
            tools.clear()
          },
        }
      },
    },
    session: {
      async get() {
        return { agent: "build", permissions: [] }
      },
    },
    permission: {
      async hook(name: string, callback: (event: { effect: "allow" | "ask" | "deny"; source?: { readonly id: string } }) => void | Promise<void>) {
        if (name !== "evaluate") return { dispose: async () => undefined }
        hooks.add(callback)
        return {
          dispose: async () => {
            hooks.delete(callback)
          },
        }
      },
      async assert(input: {
        readonly sessionID: string
        readonly agent?: string
        readonly action: string
        readonly resources: readonly string[]
        readonly metadata?: unknown
        readonly save?: readonly string[]
        readonly source?: unknown
      }) {
        asked.push({
          sessionID: input.sessionID,
          ...(input.agent === undefined ? {} : { agent: input.agent }),
          action: input.action,
          resources: [...input.resources],
          ...(input.save === undefined ? {} : { save: [...input.save] }),
          ...(input.source === undefined ? {} : { source: input.source }),
        })
        questions.push({
          action: input.action,
          ...(input.metadata === undefined ? {} : { metadata: input.metadata }),
          ...(input.save === undefined ? {} : { save: [...input.save] }),
        })
        const agent = agents.find((held) => held.id === (input.agent ?? "build")) ?? agents[0]
        const rules = agent?.permissions ?? []
        let effect: "allow" | "ask" | "deny" = "allow"
        let ruleEffect: "allow" | "ask" | "deny" = "allow"
        let required = false
        let allowed = false
        let evaluated = false
        let decision: "allow" | "deny" = "deny"
        const chronological: {
          kind: "permission"
          sessionID: string
          agent?: string
          action: string
          resources: readonly string[]
          source?: unknown
          ruleEffect: "allow" | "ask" | "deny"
          effect: "allow" | "ask" | "deny"
          required: boolean
          decision: "allow" | "deny"
          allowed: boolean
        } = {
          kind: "permission",
          sessionID: input.sessionID,
          ...(input.agent === undefined ? {} : { agent: input.agent }),
          action: input.action,
          resources: [...input.resources],
          ...(input.source === undefined ? {} : { source: input.source }),
          ruleEffect: "allow",
          effect: "allow",
          required: false,
          decision: "deny",
          allowed: false,
        }
        try {
          for (const resource of input.resources.length === 0 ? ["*"] : input.resources) {
            const found = evaluate(rules, input.action, resource)
            if (found === "deny") {
              ruleEffect = "deny"
              effect = "deny"
              evaluated = true
              throw new Error(`Permission denied: ${input.action}`)
            }
            if (found === "ask") {
              ruleEffect = "ask"
              effect = "ask"
            }
          }
          const metadata = typeof input.metadata === "object" && input.metadata !== null ? (input.metadata as { readonly required?: unknown }) : undefined
          required = metadata?.required === true
          if (required) effect = "ask"
          const event: { effect: "allow" | "ask" | "deny"; source?: { readonly id: string } } = {
            effect,
            ...(typeof input.source === "object" && input.source !== null && "id" in input.source && typeof input.source.id === "string"
              ? { source: { id: input.source.id } }
              : {}),
          }
          for (const hook of [...hooks]) await hook(event)
          effect = event.effect
          if (event.effect === "deny") {
            evaluated = true
            throw new Error(`Permission denied: ${input.action}`)
          }
          if (event.effect === "ask") {
            decision = answer
            if (answer === "deny") {
              evaluated = true
              throw new Error(`Permission denied: ${input.action}`)
            }
          } else {
            decision = "allow"
          }
          allowed = true
          evaluated = true
        } finally {
          chronological.ruleEffect = ruleEffect
          chronological.effect = effect
          chronological.required = required
          chronological.decision = decision
          chronological.allowed = allowed
          if (evaluated) chronology.push(chronological)
          permissionChecks.push({
            sessionID: input.sessionID,
            ...(input.agent === undefined ? {} : { agent: input.agent }),
            action: input.action,
            resources: [...input.resources],
            ...(input.source === undefined ? {} : { source: input.source }),
            ruleEffect,
            effect,
            required,
            decision,
            allowed,
          })
        }
      },
      async list() {
        return []
      },
      async reply() {
        return undefined
      },
    },
    rpc: {
      async register(definition: unknown, handlers: unknown) {
        const held = definition as { readonly id?: string; readonly methods: Record<string, unknown> }
        const rpcID = held.id ?? ""
        const table = handlers as Record<
          string,
          (raw: unknown, call: { readonly signal: AbortSignal; error(type: string, message: string, data?: unknown): Error }) => Promise<unknown>
        >
        rpcMethods = Object.fromEntries(
          Object.keys(held.methods).flatMap((method) => {
            const handler = table[method]
            return handler === undefined ? [] : [[method, handler] as const]
          }),
        )
        return {
          events: {
            async emit(event: string, data: unknown) {
              emitted.push({ id: rpcID, event, data })
            },
          },
          async dispose() {
            rpcMethods = {}
          },
        }
      },
    },
  } as unknown as RegisterContext
  const observedProvider = new Proxy(runtime.provider, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown
      if (typeof value !== "function") return value
      const method = String(property)
      return (...args: unknown[]) => {
        const alias = typeof args[0] === "string" ? args[0] : ""
        chronology.push({ kind: "provider", method, alias })
        return Reflect.apply(value as (...inner: unknown[]) => unknown, target, args)
      }
    },
  })
  const wired = await wireTelegram(
    context,
    { ...runtime, provider: observedProvider },
    options.grant === undefined ? {} : { grant: options.grant },
    options.timing ?? {},
    host.register,
  )
  return {
    asked,
    questions,
    permissionChecks,
    chronology,
    emitted,
    addAgentRule(rule) {
      const agent = agents.find((held) => held.id === "build")
      if (agent === undefined) throw new Error("the support host has no build agent")
      agent.permissions.push(rule)
    },
    setAnswer(value) {
      answer = value
    },
    async call(method, input) {
      const tool = tools.get(method)
      if (tool === undefined) throw new Error(`no tool ${method}: ${[...tools.keys()].join(", ")}`)
      const result = await tool.execute(input, {
        sessionID: "ses_unit",
        agent: "build",
        messageID: "msg_unit",
        id: `call_${method}`,
        signal: new AbortController().signal,
        progress: async () => undefined,
      })
      return result.output
    },
    async rpc(method, input, envelope = {}) {
      const handler = rpcMethods[method]
      if (handler === undefined) throw new Error(`no RPC method ${method}: ${Object.keys(rpcMethods).join(", ")}`)
      const result = await handler({ sessionID: "ses_unit", ...envelope, input }, {
        signal: new AbortController().signal,
        error(_type: string, message: string, data?: unknown) {
          return Object.assign(new Error(message), { data })
        },
      })
      if (result instanceof Error) throw result
      return result
    },
    async dispose() {
      try {
        await wired.dispose()
      } finally {
        host.dispose()
      }
    },
  }
}
