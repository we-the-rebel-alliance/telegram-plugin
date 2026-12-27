/**
 * The shared wiring for the plugin and its host tests: build the handlers with the message watch, register them, bind
 * the late bus after `register` returns and dispose the watch before the registration.
 */
import { register, type RegisterContext, type RegisterWiring, type Registration } from "@we-the-rebel-alliance/plugin-contract/register"
import { handlersFor, type HandlerRuntime } from "./handlers/index.ts"
import { createNudges, type NudgeTiming, type Nudges } from "./nudges.ts"

/** One wired plugin: the registration, the watch and its ordered dispose. */
interface WiredTelegram {
  readonly registration: Registration
  readonly nudges: Nudges
  /** Stop every watch and clear every timer before disposing the registration. */
  dispose(): Promise<void>
}

/** Register a runtime through the contract and connect the late bus to the message watch. */
export async function wireTelegram(
  context: RegisterContext,
  runtime: HandlerRuntime,
  wiring: RegisterWiring = {},
  timing: NudgeTiming = {},
  registrar: typeof register = register,
): Promise<WiredTelegram> {
  const nudges = createNudges(timing)
  const handlers = handlersFor(runtime, nudges)
  const registration = await registrar(context, runtime.manifest, handlers, wiring)
  nudges.bindBus(registration.bus)
  let disposed = false
  return {
    registration,
    nudges,
    async dispose() {
      if (disposed) return
      disposed = true
      nudges.dispose()
      await registration.dispose()
    },
  }
}
