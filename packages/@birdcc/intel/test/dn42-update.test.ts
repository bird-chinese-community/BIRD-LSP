import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createDn42Intel } from "../src/dn42.js";

type Release = Record<string, Buffer>;

const fixture = async (file: string): Promise<Buffer> =>
  readFile(new URL(`./fixtures/${file}`, import.meta.url));
const metadata = JSON.parse((await fixture("metadata.json")).toString()) as {
  built_at: string;
  database_types: Record<string, string>;
};
const asnIndex = JSON.parse((await fixture("asn-index.json")).toString()) as {
  asns: Record<string, { as_name: string }>;
};
const files = [
  ...Object.keys(metadata.database_types),
  "asn-index.json",
  "metadata.json",
  "LICENSE-Unicode.txt",
];
const base: Release = Object.fromEntries(
  await Promise.all(files.map(async (file) => [file, await fixture(file)])),
);
const json = (value: unknown): Buffer => Buffer.from(JSON.stringify(value));
const release = (name: string, builtAt: string): Release => ({
  ...base,
  "asn-index.json": json({
    ...asnIndex,
    asns: {
      ...asnIndex.asns,
      "4242420001": { ...asnIndex.asns["4242420001"], as_name: name },
    },
  }),
  "metadata.json": json({ ...metadata, built_at: builtAt }),
});

const temporary: string[] = [];
const servers: Server[] = [];

const cacheDir = async (): Promise<string> => {
  const root = join(process.cwd(), "node_modules", ".cache", "dn42-tests");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "update-"));
  temporary.push(dir);
  return dir;
};

