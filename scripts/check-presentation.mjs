/** Check the package as a host sees it, without executing the plugin or contacting a provider. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { indexPresentation } from "@we-the-rebel-alliance/plugin-contract/kit"
import { connectionPage, connectionView } from "@we-the-rebel-alliance/plugin-contract/presentation"

const screens = JSON.parse(readFileSync(new URL("../fixtures/screens/connection.json", import.meta.url), "utf8"))
const out = mkdtempSync(join(realpathSync(tmpdir()), "plugin-presentation-"))
try {
  const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", out], { encoding: "utf8" })
  const [{ filename }] = JSON.parse(packed)
  execFileSync("tar", ["-xzf", join(out, filename), "-C", out])
  const dir = join(out, "package")
  const { name, presentation, artwork } = indexPresentation(dir)
  const resolve = createRequire(join(dir, "package.json")).resolve
  for (const file of ["package.json", "presentation.v1.json"]) {
    assert.equal(resolve(name + "/" + file), join(dir, file))
  }
  for (const file of ["icon.svg", "icon-128.png", "icon-256.png"]) {
    const path = resolve(name + "/" + file)
    assert.equal(path, join(dir, "assets", file))
    assert.ok(artwork.some(icon => join(dir, icon.src) === path))
  }
  const bytes = readFileSync(resolve(name + "/icon-128.png"))
  const providerIcon = "data:image/png;base64," + bytes.toString("base64")
  assert.equal(presentation.connection !== undefined, true, "the production sidecar declares its connection copy")
  assert.equal(JSON.stringify(presentation).includes("Northwind"), false, "the production sidecar stays neutral")

  for (const entry of screens.reviewCases) {
    const input = {
      presentation,
      providerIcon,
      stage: entry.stage,
      ...(entry.brand === null ? {} : { brand: entry.brand }),
      scopes: entry.scopes,
    }
    const page = connectionPage(input)
    const view = connectionView(input)
    assert.ok(page.includes(providerIcon), `${entry.id} renders the packaged provider icon`)
    assert.equal(view.stage, entry.expectStage, `${entry.id} stage`)
    assert.deepEqual(view.access, entry.expectAccess, `${entry.id} requested access`)
    assert.equal(page.includes(entry.brand?.name ?? "Northwind Studio"), entry.expectBrandVisible, `${entry.id} brand visibility`)
    assert.equal(JSON.stringify(presentation).includes(entry.brand?.name ?? "Northwind Studio"), false, `${entry.id} brand stays out of the sidecar`)
  }

  if (presentation.connection) {
    // A callback or start of verification is not a completed connection.
    for (const stage of ["waiting", "received", "verifying", "cancelled", "expired", "failed", "unavailable"]) {
      assert.equal(connectionView({ presentation, providerIcon, stage }).stage, stage, `${stage} is shown as itself`)
    }
    assert.equal(connectionView({ presentation, providerIcon, stage: "connected" }).stage, "verifying", "no observation means no connection")

    const verified = screens.verifiedScopes
    const requested = connectionView({
      presentation,
      providerIcon,
      stage: "review",
      scopes: verified.requestedScopes,
      target: verified.target,
      observation: verified.observation,
    })
    assert.equal(requested.stage, "review")
    assert.deepEqual(requested.access, verified.expectRequestedAccess, "review shows requested access")
    const connected = connectionView({
      presentation,
      providerIcon,
      stage: "connected",
      scopes: verified.requestedScopes,
      target: verified.target,
      observation: verified.observation,
      account: "work",
    })
    assert.equal(connected.stage, "connected")
    assert.deepEqual(connected.access, verified.expectGrantedAccess, "connected shows only verified granted scopes")
    assert.notDeepEqual(connected.access, verified.expectRequestedAccess)
    assert.equal(connected.account, "work")

    const wrong = screens.wrongAccount
    const good = connectionView({
      presentation,
      providerIcon,
      stage: "connected",
      target: wrong.target,
      observation: wrong.goodObservation,
      account: "work",
    })
    assert.equal(good.stage, "connected")
    assert.deepEqual(good.access, [{ scope: "messages:read", description: "messages:read" }])
    assert.equal(good.account, "work")
    for (const observation of wrong.wrongObservations) {
      const result = connectionView({
        presentation,
        providerIcon,
        stage: "connected",
        target: wrong.target,
        observation,
        account: "work",
      })
      assert.equal(result.stage, "failed", `${observation.label} must not show connected`)
      assert.equal(result.account, undefined, `${observation.label} must not show an account`)
      assert.deepEqual(result.access, [], `${observation.label} must not show access`)
    }
    const missingGrant = connectionView({
      presentation,
      providerIcon,
      stage: "connected",
      target: wrong.target,
      observation: { ...wrong.goodObservation, grantedScopes: [""] },
    })
    assert.equal(missingGrant.stage, "failed", "malformed granted scopes never confirm a connection")
    const missingEvidence = connectionView({
      presentation,
      providerIcon,
      stage: "connected",
      target: wrong.target,
    })
    assert.equal(missingEvidence.stage, "verifying", "a callback or target without observation is not connected")
    assert.deepEqual(missingEvidence.access, [])
    assert.equal(missingEvidence.account, undefined)
  } else {
    assert.throws(() => connectionView({ presentation, providerIcon, stage: "review" }))
  }
} finally {
  rmSync(out, { recursive: true, force: true })
}
