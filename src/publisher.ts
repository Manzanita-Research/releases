import {
  assertName,
  assertProduct,
  assertVersion,
  type ChannelManifest,
  type ReleaseManifest,
  jsonBytes,
  validateChannelManifest,
  validateReleaseManifest,
} from "./contracts.ts"
import { loadProductDefinition, loadStagedRelease, sha256File } from "./staging.ts"

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
const MUTABLE_CACHE = "public, max-age=60, must-revalidate"

export interface UploadOptions {
  readonly contentType: string
  readonly cacheControl: string
}

export interface ReleaseStorage {
  putFile(key: string, path: string, options: UploadOptions): Promise<void>
  putBytes(key: string, bytes: Uint8Array, options: UploadOptions): Promise<void>
}
export type PublicFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>


export interface PublishOptions {
  readonly stagingDirectory: string
  readonly registryDirectory: string
  readonly channel: string
  readonly origin: string
  readonly publishedAt?: string
  readonly dryRun?: boolean
}

export interface PublishResult {
  readonly release: ReleaseManifest
  readonly channel: ChannelManifest
  readonly uploadedKeys: readonly string[]
}

function releaseOrigin(raw: string): URL {
  const origin = new URL(raw)
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error("release origin must be a credential-free HTTPS URL")
  }
  origin.pathname = `${origin.pathname.replace(/\/*$/, "")}/`
  return origin
}

async function responseSha256(response: Response): Promise<{ readonly sha256: string; readonly size: number }> {
  if (!response.body) throw new Error("public response has no body")
  const hasher = new Bun.CryptoHasher("sha256")
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    hasher.update(chunk)
  }
  return { sha256: hasher.digest("hex"), size }
}

function verificationUrl(origin: URL, key: string): URL {
  const url = new URL(key, origin)
  url.searchParams.set("verify", crypto.randomUUID())
  return url
}

async function assertPublicMissing(origin: URL, key: string, fetcher: PublicFetch): Promise<void> {
  const response = await fetcher(verificationUrl(origin, key), {
    method: "HEAD",
    headers: { "cache-control": "no-cache" },
  })
  if (response.status === 404) return
  if (response.ok) throw new Error(`immutable collision at ${key}`)
  throw new Error(`could not check immutable destination ${key}: HTTP ${response.status}`)
}

async function verifyPublicFile(
  origin: URL,
  key: string,
  expectedSha256: string,
  expectedSize: number,
  fetcher: PublicFetch,
): Promise<void> {
  const response = await fetcher(verificationUrl(origin, key), {
    headers: { "cache-control": "no-cache" },
  })
  if (!response.ok) throw new Error(`public verification failed for ${key}: HTTP ${response.status}`)
  const actual = await responseSha256(response)
  if (actual.size !== expectedSize) {
    throw new Error(`public size mismatch for ${key}: expected ${expectedSize}, got ${actual.size}`)
  }
  if (actual.sha256 !== expectedSha256) {
    throw new Error(`public hash mismatch for ${key}: expected ${expectedSha256}, got ${actual.sha256}`)
  }
}

function sha256Bytes(bytes: Uint8Array): string {
  const hasher = new Bun.CryptoHasher("sha256")
  hasher.update(bytes)
  return hasher.digest("hex")
}

