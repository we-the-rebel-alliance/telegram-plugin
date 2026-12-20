import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { parse } from "yaml"

test("the Pages caller grants the shared checkout read access and only the publication rights it needs", () => {
  const file = new URL("../../.github/workflows/docs.yml", import.meta.url)
  const workflow = parse(readFileSync(file, "utf8")) as {
    jobs: { pages: { uses: string; permissions: Record<string, string> } }
  }
  const pages = workflow.jobs.pages
  assert.match(pages.uses, /^we-the-rebel-alliance\/\.github\/\.github\/workflows\/reusable-docs-publish\.yml@[a-f0-9]{40}$/)
  assert.deepEqual(pages.permissions, { contents: "read", pages: "write", "id-token": "write" })
})
