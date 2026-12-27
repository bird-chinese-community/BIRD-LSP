import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { defaultReleaseURL } from "@birdcc/dn42-ipdb";
import { lock } from "proper-lockfile";
import { z } from "zod";

// SDK 0.4 addresses a release by the sorted checksums of these seven files.
// Other downloads in the public manifest (XDB, Parquet, etc.) are independent.
const sha256 = z.hash("sha256");
const manifest = z.object({
  "DN42-IPDB-ASN.mmdb": sha256,
  "DN42-IPDB-City.mmdb": sha256,
  "DN42-IPDB-Connection-Type.mmdb": sha256,
  "DN42-IPDB-Country.mmdb": sha256,
  "LICENSE-Unicode.txt": sha256,
  "asn-index.json": sha256,
  "metadata.json": sha256,
});
const MANIFEST_LIMIT = 64 * 1024;
const NOTICE_LIMIT = 1024 * 1024;
const ARTIFACT_LIMIT = 32 * 1024 * 1024;
const cacheRoot = (cacheDir: string) => join(cacheDir, "typescript", "v2");

const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

// openCachedBundle follows atomic pointer replacements. Only reuse its reader
// if the same pointer is still installed when we take the writer lock.
export async function pointerStamp(
  cacheDir: string,
): Promise<string | undefined> {
  try {
    const info = await stat(join(cacheRoot(cacheDir), "current.json"), {
      bigint: true,
    });
    return `${info.dev}:${info.ino}:${info.ctimeNs}`;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return undefined;
    throw error;
  }
}

export type LoadedRelease = { version: string } | { stamp: string | undefined };

async function readChecksums(response: Response) {
  if (!response.body) throw new Error("Empty DN42 checksums.json response");
  const tooLarge = "DN42 checksums.json exceeds 64 KiB";
  if (Number(response.headers.get("content-length")) > MANIFEST_LIMIT) {
    await response.body.cancel();
    throw new Error(tooLarge);
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MANIFEST_LIMIT) throw new Error(tooLarge);
    chunks.push(chunk);
  }
  return manifest.parse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

async function publishedChecksums(base: string, signal: AbortSignal) {
  if (/[@?#\\\s]/.test(base)) return;
  const url = new URL(base);
  const loopback =
    url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !loopback) return;
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  let address = new URL("checksums.json", url);
  // GitHub resolves latest to a tag, then redirects to the signed asset.
  // Leave other redirect chains to the SDK's URL policy.
  for (let hop = 0; hop <= 2; hop++) {
    const response = await fetch(address, { signal, redirect: "manual" });
    if (response.status === 200) return readChecksums(response);
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location || response.status < 300 || response.status >= 400) {
      throw new Error("DN42 checksums.json returned HTTP " + response.status);
    }
    if (
      url.origin !== "https://github.com" ||
      response.status !== 302 ||
      /[@#\\\s]/.test(location)
    )
      return;
    address = new URL(location, address);
    if (
      address.protocol !== "https:" ||
      ![
        "https://github.com",
        "https://release-assets.githubusercontent.com",
      ].includes(address.origin)
    )
      return;
  }
}

async function matchesFile(
  path: string,
  digest: string,
  signal: AbortSignal,
  limit: number,
) {
  const info = await stat(path);
  if (!info.isFile() || info.size > limit) return false;
  const hash = createHash("sha256");
  // The inclusive end also catches a file growing after stat.
  const stream = createReadStream(path, {
    signal,
    end: info.size,
    highWaterMark: 1024 * 1024,
  });
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex") === digest;
}

// A cache hit still verifies every file. Only the SDK installs or repairs
// a release, and only it opens new MMDB readers and parses the ASN index.
export async function canReuseRelease(
  cacheDir: string,
  baseUrl: string | undefined,
  loaded: LoadedRelease,
  signal: AbortSignal,
): Promise<boolean> {
  const root = cacheRoot(cacheDir);
  const compromised = new AbortController();
  const check = AbortSignal.any([signal, compromised.signal]);
  let release;
  try {
    release = await lock(root, {
      lockfilePath: join(root, ".update.lock"),
      onCompromised: (error) => compromised.abort(error),
    });
  } catch (error) {
    if (hasCode(error, "ELOCKED") || hasCode(error, "ENOENT")) return false;
    throw error;
  }
  try {
    check.throwIfAborted();
    if (
      "stamp" in loaded &&
      (!loaded.stamp || loaded.stamp !== (await pointerStamp(cacheDir)))
    )
      return false;
    const checksums = await publishedChecksums(
      baseUrl ?? defaultReleaseURL,
      check,
    );
    if (!checksums) return false;
    const version = createHash("sha256")
      .update(JSON.stringify(checksums))
      .digest("hex");
    if ("version" in loaded && loaded.version !== version) return false;
    const pointer = JSON.stringify({ version, checksums });
    const expected = createHash("sha256").update(pointer).digest("hex");
    if (
      !(await matchesFile(
        join(root, "current.json"),
        expected,
        check,
        MANIFEST_LIMIT,
      ))
    )
      return false;
    for (const [file, digest] of Object.entries(checksums)) {
      const limit =
        file === "metadata.json" || file === "LICENSE-Unicode.txt"
          ? NOTICE_LIMIT
          : ARTIFACT_LIMIT;
      if (!(await matchesFile(join(root, version, file), digest, check, limit)))
        return false;
    }
    check.throwIfAborted();
    return true;
  } catch (error) {
    if (hasCode(error, "ENOENT")) return false;
    throw error;
  } finally {
    if (!compromised.signal.aborted) await release();
  }
}
