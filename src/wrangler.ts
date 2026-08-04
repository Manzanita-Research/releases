import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import type { ReleaseStorage, UploadOptions } from "./publisher.ts"

export interface WranglerStorageOptions {
  readonly bucket: string
  readonly config: string
  readonly cwd: string
}

export class WranglerR2Storage implements ReleaseStorage {
  readonly #bucket: string
  readonly #config: string
  readonly #cwd: string

  constructor(options: WranglerStorageOptions) {
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(options.bucket)) throw new Error("unsafe R2 bucket name")
    this.#bucket = options.bucket
    this.#config = resolve(options.config)
    this.#cwd = resolve(options.cwd)
  }

  async #put(key: string, path: string, options: UploadOptions): Promise<void> {
    if (key.startsWith("/") || key.includes("\\") || key.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
      throw new Error(`unsafe R2 object key: ${key}`)
    }
    const command = [
      "bunx",
      "wrangler",
      "r2",
      "object",
      "put",
      `${this.#bucket}/${key}`,
      "--remote",
      "--file",
      path,
      "--content-type",
      options.contentType,
      "--cache-control",
      options.cacheControl,
      "--config",
      this.#config,
    ]
    const process = Bun.spawn(command, { cwd: this.#cwd, stdout: "pipe", stderr: "pipe" })
    const [exitCode, stdout, stderr] = await Promise.all([
      process.exited,
      new Response(process.stdout).text(),
      new Response(process.stderr).text(),
    ])
    if (exitCode !== 0) throw new Error(`R2 upload failed for ${key}: ${stderr.trim() || stdout.trim()}`)
  }

  async putFile(key: string, path: string, options: UploadOptions): Promise<void> {
    await this.#put(key, resolve(path), options)
  }

  async putBytes(key: string, bytes: Uint8Array, options: UploadOptions): Promise<void> {
    const directory = await mkdtemp(join(tmpdir(), "manzanita-release-upload-"))
    const path = join(directory, "object")
    try {
      await writeFile(path, bytes)
      await this.#put(key, path, options)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }
}
