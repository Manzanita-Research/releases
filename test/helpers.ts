import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { jsonBytes } from "../src/contracts.ts"
import type { PublicFetch, ReleaseStorage, UploadOptions } from "../src/publisher.ts"

export const roots = new Set<string>()

export async function cleanupRoots(): Promise<void> {
  await Promise.all([...roots].map((root) => rm(root, { recursive: true, force: true })))
  roots.clear()
}

export async function sha256(bytes: Uint8Array): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256")
  hasher.update(bytes)
  return hasher.digest("hex")
}

export async function releaseFixture(): Promise<{
  readonly root: string
  readonly staging: string
  readonly registry: string
  readonly artifactBytes: Readonly<Record<string, Uint8Array>>
}> {
  const root = await mkdtemp(join(tmpdir(), "manzanita-release-test-"))
  roots.add(root)
  const staging = join(root, "staging")
  const registry = join(root, "products")
  await mkdir(staging, { recursive: true })
  await mkdir(join(registry, "widget"), { recursive: true })
  await writeFile(join(registry, "widget", "product.json"), JSON.stringify({
    schemaVersion: 1,
    product: "widget",
    displayName: "Widget",
    bootstrapChannel: "alpha",
    artifacts: ["darwin-arm64", "darwin-x64"],
  }))
  const artifactBytes = {
    "darwin-arm64": new TextEncoder().encode("arm64 release binary"),
    "darwin-x64": new TextEncoder().encode("x64 release binary"),
  }
  const artifacts: Record<string, Record<string, string | number>> = {}
  for (const [name, bytes] of Object.entries(artifactBytes)) {
    const file = `widget-${name}`
    await writeFile(join(staging, file), bytes)
    artifacts[name] = {
      file,
      path: `widget/releases/1.2.3-alpha.1/${file}`,
      sha256: await sha256(bytes),
      size: bytes.byteLength,
      contentType: "application/octet-stream",
    }
  }
  await writeFile(join(staging, "release-input.json"), JSON.stringify({
    schemaVersion: 1,
    product: "widget",
    version: "1.2.3-alpha.1",
    artifacts,
  }))
  const sums = Object.values(artifacts)
    .sort((left, right) => String(left.file).localeCompare(String(right.file)))
    .map((entry) => `${entry.sha256}  ${entry.file}\n`)
    .join("")
  await writeFile(join(staging, "SHA256SUMS"), sums)
  await writeFile(join(staging, "install.sh"), "#!/bin/sh\necho widget\n")
  await chmod(join(staging, "install.sh"), 0o755)
  return { root, staging, registry, artifactBytes }
}

export class MemoryStorage implements ReleaseStorage {
  readonly objects = new Map<string, Uint8Array>()
  readonly uploads: string[] = []
  failAt: string | undefined

  async #store(key: string, bytes: Uint8Array, _options: UploadOptions): Promise<void> {
    if (this.failAt === key) throw new Error(`injected upload failure at ${key}`)
    this.objects.set(key, bytes.slice())
    this.uploads.push(key)
  }

  async putFile(key: string, path: string, options: UploadOptions): Promise<void> {
    await this.#store(key, new Uint8Array(await readFile(path)), options)
  }

  async putBytes(key: string, bytes: Uint8Array, options: UploadOptions): Promise<void> {
    await this.#store(key, bytes, options)
  }

  fetch: PublicFetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const key = decodeURIComponent(url.pathname.slice(1))
    const bytes = this.objects.get(key)
    const method = init?.method ?? (input instanceof Request ? input.method : "GET")
    if (!bytes) return new Response("Not found", { status: 404 })
    return new Response(method === "HEAD" ? null : bytes.slice(), {
      status: 200,
      headers: { "content-length": String(bytes.byteLength) },
    })
  }
}

export function releaseManifestBytes(
  version: string,
  artifactBytes: Readonly<Record<string, Uint8Array>>,
): Promise<Uint8Array> {
  return Promise.all(Object.entries(artifactBytes).map(async ([name, bytes]) => [name, {
    path: `widget/releases/${version}/widget-${name}`,
    sha256: await sha256(bytes),
    size: bytes.byteLength,
    contentType: "application/octet-stream",
  }] as const)).then((artifacts) => jsonBytes({
    schemaVersion: 1,
    product: "widget",
    version,
    publishedAt: "2026-08-04T12:00:00.000Z",
    artifacts: Object.fromEntries(artifacts),
  }))
}
