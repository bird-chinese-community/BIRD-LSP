import { isIP } from "node:net";
import { basename } from "node:path";
import {
  downloadRelease,
  isDn42IpdbError,
  openCachedBundle,
  type AsnInfo,
  type Bundle,
  type Dn42Metadata,
} from "@birdcc/dn42-ipdb";
import {
  canReuseRelease,
  pointerStamp,
  type LoadedRelease,
} from "./dn42-cache.js";

const CHECK_INTERVAL = 24 * 60 * 60 * 1000;
const RETRY_INTERVAL = 60 * 60 * 1000;
// Covers the writer lock and all seven artifacts.
const DOWNLOAD_TIMEOUT = 10 * 60 * 1000;
const ADDRESS_LIMIT = 128;
const METADATA_LIMIT = 64 * 1024;

export interface Dn42IpInfo {
  ip: string;
  asn?: number;
  asName?: string;
  country?: string;
  countryName?: string;
  registeredCountry?: string;
  registeredCountryName?: string;
  region?: string;
  regionName?: string;
  city?: string;
  prefix?: string;
  connectionType?: string;
  dn42?: Dn42Metadata;
}

export type Dn42AsnInfo = AsnInfo;

// Store the JSON metadata separately so callers can edit their own copy.
type CachedAddress = Omit<Dn42IpInfo, "dn42"> & { dn42?: string };

interface Reader {
  bundle: Bundle;
  release: LoadedRelease;
  addresses: Map<string, CachedAddress | null>;
}

export interface Dn42IntelOptions {
  cacheDir: string;
  onError?: (error: Error) => void;
  baseUrl?: string;
}

export interface Dn42Intel {
  setEnabled(enabled: boolean): void;
  lookup(ip: string): Dn42IpInfo | undefined;
  lookupAsn(asn: number): Dn42AsnInfo | undefined;
  /** Release tag of the loaded bundle, such as `2026-11-10.13`. */
  release(): string | undefined;
  refresh(): Promise<void>;
  dispose(): void;
}

