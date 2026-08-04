import { describe, expect, test } from "bun:test"
import {
  validateChannelManifest,
  validateReleaseInput,
  validateReleaseManifest,
} from "../src/contracts.ts"

const release = {
  schemaVersion: 1,
  product: "widget",
  version: "1.2.3-alpha.1",
  publishedAt: "2026-08-04T12:00:00.000Z",
  artifacts: {
    "darwin-arm64": {
      path: "widget/releases/1.2.3-alpha.1/widget-darwin-arm64",
      sha256: "a".repeat(64),
      size: 42,
      contentType: "application/octet-stream",
    },
  },
} as const

describe("manifest contracts", () => {
  test("accepts release and channel manifests with matching identities", () => {
    expect(validateReleaseManifest(release)).toEqual(release)
    const channel = {
      schemaVersion: 1,
      product: "widget",
      channel: "alpha",
      version: "1.2.3-alpha.1",
      release: "https://releases.example/widget/releases/1.2.3-alpha.1/release.json",
      updatedAt: "2026-08-04T12:00:00.000Z",
    } as const
    expect(validateChannelManifest(channel)).toEqual(channel)
  })

  test("rejects unknown schema versions and fields", () => {
    expect(() => validateReleaseManifest({ ...release, schemaVersion: 2 })).toThrow("unsupported")
    expect(() => validateReleaseManifest({ ...release, channel: "alpha" })).toThrow("unknown fields")
  })

  test("rejects unsafe identity and artifact paths", () => {
    expect(() => validateReleaseManifest({ ...release, product: "../widget" })).toThrow("unsafe")
    expect(() => validateReleaseManifest({ ...release, version: "1..2" })).toThrow("unsafe")
    expect(() => validateReleaseManifest({
      ...release,
      artifacts: {
        "darwin-arm64": { ...release.artifacts["darwin-arm64"], path: "widget/releases/1.2.3-alpha.1/../secret" },
      },
    })).toThrow("unsafe")
  })

  test("rejects duplicate staged files and paths", () => {
    expect(() => validateReleaseInput({
      schemaVersion: 1,
      product: "widget",
      version: "1.2.3-alpha.1",
      artifacts: {
        first: { ...release.artifacts["darwin-arm64"], file: "widget-darwin-arm64" },
        second: { ...release.artifacts["darwin-arm64"], file: "widget-darwin-arm64" },
      },
    })).toThrow("duplicate artifact path")
  })

  test("rejects channel release URLs that disagree with the pointer", () => {
    expect(() => validateChannelManifest({
      schemaVersion: 1,
      product: "widget",
      channel: "alpha",
      version: "1.2.3-alpha.1",
      release: "https://releases.example/other/releases/1.2.3-alpha.1/release.json",
      updatedAt: "2026-08-04T12:00:00.000Z",
    })).toThrow("does not match")
  })
})
