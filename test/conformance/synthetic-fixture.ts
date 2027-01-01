/**
 * Public test entry for the Telegram programmatic conformance fixture.
 *
 * A caller can pass its own public `syntheticProviderFixture` factory, including one from a second loaded copy of
 * plugin-contract, and keep that kit's trust check (the contract worker or an injected verifier). The default factory
 * keeps the local contract trust check strict. No generic conformance worker is run here.
 */
import { syntheticProviderFixture, type SyntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { createTelegramSyntheticFixture, type FixtureTrustVerifier } from "../support/conformance-fixture.ts"

export async function createFixture(
  factory: typeof syntheticProviderFixture = syntheticProviderFixture,
  verifyTrust?: FixtureTrustVerifier,
): Promise<SyntheticProviderFixture> {
  return (await createTelegramSyntheticFixture(factory, verifyTrust)).fixture
}

export async function telegramConformanceFixture(): Promise<SyntheticProviderFixture> {
  return createFixture()
}

export { telegramConformanceCases } from "../support/conformance-fixture.ts"
export type { FixtureTrustVerifier } from "../support/conformance-fixture.ts"