const serve = async (current: () => Release, delayMs = 0): Promise<string> => {
  const server = createServer(async (request, response) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    const artifacts = current();
    const name = request.url?.slice(1) ?? "";
    const body =
      name === "checksums.json"
        ? json(
            Object.fromEntries(
              Object.entries(artifacts).map(([file, data]) => [
                file,
                createHash("sha256").update(data).digest("hex"),
              ]),
            ),
          )
        : artifacts[name];
    if (body) response.end(body);
    else {
      response.statusCode = 404;
      response.end();
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("HTTP fixture did not start");
  return `http://127.0.0.1:${address.port}/`;
};

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    }),
  );
  await Promise.all(
    temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

it("loads a release that another provider activated in the shared cache", async () => {
  let current = release("Version-1", "2026-11-10T00:00:00Z");
  const baseUrl = await serve(() => current);
  const dir = await cacheDir();
  const errors: Error[] = [];
  const first = createDn42Intel({
    cacheDir: dir,
    baseUrl,
    onError: (error) => errors.push(error),
  });
  const second = createDn42Intel({
    cacheDir: dir,
    baseUrl,
    onError: (error) => errors.push(error),
  });
  const name = (intel: typeof first) => intel.lookupAsn(4242420001)?.as_name;
  try {
    first.setEnabled(true);
    await first.refresh();
    second.setEnabled(true);
    await second.refresh();
    expect([name(first), name(second)]).toEqual(["Version-1", "Version-1"]);

    // The index can change independently of the release metadata.
    current = release("Version-2", "2026-11-10T00:00:00Z");
    await first.refresh();
    await second.refresh();
    expect([name(first), name(second)]).toEqual(["Version-2", "Version-2"]);
    expect(errors).toEqual([]);
  } finally {
    first.dispose();
    second.dispose();
  }
});

it("keeps readers on unchanged data and invalidates both address families on a new MMDB", async () => {
  const cityFile = "DN42-IPDB-City.mmdb";
  const updated = Buffer.from(base[cityFile]);
  // Change one fixed-width fixture string without moving MMDB pointers.
  const cityOffset = updated.indexOf("Test City");
  expect(cityOffset).toBeGreaterThan(0);
  updated.write("Next City", cityOffset, "ascii");
  let current = base;
  const baseUrl = await serve(() => current);
  const dir = await cacheDir();
  const intel = createDn42Intel({ cacheDir: dir, baseUrl });
  const cities = () =>
    ["172.20.0.1", "fd42:1234::1"].map((ip) => intel.lookup(ip)?.city);
  try {
    intel.setEnabled(true);
    await intel.refresh();
    const first = intel.lookupAsn(4242420001);
    expect(first).toBeDefined();
    expect(cities()).toEqual(["Test City", "Test City"]);
    await intel.refresh();
    expect(intel.lookupAsn(4242420001)).toBe(first);
    expect(cities()).toEqual(["Test City", "Test City"]);

    current = { ...base, [cityFile]: updated };
    await intel.refresh();
    expect(cities()).toEqual(["Next City", "Next City"]);
    expect(intel.lookupAsn(4242420001)).not.toBe(first);
    intel.setEnabled(false);
    expect(cities()).toEqual([undefined, undefined]);

    current = base;
    intel.setEnabled(true);
    await intel.refresh();
    expect(cities()).toEqual(["Test City", "Test City"]);
  } finally {
    intel.dispose();
  }
});

it.each(["truncated", "same length"])(
  "repairs a damaged cache (%s) even when the published checksums are unchanged",
  async (damage) => {
    const current = release("Version-1", "2026-11-10T00:00:00Z");
    const baseUrl = await serve(() => current);
    const dir = await cacheDir();
    const intel = createDn42Intel({ cacheDir: dir, baseUrl });
    try {
      intel.setEnabled(true);
      await intel.refresh();
      const cache = join(dir, "typescript", "v2");
      const { version } = JSON.parse(
        await readFile(join(cache, "current.json"), "utf8"),
      ) as { version: string };
      const index = join(cache, version, "asn-index.json");
      const bytes = current["asn-index.json"];
      const replacement =
        damage === "truncated"
          ? "truncated"
          : bytes.toString().replace("Version-1", "Version-X");
      await writeFile(index, replacement);
      expect(await readFile(index)).not.toEqual(bytes);
      await intel.refresh();
      expect(await readFile(index)).toEqual(current["asn-index.json"]);
      expect(intel.lookupAsn(4242420001)?.as_name).toBe("Version-1");
    } finally {
      intel.dispose();
    }
  },
);

it("repairs an unreadable pointer while the loaded release still matches the manifest", async () => {
  const dir = await cacheDir();
  const intel = createDn42Intel({
    cacheDir: dir,
    baseUrl: await serve(() => base),
  });
  try {
    intel.setEnabled(true);
    await intel.refresh();
    const pointer = join(dir, "typescript", "v2", "current.json");
    const original = await readFile(pointer);
    await writeFile(pointer, "{}");
    await intel.refresh();
    expect(await readFile(pointer)).toEqual(original);
    expect(intel.lookup("172.20.0.1")?.asn).toBe(4242420001);
  } finally {
    intel.dispose();
  }
});

it("waits for its aborted task to release the cache lock after re-enabling", async () => {
  const current = release("Version-1", "2026-11-10T00:00:00Z");
  let requests = 0;
  const baseUrl = await serve(() => {
    requests++;
    return current;
  }, 20);
  const errors: Error[] = [];
  const intel = createDn42Intel({
    cacheDir: await cacheDir(),
    baseUrl,
    onError: (error) => errors.push(error),
  });
  try {
    intel.setEnabled(true);
    const pending = intel.refresh();
    await vi.waitFor(() => expect(requests).toBeGreaterThan(0));
    intel.setEnabled(false);
    expect(intel.lookupAsn(4242420001)).toBeUndefined();
    intel.setEnabled(true);
    await Promise.all([pending, intel.refresh()]);
    expect(errors).toEqual([]);
    expect(intel.lookupAsn(4242420001)?.as_name).toBe("Version-1");
  } finally {
    intel.dispose();
  }
});

it("waits quietly while another provider holds the cache lock", async () => {
  const current = release("Version-1", "2026-11-10T00:00:00Z");
  const baseUrl = await serve(() => current, 200);
  const dir = await cacheDir();
  const errors: Error[] = [];
  const first = createDn42Intel({
    cacheDir: dir,
    baseUrl,
    onError: (error) => errors.push(error),
  });
  const second = createDn42Intel({
    cacheDir: dir,
    baseUrl,
    onError: (error) => errors.push(error),
  });
  try {
    first.setEnabled(true);
    const download = first.refresh();
    await new Promise((resolve) => setTimeout(resolve, 100));
    second.setEnabled(true);
    await Promise.all([download, second.refresh()]);
    expect(second.lookupAsn(4242420001)?.as_name).toBe("Version-1");
    expect(errors).toEqual([]);
  } finally {
    first.dispose();
    second.dispose();
  }
}, 15000);

it("doubles the retry interval after consecutive failures up to one day", async () => {
  const spy = vi.spyOn(globalThis, "setTimeout");
  const intel = createDn42Intel({
    cacheDir: await cacheDir(),
    baseUrl: "http://127.0.0.1:1/",
    onError: () => {},
  });
  try {
    intel.setEnabled(true);
    for (let attempt = 0; attempt < 7; attempt++)
      await intel.refresh().catch(() => {});
    const hour = 60 * 60 * 1000;
    expect(
      spy.mock.calls
        .map(([, delay]) => delay)
        .filter((delay) => typeof delay === "number" && delay >= hour),
    ).toEqual([1, 2, 4, 8, 16, 24, 24].map((hours) => hours * hour));
  } finally {
    spy.mockRestore();
    intel.dispose();
  }
});
