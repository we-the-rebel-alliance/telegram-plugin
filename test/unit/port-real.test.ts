import { createTelegram } from "../../src/provider/telegram.ts"
import { portRefusalSuite } from "../support/port-suite.ts"

portRefusalSuite("the real port", () => {
  const provider = createTelegram({
    sessions: async () => undefined,
    open: () => {
      throw new Error("the real port test opened a client")
    },
  })
  return {
    port: provider.port,
    signIn: provider.signIn,
    dispose: provider.dispose,
  }
})
