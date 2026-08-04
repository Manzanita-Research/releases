import rootIndex from "../static/index.html" with { type: "text" }
import trailsIndex from "../static/trails.html" with { type: "text" }
const ROOT_INDEX = String(rootIndex)
const TRAILS_INDEX = String(trailsIndex)


const IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
const MUTABLE_CACHE = "public, max-age=60, must-revalidate"
const INDEX_CACHE = "public, max-age=300, must-revalidate"
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/
const SAFE_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/
const KNOWN_PRODUCTS: Readonly<Record<string, true>> = { trails: true }

interface ReleaseObject {
  readonly size: number
  readonly httpEtag: string
  readonly range?: { readonly offset: number; readonly length: number }
  readonly body: ReadableStream<Uint8Array>
  writeHttpMetadata(headers: Headers): void
}

interface ReleaseHead {
  readonly size: number
  readonly httpEtag: string
  writeHttpMetadata(headers: Headers): void
}

export interface ReleaseBucket {
  head(key: string): Promise<ReleaseHead | null>
  get(key: string, options?: { readonly range?: { readonly offset: number; readonly length: number } }): Promise<ReleaseObject | null>
}

export interface Env {
  readonly RELEASES: ReleaseBucket
}

function responseHeaders(cacheControl: string): Headers {
  return new Headers({
    "cache-control": cacheControl,
    "x-content-type-options": "nosniff",
  })
}

function textResponse(body: string, status: number, headers: HeadersInit = {}): Response {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  })
}

function objectKey(pathname: string): string | null {
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    return null
  }
  if (!decoded.startsWith("/") || decoded.includes("\\") || decoded.includes("\0") || decoded.includes("//")) return null
  const segments = decoded.slice(1).split("/")
  if (segments.some((segment) => !SAFE_SEGMENT.test(segment) || segment === "." || segment === "..")) return null
  const product = segments[0]
  if (!product || !KNOWN_PRODUCTS[product]) return null
  if (segments.length === 2 && segments[1] === "install.sh") return segments.join("/")
  if (segments.length === 3 && segments[1] === "channels") {
    const file = segments[2] ?? ""
    if (file.endsWith(".json") && SAFE_NAME.test(file.slice(0, -5))) return segments.join("/")
  }
  if (segments.length === 4 && segments[1] === "releases" && SAFE_SEGMENT.test(segments[2] ?? "") && SAFE_SEGMENT.test(segments[3] ?? "")) {
    return segments.join("/")
  }
  return null
}

function cacheControl(key: string): string {
  return key.includes("/releases/") ? IMMUTABLE_CACHE : MUTABLE_CACHE
}

function contentType(key: string): string {
  if (key.endsWith(".json")) return "application/json"
  if (key.endsWith(".sh")) return "text/x-shellscript; charset=utf-8"
  if (key.endsWith("SHA256SUMS")) return "text/plain; charset=utf-8"
  return "application/octet-stream"
}

function requestedRange(header: string, size: number): { readonly offset: number; readonly length: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header)
  if (!match || (!match[1] && !match[2])) return null
  if (match[1]) {
    const start = Number(match[1])
    const requestedEnd = match[2] ? Number(match[2]) : size - 1
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(requestedEnd) || start >= size || requestedEnd < start) return null
    const end = Math.min(requestedEnd, size - 1)
    return { offset: start, length: end - start + 1 }
  }
  const suffix = Number(match[2])
  if (!Number.isSafeInteger(suffix) || suffix <= 0) return null
  const length = Math.min(suffix, size)
  return { offset: size - length, length }
}

async function serveObject(request: Request, env: Env, key: string): Promise<Response> {
  const metadata = await env.RELEASES.head(key)
  if (!metadata) return textResponse("Not found\n", 404)
  const headers = responseHeaders(cacheControl(key))
  metadata.writeHttpMetadata(headers)
  headers.set("content-type", headers.get("content-type") ?? contentType(key))
  headers.set("etag", metadata.httpEtag)
  headers.set("accept-ranges", "bytes")

  if (request.method === "HEAD") {
    headers.set("content-length", String(metadata.size))
    return new Response(null, { status: 200, headers })
  }

  const rangeHeader = request.headers.get("range")
  if (rangeHeader) {
    const range = requestedRange(rangeHeader, metadata.size)
    if (!range) {
      headers.set("content-range", `bytes */${metadata.size}`)
      headers.set("content-length", "0")
      return new Response(null, { status: 416, headers })
    }
    const object = await env.RELEASES.get(key, { range })
    if (!object) return textResponse("Not found\n", 404)
    headers.set("content-length", String(range.length))
    headers.set("content-range", `bytes ${range.offset}-${range.offset + range.length - 1}/${metadata.size}`)
    return new Response(object.body, { status: 206, headers })
  }

  const object = await env.RELEASES.get(key)
  if (!object) return textResponse("Not found\n", 404)
  headers.set("content-length", String(metadata.size))
  return new Response(object.body, { status: 200, headers })
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse("Method not allowed\n", 405, { allow: "GET, HEAD" })
  }
  const url = new URL(request.url)
  if (url.pathname === "/") {
    const headers = responseHeaders(INDEX_CACHE)
    headers.set("content-type", "text/html; charset=utf-8")
    return new Response(request.method === "HEAD" ? null : ROOT_INDEX, { status: 200, headers })
  }
  if (url.pathname === "/trails" || url.pathname === "/trails/") {
    const headers = responseHeaders(INDEX_CACHE)
    headers.set("content-type", "text/html; charset=utf-8")
    return new Response(request.method === "HEAD" ? null : TRAILS_INDEX, { status: 200, headers })
  }
  const key = objectKey(url.pathname)
  if (!key) return textResponse("Not found\n", 404)
  try {
    return await serveObject(request, env, key)
  } catch {
    return textResponse("Release service unavailable\n", 500)
  }
}

export default { fetch: handleRequest }
