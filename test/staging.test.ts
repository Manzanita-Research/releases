import { afterEach, describe, expect, test } from "bun:test"
import { readFile, rm, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { loadStagedRelease } from "../src/staging.ts"
import { cleanupRoots, releaseFixture } from "./helpers.ts"

afterEach(cleanupRoots)

describe("staged release validation", () => {
  test("accepts complete files whose sizes and hashes match", async () => {
    const fixture = await releaseFixture()
    const staged = await loadStagedRelease(fixture.staging, fixture.registry)
    expect(staged.input.product).toBe("widget")
    expect(Object.keys(staged.artifactPaths)).toEqual(["darwin-arm64", "darwin-x64"])
  })

  test("rejects missing, size-mismatched, and hash-mismatched files", async () => {
    const fixture = await releaseFixture()
    const descriptorPath = join(fixture.staging, "release-input.json")
    const descriptor = JSON.parse(await readFile(descriptorPath, "utf8"))
    descriptor.artifacts["darwin-arm64"].size += 1
    await writeFile(descriptorPath, JSON.stringify(descriptor))
    await expect(loadStagedRelease(fixture.staging, fixture.registry)).rejects.toThrow("size mismatch")

    descriptor.artifacts["darwin-arm64"].size -= 1
    descriptor.artifacts["darwin-arm64"].sha256 = "0".repeat(64)
    await writeFile(descriptorPath, JSON.stringify(descriptor))
    await expect(loadStagedRelease(fixture.staging, fixture.registry)).rejects.toThrow("hash mismatch")
  })

  test("rejects symlinked artifacts", async () => {
    const fixture = await releaseFixture()
    const descriptorPath = join(fixture.staging, "release-input.json")
    const descriptor = JSON.parse(await readFile(descriptorPath, "utf8"))
    const artifact = descriptor.artifacts["darwin-arm64"]
    const target = join(fixture.root, "outside")
    await writeFile(target, fixture.artifactBytes["darwin-arm64"]!)
    await rm(join(fixture.staging, artifact.file))
    await symlink(target, join(fixture.staging, artifact.file))
    await expect(loadStagedRelease(fixture.staging, fixture.registry)).rejects.toThrow("must not be a symlink")
  })
})
