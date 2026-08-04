# Manzanita releases

Shared public release transport for Manzanita Research software.

This repository owns immutable artifact storage, versioned release and mutable channel manifests, publication validation and ordering, promotion/rollback, and the trusted `https://releases.manzanita.dev/` hostname. Product repositories continue to own compilation, packaging, product-specific installers, version selection, signing/notarization, and creation of a validated staging directory.

Binary release artifacts and staging output never belong in this Git repository. They are stored in the private `manzanita-public-releases` R2 bucket and served only through the read-only Worker.

## Public contract

Trails currently uses:

```text
https://releases.manzanita.dev/trails/install.sh
https://releases.manzanita.dev/trails/channels/alpha.json
https://releases.manzanita.dev/trails/releases/<version>/release.json
https://releases.manzanita.dev/trails/releases/<version>/install.sh
https://releases.manzanita.dev/trails/releases/<version>/trails-darwin-arm64
https://releases.manzanita.dev/trails/releases/<version>/trails-darwin-x64
https://releases.manzanita.dev/trails/releases/<version>/SHA256SUMS
```

`schema/release-manifest.schema.json` defines immutable release metadata. It deliberately has no channel field. `schema/channel-manifest.schema.json` defines a mutable pointer to one immutable release. Both contracts use `schemaVersion: 1`; unknown versions and fields are rejected.

Versioned object keys are immutable. The publisher checks every destination before uploading and refuses the entire attempt if any object exists. Promotion and rollback update only the channel manifest and stable installer; they never mutate or delete versioned objects.

## Product staging contract

A product passes an explicit staging directory containing:

```text
release-input.json
install.sh
SHA256SUMS
<artifact files declared by release-input.json>
```

`release-input.json` supplies the product, version, artifact names, immutable destination paths, content types, byte sizes, and SHA-256 hashes. The publisher rejects unregistered products, unsafe segments, symlinks, path traversal, missing files, duplicate paths/files, and any size or hash mismatch. Product definitions under `products/` identify the exact artifact set and bootstrap channel; product-specific installer logic stays in the product repository.

## Operator release

From the Trails repository, build and validate a complete product-owned staging directory:

```sh
bun install --frozen-lockfile
bun run release:stage
```

From this repository, install the locked toolchain and validate without uploading:

```sh
bun install --frozen-lockfile
bun run publish -- \
  --from /absolute/path/to/trails/dist/release/trails/<version> \
  --channel alpha \
  --dry-run
```

Publish with the same explicit directory:

```sh
bun run publish -- \
  --from /absolute/path/to/trails/dist/release/trails/<version> \
  --channel alpha
```

The publisher performs this order:

1. Validate the staging directory, registered product, manifests, files, sizes, hashes, and paths locally.
2. Refuse any existing versioned destination object.
3. Upload versioned binary artifacts.
4. Download those binaries through the public Worker and verify byte size and SHA-256.
5. Upload `SHA256SUMS`, the version installer, and immutable release manifest.
6. Download and verify every versioned object through the public Worker again.
7. Update the channel manifest.
8. Update the stable product installer last.

A failed immutable upload never changes the current channel or bootstrap installer.

Verify the live channel, manifests, full downloads, `HEAD`, range responses, cache headers, checksums, and installer shell syntax:

```sh
bun run verify -- --product trails --channel alpha
```

## Promotion and rollback

Promotion and rollback use the same command. The target release must already exist and pass public artifact verification:

```sh
bun run promote -- \
  --product trails \
  --version <already-published-version> \
  --channel alpha \
  --dry-run

bun run promote -- \
  --product trails \
  --version <already-published-version> \
  --channel alpha
```

Selecting an older immutable version is a rollback. The command updates the channel manifest first and copies that release's installer to the stable `/trails/install.sh` URL last.

## Infrastructure operations

Provision the private bucket once:

```sh
bunx wrangler r2 bucket create manzanita-public-releases
```

Deploy the Worker and its configured `releases.manzanita.dev` Custom Domain:

```sh
bun run worker:dry-run
bun run worker:deploy
```

Cloudflare creates the Custom Domain DNS record and certificate for the active `manzanita.dev` zone. The Worker exposes only `GET` and `HEAD`, implements byte ranges, returns deliberate errors, and permits only known product release paths. It has no upload API and never lists bucket contents. Authenticated publication uses Wrangler's operator credentials.

## Development verification

```sh
bun test
bun run check
bun run worker:dry-run
bun run worker:dev
```

Tests cover manifest validation, unsafe paths, staging integrity, immutable collisions, upload ordering, incomplete publication, promotion/rollback, Worker `GET`/`HEAD`/ranges, cache policy, and unknown paths.
