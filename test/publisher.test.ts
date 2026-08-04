import { afterEach, describe, expect, test } from "bun:test"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { promoteRelease, publishRelease } from "../src/publisher.ts"
import {
  cleanupRoots,
  MemoryStorage,
  releaseFixture,
  releaseManifestBytes,
} from "./helpers.ts"

afterEach(cleanupRoots)

const publishedAt = "2026-08-04T12:00:00.000Z"

describe("atomic publication", () => {
  test("publishes immutable objects before channel and bootstrap pointers", async () => {
    const fixture = await releaseFixture()
    const storage = new MemoryStorage()
    const result = await publishRelease({
      stagingDirectory: fixture.staging,
      registryDirectory: fixture.registry,
      channel: "alpha",
      origin: "https://releases.example/",
      publishedAt,
    }, storage, storage.fetch)

    expect(storage.uploads).toEqual([
      "widget/releases/1.2.3-alpha.1/widget-darwin-arm64",
      "widget/releases/1.2.3-alpha.1/widget-darwin-x64",
      "widget/releases/1.2.3-alpha.1/SHA256SUMS",
      "widget/releases/1.2.3-alpha.1/install.sh",
      "widget/releases/1.2.3-alpha.1/release.json",
      "widget/channels/alpha.json",
      "widget/install.sh",
    ])
    expect(result.channel.version).toBe("1.2.3-alpha.1")
  })

  test("refuses an immutable collision before uploading anything", async () => {
    const fixture = await releaseFixture()
    const storage = new MemoryStorage()
    storage.objects.set("widget/releases/1.2.3-alpha.1/release.json", new TextEncoder().encode("taken"))
    await expect(publishRelease({
      stagingDirectory: fixture.staging,
      registryDirectory: fixture.registry,
      channel: "alpha",
      origin: "https://releases.example/",
      publishedAt,
    }, storage, storage.fetch)).rejects.toThrow("immutable collision")
    expect(storage.uploads).toEqual([])
  })

  test("never updates channel or bootstrap after an incomplete upload", async () => {
    const fixture = await releaseFixture()
    const storage = new MemoryStorage()
    storage.failAt = "widget/releases/1.2.3-alpha.1/install.sh"
    await expect(publishRelease({
      stagingDirectory: fixture.staging,
      registryDirectory: fixture.registry,
      channel: "alpha",
      origin: "https://releases.example/",
      publishedAt,
    }, storage, storage.fetch)).rejects.toThrow("injected upload failure")
    expect(storage.objects.has("widget/channels/alpha.json")).toBe(false)
    expect(storage.objects.has("widget/install.sh")).toBe(false)
  })

  test("rejects public bytes that do not match the staged artifact", async () => {
    const fixture = await releaseFixture()
    class CorruptingStorage extends MemoryStorage {
      override async putFile(key: string, path: string, options: { contentType: string; cacheControl: string }): Promise<void> {
        await super.putFile(key, path, options)
        if (key.endsWith("widget-darwin-arm64")) this.objects.set(key, new TextEncoder().encode("corrupt"))
      }
    }
    const storage = new CorruptingStorage()
    await expect(publishRelease({
      stagingDirectory: fixture.staging,
      registryDirectory: fixture.registry,
      channel: "alpha",
      origin: "https://releases.example/",
      publishedAt,
    }, storage, storage.fetch)).rejects.toThrow("public size mismatch")
    expect(storage.objects.has("widget/channels/alpha.json")).toBe(false)
  })
})

describe("promotion and rollback", () => {
  test("moves only mutable pointers between verified immutable releases", async () => {
    const fixture = await releaseFixture()
    const storage = new MemoryStorage()
    const installer = new Uint8Array(await readFile(join(fixture.staging, "install.sh")))
    for (const version of ["1.2.3-alpha.1", "1.2.3-alpha.0"]) {
      for (const [name, bytes] of Object.entries(fixture.artifactBytes)) {
        storage.objects.set(`widget/releases/${version}/widget-${name}`, bytes)
      }
      storage.objects.set(`widget/releases/${version}/release.json`, await releaseManifestBytes(version, fixture.artifactBytes))
      storage.objects.set(`widget/releases/${version}/install.sh`, installer)
    }
    const before = new Map(storage.objects)
    await promoteRelease({
      product: "widget",
      version: "1.2.3-alpha.1",
      channel: "alpha",
      origin: "https://releases.example/",
      registryDirectory: fixture.registry,
      updatedAt: publishedAt,
    }, storage, storage.fetch)
    await promoteRelease({
      product: "widget",
      version: "1.2.3-alpha.0",
      channel: "alpha",
      origin: "https://releases.example/",
      registryDirectory: fixture.registry,
      updatedAt: "2026-08-04T13:00:00.000Z",
    }, storage, storage.fetch)

    const channel = JSON.parse(new TextDecoder().decode(storage.objects.get("widget/channels/alpha.json")))
    expect(channel.version).toBe("1.2.3-alpha.0")
    for (const [key, bytes] of before) {
      expect(storage.objects.get(key)).toEqual(bytes)
    }
  })
})
