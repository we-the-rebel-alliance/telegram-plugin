import { fakeTelegram } from "../support/fake.ts"
import { portSuite } from "../support/port-suite.ts"
import { fakeSignIn, signedInOnly } from "../support/sign-in.ts"

portSuite("the fake", () => {
  const signIn = fakeSignIn()
  return {
    port: signedInOnly(fakeTelegram(), async () => undefined, signIn),
    signIn,
  }
})
