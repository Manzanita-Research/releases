import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  validateChannelManifest,
  validateReleaseManifest,
} from "../src/contracts.ts"
import { loadProductDefinition } from "../src/staging.ts"
import { parseArguments, required } from "./arguments.ts"

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
const MUTABLE_CACHE = "public, max-age=60, must-revalidate"

function secureOrigin(raw: string): URL {
  const origin = new URL(raw)
  if (origin.protocol !== "https:" || origin.username || origin.password || origin.search || origin.hash) {
    throw new Error("release origin must be a credential-free HTTPS URL")
  }
  origin.pathname = `${origin.pathname.replace(/\/*$/, "")}/`
  return origin
}

async function get(url: URL, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, { ...init, headers: { "cache-control": "no-cache", ...init?.headers } })
  if (!response.ok) throw new Error(`${init?.method ?? "GET"} ${url.pathname} failed: HTTP ${response.status}`)
  return response
}

async function responseDigest(response: Response): Promise<{ readonly sha256: string; readonly size: number }> {
  if (!response.body) throw new Error("response body is missing")
  const hasher = new Bun.CryptoHasher("sha256")
  let size = 0
  for await (const chunk of response.body) {
    hasher.update(chunk)
    size += chunk.byteLength
  }
  return { sha256: hasher.digest("hex"), size }
}

async function shellSyntax(bytes: Uint8Array): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "manzanita-installer-verify-"))
  const path = join(directory, "install.sh")
  try {
    await writeFile(path, bytes)
    await chmod(path, 0o700)
    const process = Bun.spawn(["/bin/sh", "-n", path], { stdout: "pipe", stderr: "pipe" })
    const [code, stderr] = await Promise.all([process.exited, new Response(process.stderr).text()])
    if (code !== 0) throw new Error(`installer shell syntax failed: ${stderr.trim()}`)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const { values } = parseArguments(process.argv.slice(2))
const origin = secureOrigin(values.origin ?? "https://releases.manzanita.dev/")
const productName = required(values, "product")
const channelName = required(values, "channel")
const product = await loadProductDefinition(values.registry ?? resolve("products"), productName)
if (product.bootstrapChannel !== channelName) throw new Error("channel does not match the product bootstrap channel")

const channelUrl = new URL(`${productName}/channels/${channelName}.json`, origin)
const channelResponse = await get(channelUrl)
if (channelResponse.headers.get("cache-control") !== MUTABLE_CACHE) throw new Error("channel cache policy is incorrect")
const channel = validateChannelManifest(await channelResponse.json())
if (channel.product !== productName || channel.channel !== channelName) throw new Error("channel identity mismatch")

const releaseResponse = await get(new URL(channel.release))
if (releaseResponse.headers.get("cache-control") !== IMMUTABLE_CACHE) throw new Error("release manifest cache policy is incorrect")
const release = validateReleaseManifest(await releaseResponse.json())
if (release.product !== channel.product || release.version !== channel.version) throw new Error("release pointer identity mismatch")
const names = Object.keys(release.artifacts).sort()
if (names.join("\n") !== [...product.artifacts].sort().join("\n")) throw new Error("release artifacts do not match the product registry")

for (const [name, artifact] of Object.entries(release.artifacts)) {
  const url = new URL(artifact.path, origin)
  const head = await get(url, { method: "HEAD" })
  if (head.headers.get("content-length") !== String(artifact.size)) throw new Error(`${name} HEAD size mismatch`)
  if (head.headers.get("accept-ranges") !== "bytes") throw new Error(`${name} does not advertise byte ranges`)
  if (head.headers.get("cache-control") !== IMMUTABLE_CACHE) throw new Error(`${name} cache policy is incorrect`)
  const digest = await responseDigest(await get(url))
  if (digest.size !== artifact.size) throw new Error(`${name} public size mismatch`)
  if (digest.sha256 !== artifact.sha256) throw new Error(`${name} public SHA-256 mismatch`)
  const range = await fetch(url, { headers: { range: "bytes=0-0", "cache-control": "no-cache" } })
  if (range.status !== 206 || range.headers.get("content-range") !== `bytes 0-0/${artifact.size}`) {
    throw new Error(`${name} range request failed`)
  }
  console.log(`${name} ${artifact.size} ${artifact.sha256}`)
}

const releasePrefix = `${release.product}/releases/${release.version}/`
const [versionInstallerResponse, bootstrapResponse, checksumsResponse] = await Promise.all([
  get(new URL(`${releasePrefix}install.sh`, origin)),
  get(new URL(`${release.product}/install.sh`, origin)),
  get(new URL(`${releasePrefix}SHA256SUMS`, origin)),
])
if (versionInstallerResponse.headers.get("cache-control") !== IMMUTABLE_CACHE) throw new Error("version installer cache policy is incorrect")
if (bootstrapResponse.headers.get("cache-control") !== MUTABLE_CACHE) throw new Error("bootstrap cache policy is incorrect")
const [versionInstaller, bootstrap, checksums] = await Promise.all([
  versionInstallerResponse.bytes(),
  bootstrapResponse.bytes(),
  checksumsResponse.text(),
])
if (!Bun.deepEquals(versionInstaller, bootstrap)) throw new Error("bootstrap installer does not match the channel release installer")
await shellSyntax(versionInstaller)
const expectedChecksums = Object.values(release.artifacts)
  .sort((left, right) => left.path.localeCompare(right.path))
  .map((artifact) => `${artifact.sha256}  ${artifact.path.slice(releasePrefix.length)}\n`)
  .join("")
if (checksums !== expectedChecksums) throw new Error("public SHA256SUMS does not match the release manifest")
console.log(`verified ${release.product} ${release.version} on ${origin.origin}`)
