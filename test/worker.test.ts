import { describe, expect, test } from "bun:test"
import { handleRequest, type Env, type ReleaseBucket } from "../worker/index.ts"

function body(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
}

class MemoryBucket implements ReleaseBucket {
  readonly objects = new Map<string, { readonly bytes: Uint8Array; readonly contentType: string }>()

  async head(key: string) {
    const entry = this.objects.get(key)
    if (!entry) return null
    return {
      size: entry.bytes.byteLength,
      httpEtag: '"test-etag"',
      writeHttpMetadata(headers: Headers) { headers.set("content-type", entry.contentType) },
    }
  }

  async get(key: string, options?: { readonly range?: { readonly offset: number; readonly length: number } }) {
    const entry = this.objects.get(key)
    if (!entry) return null
    const range = options?.range
    const bytes = range ? entry.bytes.slice(range.offset, range.offset + range.length) : entry.bytes
    return {
      size: entry.bytes.byteLength,
      httpEtag: '"test-etag"',
      range,
      body: body(bytes),
      writeHttpMetadata(headers: Headers) { headers.set("content-type", entry.contentType) },
    }
  }
}

function fixture(): { readonly bucket: MemoryBucket; readonly env: Env } {
  const bucket = new MemoryBucket()
  bucket.objects.set("trails/releases/0.1.0-alpha.4/trails-darwin-arm64", {
    bytes: new TextEncoder().encode("0123456789"),
    contentType: "application/octet-stream",
  })
  bucket.objects.set("trails/channels/alpha.json", {
    bytes: new TextEncoder().encode('{"version":"0.1.0-alpha.4"}\n'),
    contentType: "application/json",
  })
  bucket.objects.set("trails/install.sh", {
    bytes: new TextEncoder().encode("#!/bin/sh\n"),
    contentType: "text/x-shellscript",
  })
  return { bucket, env: { RELEASES: bucket } }
}

describe("read-only release Worker", () => {
  test("serves GET and HEAD with correct metadata", async () => {
    const { env } = fixture()
    const url = "https://releases.example/trails/releases/0.1.0-alpha.4/trails-darwin-arm64"
    const get = await handleRequest(new Request(url), env)
    expect(get.status).toBe(200)
    expect(await get.text()).toBe("0123456789")
    expect(get.headers.get("content-length")).toBe("10")
    expect(get.headers.get("content-type")).toBe("application/octet-stream")
    expect(get.headers.get("accept-ranges")).toBe("bytes")
    expect(get.headers.get("cache-control")).toContain("immutable")

    const head = await handleRequest(new Request(url, { method: "HEAD" }), env)
    expect(head.status).toBe(200)
    expect(head.headers.get("content-length")).toBe("10")
    expect(await head.text()).toBe("")
  })

  test("serves bounded, open-ended, and suffix ranges", async () => {
    const { env } = fixture()
    const url = "https://releases.example/trails/releases/0.1.0-alpha.4/trails-darwin-arm64"
    const bounded = await handleRequest(new Request(url, { headers: { range: "bytes=2-5" } }), env)
    expect(bounded.status).toBe(206)
    expect(await bounded.text()).toBe("2345")
    expect(bounded.headers.get("content-range")).toBe("bytes 2-5/10")
    expect(bounded.headers.get("content-length")).toBe("4")

    const suffix = await handleRequest(new Request(url, { headers: { range: "bytes=-3" } }), env)
    expect(await suffix.text()).toBe("789")
    const open = await handleRequest(new Request(url, { headers: { range: "bytes=7-" } }), env)
    expect(await open.text()).toBe("789")
  })

  test("returns 416 for malformed or unsatisfiable ranges", async () => {
    const { env } = fixture()
    const url = "https://releases.example/trails/releases/0.1.0-alpha.4/trails-darwin-arm64"
    for (const range of ["bytes=20-30", "bytes=5-2", "bytes=0-1,4-5", "items=0-1"]) {
      const response = await handleRequest(new Request(url, { headers: { range } }), env)
      expect(response.status).toBe(416)
      expect(response.headers.get("content-range")).toBe("bytes */10")
    }
  })

  test("uses mutable cache headers for exact channel and bootstrap paths", async () => {
    const { env } = fixture()
    for (const path of ["/trails/channels/alpha.json", "/trails/install.sh"]) {
      const response = await handleRequest(new Request(`https://releases.example${path}`), env)
      expect(response.status).toBe(200)
      expect(response.headers.get("cache-control")).toBe("public, max-age=60, must-revalidate")
    }
  })

  test("serves only known indexes and safe object paths", async () => {
    const { env } = fixture()
    const root = await handleRequest(new Request("https://releases.example/"), env)
    expect(root.status).toBe(200)
    expect(await root.text()).toContain("Manzanita")
    const product = await handleRequest(new Request("https://releases.example/trails/"), env)
    expect(product.status).toBe(200)
    expect(await product.text()).toContain("Trails")

    for (const path of [
      "/unknown/install.sh",
      "/trails/private.txt",
      "/trails/releases/../secret",
      "/trails/releases/%2e%2e/secret",
      "/trails//install.sh",
    ]) {
      const response = await handleRequest(new Request(`https://releases.example${path}`), env)
      expect(response.status).toBe(404)
      expect(await response.text()).toBe("Not found\n")
    }
  })

  test("rejects all mutation methods", async () => {
    const { env } = fixture()
    const response = await handleRequest(new Request("https://releases.example/trails/install.sh", { method: "PUT" }), env)
    expect(response.status).toBe(405)
    expect(response.headers.get("allow")).toBe("GET, HEAD")
  })
})