export function createDn42Intel(options: Dn42IntelOptions): Dn42Intel {
  let enabled = false;
  let disposed = false;
  let generation = 0;
  let reader: Reader | undefined;
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight: Promise<void> | undefined;
  // Settles after the latest task releases the cache lock, even when aborted.
  let settled: Promise<void> = Promise.resolve();
  let failures = 0;

  const active = (version: number) =>
    enabled && !disposed && generation === version;
  const report = (error: Error): void => options.onError?.(error);
  const schedule = (version: number, delay: number) => {
    if (!active(version)) return;
    timer = setTimeout(() => {
      void refresh().catch(() => {});
    }, delay);
    timer.unref();
  };

  function activate(
    version: number,
    bundle: Bundle,
    release: LoadedRelease,
  ): void {
    if (!active(version)) {
      bundle.close();
      return;
    }
    reader?.bundle.close();
    reader = { bundle, release, addresses: new Map() };
  }

  function refresh(): Promise<void> {
    if (!enabled || disposed) return Promise.resolve();
    if (inFlight) return inFlight;
    if (timer) clearTimeout(timer);
    const version = generation;
    const request = new AbortController();
    controller = request;
    const previous = settled;
    let task!: Promise<void>;
    task = (async () => {
      let delay = CHECK_INTERVAL;
      try {
        await previous;
        request.signal.throwIfAborted();
        if (!reader) {
          try {
            const stamp = await pointerStamp(options.cacheDir);
            activate(version, await openCachedBundle(options.cacheDir), {
              stamp,
            });
          } catch (error) {
            if (
              active(version) &&
              !isDn42IpdbError(error, "DN42_CACHE_MISSING")
            )
              report(
                new Error(
                  `Opening DN42 cache failed: ${error instanceof Error ? error.message : String(error)}`,
                  {
                    cause: error,
                  },
                ),
              );
          }
        }
        request.signal.throwIfAborted();
        const signal = AbortSignal.any([
          request.signal,
          AbortSignal.timeout(DOWNLOAD_TIMEOUT),
        ]);
        if (
          !reader ||
          !(await canReuseRelease(
            options.cacheDir,
            options.baseUrl,
            reader.release,
            signal,
          ))
        ) {
          const { bundle, directory } = await downloadRelease({
            cacheDir: options.cacheDir,
            baseURL: options.baseUrl,
            signal,
            timeoutMs: DOWNLOAD_TIMEOUT,
          });
          // A different writer can replace the pointer before we resume here.
          activate(version, bundle, { version: basename(directory) });
        }
        if (active(version)) failures = 0;
      } catch (error) {
        request.abort();
        if (active(version)) {
          failures++;
          delay = Math.min(
            RETRY_INTERVAL * 2 ** (failures - 1),
            CHECK_INTERVAL,
          );
          const failure = new Error(
            `Updating DN42 IPDB failed: ${error instanceof Error ? error.message : String(error)}`,
            { cause: error },
          );
          report(failure);
          throw failure;
        }
      } finally {
        if (controller === request) controller = undefined;
        if (inFlight === task) inFlight = undefined;
        schedule(version, delay);
      }
    })();
    inFlight = task;
    settled = task.catch(() => {});
    return task;
  }

  function setEnabled(value: boolean): void {
    if (disposed || value === enabled) return;
    enabled = value;
    generation++;
    if (!value) {
      controller?.abort();
      if (timer) clearTimeout(timer);
      inFlight = undefined;
      reader?.bundle.close();
      reader = undefined;
      return;
    }
    failures = 0;
    void refresh().catch(() => {});
  }

  return {
    setEnabled,
    lookup(ip) {
      if (!reader) return undefined;
      const { bundle, addresses } = reader;
      const cached = addresses.get(ip);
      if (cached !== undefined) {
        addresses.delete(ip);
        addresses.set(ip, cached);
        if (cached === null) return undefined;
        return {
          ...cached,
          dn42: cached.dn42
            ? (JSON.parse(cached.dn42) as Dn42Metadata)
            : undefined,
        };
      }
      if (!isIP(ip) || ip.includes("%")) return undefined;
      const { records } = bundle.lookup(ip);
      if (!Object.keys(records).length) {
        remember(addresses, ip, null);
        return undefined;
      }
      const city = records.city?.data;
      const country = city?.country ?? records.country?.data.country;
      const registeredCountry =
        city?.registered_country ?? records.country?.data.registered_country;
      const asn = records.asn?.data;
      const dn42 =
        city?.dn42 ??
        asn?.dn42 ??
        records.country?.data.dn42 ??
        records.connection_type?.data.dn42;
      const result = {
        ip,
        asn: asn?.autonomous_system_number ?? dn42?.asn,
        asName: asn?.autonomous_system_organization ?? dn42?.as_name,
        country: country?.iso_code,
        countryName: country?.names?.en,
        registeredCountry: registeredCountry?.iso_code,
        registeredCountryName: registeredCountry?.names?.en,
        region: city?.subdivisions?.[0]?.iso_code,
        regionName: city?.subdivisions?.[0]?.names?.en,
        city: city?.city?.names?.en,
        prefix: dn42?.prefix,
        connectionType: records.connection_type?.data.connection_type,
        dn42,
      };
      const metadata = JSON.stringify(dn42);
      if (!metadata || metadata.length <= METADATA_LIMIT) {
        remember(addresses, ip, { ...result, dn42: metadata });
      }
      return result;
    },
    lookupAsn(asn) {
      if (
        !reader ||
        !Number.isSafeInteger(asn) ||
        asn <= 0 ||
        asn > 4_294_967_295
      )
        return undefined;
      return reader.bundle.lookupAsn(asn);
    },
    release() {
      return reader?.bundle.releaseMetadata().release_tag;
    },
    refresh,
    dispose() {
      setEnabled(false);
      disposed = true;
    },
  };
}

function remember(
  addresses: Reader["addresses"],
  ip: string,
  result: CachedAddress | null,
): void {
  if (addresses.size >= ADDRESS_LIMIT) {
    const oldest = addresses.keys().next().value;
    if (oldest !== undefined) addresses.delete(oldest);
  }
  addresses.set(ip, result);
}
