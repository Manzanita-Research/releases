import { resolve } from "node:path"
import { publishRelease } from "../src/publisher.ts"
import { WranglerR2Storage } from "../src/wrangler.ts"
import { parseArguments, required } from "./arguments.ts"

const { values, flags } = parseArguments(process.argv.slice(2))
const cwd = process.cwd()
const storage = new WranglerR2Storage({
  bucket: values.bucket ?? "manzanita-public-releases",
  config: values.config ?? resolve(cwd, "wrangler.jsonc"),
  cwd,
})
const result = await publishRelease({
  stagingDirectory: required(values, "from"),
  registryDirectory: values.registry ?? resolve(cwd, "products"),
  channel: required(values, "channel"),
  origin: values.origin ?? "https://releases.manzanita.dev/",
  publishedAt: values["published-at"],
  dryRun: flags.has("dry-run"),
}, storage)

console.log(`${flags.has("dry-run") ? "validated" : "published"} ${result.release.product} ${result.release.version}`)
for (const [name, artifact] of Object.entries(result.release.artifacts)) {
  console.log(`${name} ${artifact.size} ${artifact.sha256} ${artifact.path}`)
}
if (!flags.has("dry-run")) console.log(`channel ${result.channel.channel} -> ${result.channel.version}`)
