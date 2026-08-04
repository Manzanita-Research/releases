const PRODUCT_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.-]{0,127}$/
const NAME_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}$/
const FILE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/
const SHA256_PATTERN = /^[a-f0-9]{64}$/
const CONTENT_TYPE_PATTERN = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/

export interface ReleaseArtifact {
  readonly path: string
  readonly sha256: string
  readonly size: number
  readonly contentType: string
}

export interface ReleaseManifest {
  readonly schemaVersion: 1
  readonly product: string
  readonly version: string
  readonly publishedAt: string
  readonly artifacts: Readonly<Record<string, ReleaseArtifact>>
}

export interface ChannelManifest {
  readonly schemaVersion: 1
  readonly product: string
  readonly channel: string
  readonly version: string
  readonly release: string
  readonly updatedAt: string
}

export interface StagedArtifact extends ReleaseArtifact {
  readonly file: string
}

export interface ReleaseInput {
  readonly schemaVersion: 1
  readonly product: string
  readonly version: string
  readonly artifacts: Readonly<Record<string, StagedArtifact>>
}

export interface ProductDefinition {
  readonly schemaVersion: 1
  readonly product: string
  readonly displayName: string
  readonly bootstrapChannel: string
  readonly artifacts: readonly string[]
}

function object(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be an object`)
  }
  return value as Record<string, unknown>
}

function exactKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedKeys = new Set(allowed)
  const unknown = Object.keys(value).filter((key) => !allowedKeys.has(key))
  if (unknown.length > 0) throw new Error(`${label} has unknown fields: ${unknown.join(", ")}`)
  const missing = allowed.filter((key) => !(key in value))
  if (missing.length > 0) throw new Error(`${label} is missing fields: ${missing.join(", ")}`)
}

function string(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new Error(`${label} must be a non-empty string`)
  return value
}

export function assertProduct(value: unknown, label = "product"): string {
  const result = string(value, label)
  if (!PRODUCT_PATTERN.test(result)) throw new Error(`${label} is unsafe`)
  return result
}

export function assertVersion(value: unknown, label = "version"): string {
  const result = string(value, label)
  if (!VERSION_PATTERN.test(result) || result === "." || result === ".." || result.includes("..")) {
    throw new Error(`${label} is unsafe`)
  }
  return result
}

export function assertName(value: unknown, label: string): string {
  const result = string(value, label)
  if (!NAME_PATTERN.test(result)) throw new Error(`${label} is unsafe`)
  return result
}

export function assertFileName(value: unknown, label: string): string {
  const result = string(value, label)
  if (!FILE_PATTERN.test(result) || result === "." || result === ".." || result.includes("..")) {
    throw new Error(`${label} is unsafe`)
  }
  return result
}

function timestamp(value: unknown, label: string): string {
  const result = string(value, label)
  const parsed = new Date(result)
  if (!Number.isFinite(parsed.valueOf()) || parsed.toISOString() !== result) {
    throw new Error(`${label} must be an ISO-8601 UTC timestamp`)
  }
  return result
}

function artifact(value: unknown, label: string, staged: boolean): ReleaseArtifact | StagedArtifact {
  const record = object(value, label)
  const fields = staged ? ["file", "path", "sha256", "size", "contentType"] : ["path", "sha256", "size", "contentType"]
  exactKeys(record, fields, label)
  const path = string(record.path, `${label}.path`)
  const sha256 = string(record.sha256, `${label}.sha256`)
  if (!SHA256_PATTERN.test(sha256)) throw new Error(`${label}.sha256 must be lowercase SHA-256`)
  if (!Number.isSafeInteger(record.size) || (record.size as number) <= 0) {
    throw new Error(`${label}.size must be a positive integer`)
  }
  const contentType = string(record.contentType, `${label}.contentType`)
  if (!CONTENT_TYPE_PATTERN.test(contentType)) throw new Error(`${label}.contentType is invalid`)
  const base = { path, sha256, size: record.size as number, contentType }
  return staged ? { file: assertFileName(record.file, `${label}.file`), ...base } : base
}

function artifacts(
  value: unknown,
  product: string,
  version: string,
  staged: boolean,
): Record<string, ReleaseArtifact | StagedArtifact> {
  const record = object(value, "artifacts")
  const names = Object.keys(record)
  if (names.length === 0) throw new Error("artifacts must not be empty")
  const result: Record<string, ReleaseArtifact | StagedArtifact> = {}
  const paths = new Set<string>()
  const files = new Set<string>()
  for (const name of names.sort()) {
    assertName(name, `artifact name ${name}`)
    const entry = artifact(record[name], `artifacts.${name}`, staged)
    const prefix = `${product}/releases/${version}/`
    if (!entry.path.startsWith(prefix)) throw new Error(`artifacts.${name}.path must be under ${prefix}`)
    const relative = entry.path.slice(prefix.length)
    assertFileName(relative, `artifacts.${name}.path filename`)
    if (paths.has(entry.path)) throw new Error(`duplicate artifact path: ${entry.path}`)
    paths.add(entry.path)
    if (staged) {
      const file = (entry as StagedArtifact).file
      if (files.has(file)) throw new Error(`duplicate artifact file: ${file}`)
      if (relative !== file) throw new Error(`artifacts.${name}.path filename must equal file`)
      files.add(file)
    }
    result[name] = entry
  }
  return result
}

export function validateReleaseManifest(value: unknown): ReleaseManifest {
  const record = object(value, "release manifest")
  exactKeys(record, ["schemaVersion", "product", "version", "publishedAt", "artifacts"], "release manifest")
  if (record.schemaVersion !== 1) throw new Error("unsupported release manifest schemaVersion")
  const product = assertProduct(record.product)
  const version = assertVersion(record.version)
  return {
    schemaVersion: 1,
    product,
    version,
    publishedAt: timestamp(record.publishedAt, "publishedAt"),
    artifacts: artifacts(record.artifacts, product, version, false) as Record<string, ReleaseArtifact>,
  }
}

export function validateReleaseInput(value: unknown): ReleaseInput {
  const record = object(value, "release input")
  exactKeys(record, ["schemaVersion", "product", "version", "artifacts"], "release input")
  if (record.schemaVersion !== 1) throw new Error("unsupported release input schemaVersion")
  const product = assertProduct(record.product)
  const version = assertVersion(record.version)
  return {
    schemaVersion: 1,
    product,
    version,
    artifacts: artifacts(record.artifacts, product, version, true) as Record<string, StagedArtifact>,
  }
}

export function validateChannelManifest(value: unknown): ChannelManifest {
  const record = object(value, "channel manifest")
  exactKeys(record, ["schemaVersion", "product", "channel", "version", "release", "updatedAt"], "channel manifest")
  if (record.schemaVersion !== 1) throw new Error("unsupported channel manifest schemaVersion")
  const product = assertProduct(record.product)
  const channel = assertName(record.channel, "channel")
  const version = assertVersion(record.version)
  const release = new URL(string(record.release, "release"))
  if (release.protocol !== "https:" || release.username || release.password || release.search || release.hash) {
    throw new Error("release must be a credential-free HTTPS URL")
  }
  if (release.pathname !== `/${product}/releases/${version}/release.json`) {
    throw new Error("release URL does not match product and version")
  }
  return {
    schemaVersion: 1,
    product,
    channel,
    version,
    release: release.href,
    updatedAt: timestamp(record.updatedAt, "updatedAt"),
  }
}

export function validateProductDefinition(value: unknown): ProductDefinition {
  const record = object(value, "product definition")
  exactKeys(record, ["schemaVersion", "product", "displayName", "bootstrapChannel", "artifacts"], "product definition")
  if (record.schemaVersion !== 1) throw new Error("unsupported product definition schemaVersion")
  if (!Array.isArray(record.artifacts) || record.artifacts.length === 0) {
    throw new Error("product artifacts must be a non-empty array")
  }
  const artifacts = record.artifacts.map((entry, index) => assertName(entry, `artifacts[${index}]`))
  if (new Set(artifacts).size !== artifacts.length) throw new Error("product artifacts must be unique")
  return {
    schemaVersion: 1,
    product: assertProduct(record.product),
    displayName: string(record.displayName, "displayName"),
    bootstrapChannel: assertName(record.bootstrapChannel, "bootstrapChannel"),
    artifacts,
  }
}

export function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`)
}