export async function publishRelease(
  options: PublishOptions,
  storage: ReleaseStorage,
  fetcher: PublicFetch = fetch,
): Promise<PublishResult> {
  const origin = releaseOrigin(options.origin)
  const staged = await loadStagedRelease(options.stagingDirectory, options.registryDirectory)
  if (staged.product.bootstrapChannel !== options.channel) {
    throw new Error(`channel ${options.channel} is not the bootstrap channel for ${staged.input.product}`)
  }
  const channel = assertName(options.channel, "channel")
  const publishedAt = options.publishedAt ?? new Date().toISOString()
  const release = validateReleaseManifest({
    schemaVersion: 1,
    product: staged.input.product,
    version: staged.input.version,
    publishedAt,
    artifacts: Object.fromEntries(
      Object.entries(staged.input.artifacts).map(([name, artifact]) => [name, {
        path: artifact.path,
        sha256: artifact.sha256,
        size: artifact.size,
        contentType: artifact.contentType,
      }]),
    ),
  })
  const releaseKey = `${release.product}/releases/${release.version}/release.json`
  const installerKey = `${release.product}/releases/${release.version}/install.sh`
  const checksumsKey = `${release.product}/releases/${release.version}/SHA256SUMS`
  const versionedKeys = [
    ...Object.values(release.artifacts).map((artifact) => artifact.path),
    checksumsKey,
    installerKey,
    releaseKey,
  ]
  if (new Set(versionedKeys).size !== versionedKeys.length) throw new Error("versioned release keys must be unique")

  const channelManifest = validateChannelManifest({
    schemaVersion: 1,
    product: release.product,
    channel,
    version: release.version,
    release: new URL(releaseKey, origin).href,
    updatedAt: publishedAt,
  })
  if (options.dryRun) return { release, channel: channelManifest, uploadedKeys: [] }

  for (const key of versionedKeys) await assertPublicMissing(origin, key, fetcher)

  const uploadedKeys: string[] = []
  for (const [name, artifact] of Object.entries(release.artifacts).sort(([left], [right]) => left.localeCompare(right))) {
    const path = staged.artifactPaths[name]
    if (!path) throw new Error(`missing validated artifact path for ${name}`)
    await storage.putFile(artifact.path, path, { contentType: artifact.contentType, cacheControl: IMMUTABLE_CACHE })
    uploadedKeys.push(artifact.path)
  }
  for (const artifact of Object.values(release.artifacts)) {
    await verifyPublicFile(origin, artifact.path, artifact.sha256, artifact.size, fetcher)
  }

  await storage.putFile(checksumsKey, staged.checksumsPath, { contentType: "text/plain", cacheControl: IMMUTABLE_CACHE })
  uploadedKeys.push(checksumsKey)
  await storage.putFile(installerKey, staged.installerPath, { contentType: "text/x-shellscript", cacheControl: IMMUTABLE_CACHE })
  uploadedKeys.push(installerKey)
  const releaseBytes = jsonBytes(release)
  await storage.putBytes(releaseKey, releaseBytes, { contentType: "application/json", cacheControl: IMMUTABLE_CACHE })
  uploadedKeys.push(releaseKey)

  const expectedVersioned = new Map<string, { readonly sha256: string; readonly size: number }>()
  for (const artifact of Object.values(release.artifacts)) {
    expectedVersioned.set(artifact.path, { sha256: artifact.sha256, size: artifact.size })
  }
  for (const [key, path] of [[checksumsKey, staged.checksumsPath], [installerKey, staged.installerPath]] as const) {
    expectedVersioned.set(key, { sha256: await sha256File(path), size: Bun.file(path).size })
  }
  expectedVersioned.set(releaseKey, { sha256: await sha256Bytes(releaseBytes), size: releaseBytes.byteLength })
  for (const [key, expected] of expectedVersioned) {
    await verifyPublicFile(origin, key, expected.sha256, expected.size, fetcher)
  }

  const channelKey = `${release.product}/channels/${channel}.json`
  const channelBytes = jsonBytes(channelManifest)
  await storage.putBytes(channelKey, channelBytes, { contentType: "application/json", cacheControl: MUTABLE_CACHE })
  uploadedKeys.push(channelKey)
  const bootstrapKey = `${release.product}/install.sh`
  await storage.putFile(bootstrapKey, staged.installerPath, { contentType: "text/x-shellscript", cacheControl: MUTABLE_CACHE })
  uploadedKeys.push(bootstrapKey)

  await verifyPublicFile(origin, channelKey, await sha256Bytes(channelBytes), channelBytes.byteLength, fetcher)
  await verifyPublicFile(origin, bootstrapKey, await sha256File(staged.installerPath), Bun.file(staged.installerPath).size, fetcher)
  return { release, channel: channelManifest, uploadedKeys }
}

export async function promoteRelease(
  options: {
    readonly product: string
    readonly version: string
    readonly channel: string
    readonly origin: string
    readonly registryDirectory: string
    readonly updatedAt?: string
    readonly dryRun?: boolean
  },
  storage: ReleaseStorage,
  fetcher: PublicFetch = fetch,
): Promise<ChannelManifest> {
  const origin = releaseOrigin(options.origin)
  const requestedProduct = assertProduct(options.product)
  const requestedVersion = assertVersion(options.version)
  const product = await loadProductDefinition(options.registryDirectory, requestedProduct)
  if (product.bootstrapChannel !== options.channel) throw new Error("promotion channel does not match the product bootstrap channel")
  const releaseKey = `${requestedProduct}/releases/${requestedVersion}/release.json`
  const releaseResponse = await fetcher(verificationUrl(origin, releaseKey), { headers: { "cache-control": "no-cache" } })
  if (!releaseResponse.ok) throw new Error(`release does not exist: HTTP ${releaseResponse.status}`)
  const release = validateReleaseManifest(await releaseResponse.json())
  if (release.product !== options.product || release.version !== options.version) throw new Error("release identity mismatch")
  for (const artifact of Object.values(release.artifacts)) {
    await verifyPublicFile(origin, artifact.path, artifact.sha256, artifact.size, fetcher)
  }
  const installerKey = `${release.product}/releases/${release.version}/install.sh`
  const installerResponse = await fetcher(verificationUrl(origin, installerKey), { headers: { "cache-control": "no-cache" } })
  if (!installerResponse.ok) throw new Error(`version installer is unavailable: HTTP ${installerResponse.status}`)
  const installerBytes = new Uint8Array(await installerResponse.arrayBuffer())
  if (installerBytes.byteLength === 0) throw new Error("version installer is empty")
  const channelManifest = validateChannelManifest({
    schemaVersion: 1,
    product: release.product,
    channel: options.channel,
    version: release.version,
    release: new URL(releaseKey, origin).href,
    updatedAt: options.updatedAt ?? new Date().toISOString(),
  })
  if (options.dryRun) return channelManifest
  await storage.putBytes(`${release.product}/channels/${options.channel}.json`, jsonBytes(channelManifest), {
    contentType: "application/json",
    cacheControl: MUTABLE_CACHE,
  })
  await storage.putBytes(`${release.product}/install.sh`, installerBytes, {
    contentType: "text/x-shellscript",
    cacheControl: MUTABLE_CACHE,
  })
  return channelManifest
}
