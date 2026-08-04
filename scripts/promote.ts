import { resolve } from "node:path"
import { promoteRelease } from "../src/publisher.ts"
import { WranglerR2Storage } from "../src/wrangler.ts"
import { parseArguments, required } from "./arguments.ts"

const { values, flags } = parseArguments(process.argv.slice(2))
const cwd = process.cwd()
const storage = new WranglerR2Storage({
  bucket: values.bucket ?? "manzanita-public-releases",
  config: values.config ?? resolve(cwd, "wrangler.jsonc"),
  cwd,
})
const channel = await promoteRelease({
  product: required(values, "product"),
  version: required(values, "version"),
  channel: required(values, "channel"),
  origin: values.origin ?? "https://releases.manzanita.dev/",
  registryDirectory: values.registry ?? resolve(cwd, "products"),
  updatedAt: values["updated-at"],
  dryRun: flags.has("dry-run"),
}, storage)
console.log(`${flags.has("dry-run") ? "validated" : "promoted"} ${channel.product} ${channel.channel} -> ${channel.version}`)
