import { lstat, readFile, realpath } from "node:fs/promises"
import { basename, join, resolve } from "node:path"
import {
  type ProductDefinition,
  type ReleaseInput,
  type StagedArtifact,
  validateProductDefinition,
  validateReleaseInput,
} from "./contracts.ts"

export interface StagedRelease {
  readonly directory: string
  readonly input: ReleaseInput
  readonly product: ProductDefinition
  readonly artifactPaths: Readonly<Record<string, string>>
  readonly installerPath: string
  readonly checksumsPath: string
}

export async function sha256File(path: string): Promise<string> {
  const hasher = new Bun.CryptoHasher("sha256")
  for await (const chunk of Bun.file(path).stream()) hasher.update(chunk)
  return hasher.digest("hex")
}

async function regularFile(path: string, label: string): Promise<number> {
  const info = await lstat(path)
  if (info.isSymbolicLink()) throw new Error(`${label} must not be a symlink`)
  if (!info.isFile()) throw new Error(`${label} must be a regular file`)
  if (info.size <= 0) throw new Error(`${label} must not be empty`)
  return info.size
}

async function parseJson(path: string, label: string): Promise<unknown> {
  await regularFile(path, label)
  try {
    return JSON.parse(await readFile(path, "utf8"))
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error })
  }
}

export async function loadProductDefinition(registryDirectory: string, product: string): Promise<ProductDefinition> {
  const productPath = resolve(registryDirectory, product, "product.json")
  const definition = validateProductDefinition(await parseJson(productPath, `product registry entry ${product}`))
  if (definition.product !== product) throw new Error(`product registry entry ${product} has the wrong product`)
  return definition
}

function expectedChecksums(artifacts: Readonly<Record<string, StagedArtifact>>): string {
  return Object.values(artifacts)
    .sort((left, right) => left.file.localeCompare(right.file))
    .map((entry) => `${entry.sha256}  ${entry.file}\n`)
    .join("")
}

export async function loadStagedRelease(
  stagingDirectory: string,
  registryDirectory: string,
): Promise<StagedRelease> {
  const directory = resolve(stagingDirectory)
  const directoryInfo = await lstat(directory)
  if (directoryInfo.isSymbolicLink()) throw new Error("staging directory must not be a symlink")
  if (!directoryInfo.isDirectory()) throw new Error("staging path must be a directory")

  const input = validateReleaseInput(await parseJson(join(directory, "release-input.json"), "release-input.json"))
  const product = await loadProductDefinition(registryDirectory, input.product)
  const stagedNames = Object.keys(input.artifacts).sort()
  const registeredNames = [...product.artifacts].sort()
  if (stagedNames.join("\n") !== registeredNames.join("\n")) {
    throw new Error(`staged artifacts do not match the ${input.product} product registry`)
  }

  const canonicalDirectory = await realpath(directory)
  const artifactPaths: Record<string, string> = {}
  for (const [name, artifact] of Object.entries(input.artifacts)) {
    const path = join(directory, artifact.file)
    if (basename(path) !== artifact.file) throw new Error(`artifact ${name} escapes the staging directory`)
    const size = await regularFile(path, `artifact ${name}`)
    if (await realpath(path) !== join(canonicalDirectory, artifact.file)) {
      throw new Error(`artifact ${name} escapes the staging directory`)
    }
    if (size !== artifact.size) throw new Error(`artifact ${name} size mismatch: expected ${artifact.size}, got ${size}`)
    const sha256 = await sha256File(path)
    if (sha256 !== artifact.sha256) throw new Error(`artifact ${name} hash mismatch: expected ${artifact.sha256}, got ${sha256}`)
    artifactPaths[name] = path
  }

  const installerPath = join(directory, "install.sh")
  const checksumsPath = join(directory, "SHA256SUMS")
  await regularFile(installerPath, "install.sh")
  await regularFile(checksumsPath, "SHA256SUMS")
  const checksums = await readFile(checksumsPath, "utf8")
  const expected = expectedChecksums(input.artifacts)
  if (checksums !== expected) throw new Error("SHA256SUMS does not match the staged artifacts")

  return { directory, input, product, artifactPaths, installerPath, checksumsPath }
}
