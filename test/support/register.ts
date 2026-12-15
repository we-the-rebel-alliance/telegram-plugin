/**
 * The handler table wired through the contract's own `register`, over a small fake host context.
 *
 * A test calls a method the way an agent does: through its tool, with the register's input check, plan store and
 * permission gate. The gate records every assertion and evaluates the rules the register generated on the agent, as
 * the host does: `allow` answers a rule allow, `ask` is answered from `options.answer`, and a generated deny refuses.
 * Nothing here talks to a network.
 */
import { evaluate, type AgentLike, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import type { RegisterContext } from "@we-the-rebel-alliance/plugin-contract/register"
import type { HandlerRuntime } from "../../src/handlers/index.ts"
import type { NudgeTiming } from "../../src/nudges.ts"
import { wireTelegram } from "../../src/wiring.ts"

/** One tool as the register adds it. */
interface Tool {
  readonly name: string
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
  rpc(method: string, input: Readonly<Record<string, unknown>>): Promise<unknown>
  /** Every permission the gate was asked for. */
  readonly asked: readonly Asked[]
  /** Every bus event the registered RPC registration emitted. */
  readonly emitted: readonly RpcEmitted[]
  /** Append one permission rule to the agent after the generated rules, as an agent's own rule sits there. */
  addAgentRule(rule: PermissionRule): void
  dispose(): Promise<void>
}

/** How the fake host answers and which options the plugin registers with. */
export interface RegisteredOptions {
  readonly access?: "all" | "ask-changes" | "read-only"
  readonly accounts?: Readonly<Record<string, unknown>>
  readonly answer?: "allow" | "deny"
  readonly timing?: NudgeTiming
}

/** Register `runtime`'s handlers over the fake host context, with the gate answering as `options.answer` says. */
export async function registered(runtime: HandlerRuntime, options: RegisteredOptions = {}): Promise<Registered> {
  const agents: { id: string; permissions: PermissionRule[] }[] = [{ id: "build", permissions: [] }]
  const asked: Asked[] = []
  const emitted: RpcEmitted[] = []
  const tools = new Map<string, Tool>()
  let rpcMethods: Record<
    string,
    (raw: unknown, call: { readonly signal: AbortSignal; error(type: string, message: string, data?: unknown): Error }) => Promise<unknown>
  > = {}
  const hooks = new Set<(event: { effect: "allow" | "ask" | "deny"; source?: { readonly id: string } }) => void | Promise<void>>()
  const answer = options.answer ?? "allow"
  const accounts = options.accounts ?? { work: {}, personal: {} }
  const context = {
    options: { accounts, ...(options.access === undefined ? {} : { access: options.access }) },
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
      }) => void) {
        callback({
          namespace() {},
          add(tool) {
            tools.set(tool.name, tool)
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
        const agent = agents.find((held) => held.id === (input.agent ?? "build")) ?? agents[0]
        const rules = agent?.permissions ?? []
        let effect: "allow" | "ask" | "deny" = "allow"
        for (const resource of input.resources.length === 0 ? ["*"] : input.resources) {
          const found = evaluate(rules, input.action, resource)
          if (found === "deny") throw new Error(`Permission denied: ${input.action}`)
          if (found === "ask") effect = "ask"
        }
        const event: { effect: "allow" | "ask" | "deny"; source?: { readonly id: string } } = {
          effect,
          ...(typeof input.source === "object" && input.source !== null && "id" in input.source && typeof input.source.id === "string"
            ? { source: { id: input.source.id } }
            : {}),
        }
        for (const hook of [...hooks]) await hook(event)
        if (event.effect === "deny") throw new Error(`Permission denied: ${input.action}`)
        if (event.effect === "ask" && answer === "deny") throw new Error(`Permission denied: ${input.action}`)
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
  const wired = await wireTelegram(context, runtime, {}, options.timing ?? {})
  return {
    asked,
    emitted,
    addAgentRule(rule) {
      const agent = agents.find((held) => held.id === "build")
      if (agent === undefined) throw new Error("the support host has no build agent")
      agent.permissions.push(rule)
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
    async rpc(method, input) {
      const handler = rpcMethods[method]
      if (handler === undefined) throw new Error(`no RPC method ${method}: ${Object.keys(rpcMethods).join(", ")}`)
      const result = await handler({ sessionID: "ses_unit", input }, {
        signal: new AbortController().signal,
        error(_type: string, message: string, data?: unknown) {
          return Object.assign(new Error(message), { data })
        },
      })
      if (result instanceof Error) throw result
      return result
    },
    dispose: () => wired.dispose(),
  }
}
