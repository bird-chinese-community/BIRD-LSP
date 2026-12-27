import { createHash } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDn42Intel } from "../src/dn42.js";

const files = [
  "DN42-IPDB-Country.mmdb",
  "DN42-IPDB-City.mmdb",
  "DN42-IPDB-ASN.mmdb",
  "DN42-IPDB-Connection-Type.mmdb",
  "asn-index.json",
  "metadata.json",
  "LICENSE-Unicode.txt",
];
const artifacts = Object.fromEntries(
  await Promise.all(
    files.map(async (file) => [
      `/${file}`,
      await readFile(new URL(`./fixtures/${file}`, import.meta.url)),
    ]),
  ),
);
const checksums = Object.fromEntries(
  files.map((file) => [
    file,
    createHash("sha256").update(artifacts[`/${file}`]).digest("hex"),
  ]),
);
const temporary: string[] = [];
const servers: Server[] = [];

async function cacheDir(): Promise<string> {
  const root = join(process.cwd(), "node_modules", ".cache", "dn42-tests");
  await mkdir(root, { recursive: true });
  const dir = await mkdtemp(join(root, "cache-"));
  temporary.push(dir);
  return dir;
}

async function serve(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("HTTP fixture did not start");
  return `http://127.0.0.1:${address.port}/`;
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();
      return new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }),
  );
  await Promise.all(
    temporary.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("DN42 SDK provider", () => {
  it("loads seven verified artifacts and provides IP and ASN evidence", async () => {
    let requests = 0;
    let corrupt = false;
    const baseUrl = await serve((request, response) => {
      requests++;
      if (request.url === "/checksums.json")
        response.end(
          JSON.stringify(
            corrupt
              ? { ...checksums, "DN42-IPDB-City.mmdb": "0".repeat(64) }
              : checksums,
          ),
        );
      else response.end(artifacts[request.url ?? ""]);
    });
    const errors: Error[] = [];
    const dir = await cacheDir();
    const intel = createDn42Intel({
      cacheDir: dir,
      baseUrl,
      onError: (error) => errors.push(error),
    });
    try {
      await intel.refresh();
      expect(requests).toBe(0);
      expect(intel.lookupAsn(4242420001)).toBeUndefined();
      intel.setEnabled(true);
      await intel.refresh();
      expect(requests).toBe(8);
      expect(intel.lookup("172.20.0.1")).toMatchObject({
        ip: "172.20.0.1",
        asn: 4242420001,
        asName: "TestNetwork",
        country: "US",
        countryName: "United States",
        region: "CA",
        regionName: "California",
        city: "Test City",
        prefix: "172.20.0.1/32",
        dn42: {
          anycast: "published",
          network_types: ["anycast", "public-resolver"],
          ptr: ["resolver.test.dn42"],
          roa_status: "valid",
          irr_status: "exact",
        },
      });
      expect(intel.lookup("fd42:1234::1")?.asn).toBe(4242420001);
      expect(intel.lookup("203.0.113.1")).toBeUndefined();
      expect(intel.lookup("not-an-ip")).toBeUndefined();
      expect(intel.lookupAsn(4242420001)).toMatchObject({
        as_name: "TestNetwork",
        registered_countries: [{ names: { en: "Germany" } }],
        observed_network_types: ["anycast", "public-resolver"],
      });
      expect(intel.lookupAsn(4242420002)).toBeUndefined();
      for (const invalid of [
        -1,
        0,
        4_294_967_296,
        Number.MAX_SAFE_INTEGER,
        NaN,
      ])
        expect(intel.lookupAsn(invalid)).toBeUndefined();
      await intel.refresh();
      expect(requests).toBe(9);
      const cached = createDn42Intel({ cacheDir: dir, baseUrl });
      try {
        cached.setEnabled(true);
        await cached.refresh();
        expect(requests).toBe(10);
        expect(cached.lookup("172.20.0.1")?.asn).toBe(4242420001);
      } finally {
        cached.dispose();
      }
      corrupt = true;
      await expect(intel.refresh()).rejects.toThrow(/Checksum mismatch/);
      expect(errors).toHaveLength(1);
      expect(intel.lookup("172.20.0.1")?.asn).toBe(4242420001);
      const pointer = JSON.parse(
        await readFile(join(dir, "typescript", "v2", "current.json"), "utf8"),
      ) as { version: string };
      expect(
        await readFile(
          join(dir, "typescript", "v2", pointer.version, "LICENSE-Unicode.txt"),
          "utf8",
        ),
      ).toContain("UNICODE");
      intel.setEnabled(false);
      expect(intel.lookup("172.20.0.1")).toBeUndefined();
      expect(intel.lookupAsn(4242420001)).toBeUndefined();
    } finally {
      intel.dispose();
    }
  });

  it("isolates mutable hover data and keeps adjacent host records distinct", async () => {
    const baseUrl = await serve((request, response) =>
      response.end(
        request.url === "/checksums.json"
          ? JSON.stringify(checksums)
          : artifacts[request.url ?? ""],
      ),
    );
    const intel = createDn42Intel({ cacheDir: await cacheDir(), baseUrl });
    try {
      intel.setEnabled(true);
      await intel.refresh();
      for (const [host, adjacent] of [
        ["172.20.0.1", "172.20.0.2"],
        ["fd42:1234::1", "fd42:1234::2"],
      ]) {
        const first = intel.lookup(host);
        if (!first?.dn42) throw new Error("Missing host record");
        const expected = structuredClone(first);
        first.country = "DE";
        first.dn42.ptr.push("modified");
        expect(intel.lookup(adjacent)?.dn42?.ptr).toEqual([]);
        const second = intel.lookup(host);
        expect(second).toEqual(expected);
        second?.dn42?.network_types.push("modified");
        expect(intel.lookup(host)).toEqual(expected);
      }
      expect(intel.lookup("fd42:1234::1%eth0")).toBeUndefined();
      expect(intel.lookup("::ffff:172.20.0.1")?.ip).toBe("::ffff:172.20.0.1");
      expect(intel.lookup("FD42:1234::1")?.ip).toBe("FD42:1234::1");
    } finally {
      intel.dispose();
    }
  });

  it("checks the seven bundle digests independently of manifest order and other downloads", async () => {
    let manifest = JSON.stringify(checksums);
    let requests = 0;
    const baseUrl = await serve((request, response) => {
      requests++;
      response.end(
        request.url === "/checksums.json"
          ? manifest
          : artifacts[request.url ?? ""],
      );
    });
    const intel = createDn42Intel({ cacheDir: await cacheDir(), baseUrl });
    try {
      intel.setEnabled(true);
      await intel.refresh();
      const loaded = intel.lookupAsn(4242420001);
      expect(loaded).toBeDefined();
      manifest = JSON.stringify({
        "extra.xdb": "a".repeat(64),
        ...Object.fromEntries(Object.entries(checksums).reverse()),
      });
      await intel.refresh();
      expect(requests).toBe(9);
      expect(intel.lookupAsn(4242420001)).toBe(loaded);
      manifest = JSON.stringify({ ...checksums, "asn-index.json": undefined });
      await expect(intel.refresh()).rejects.toThrow(/asn-index\.json/);
      expect(requests).toBe(10);
      expect(intel.lookupAsn(4242420001)).toBe(loaded);
    } finally {
      intel.dispose();
    }
  });

  it("applies the SDK redirect policy to a refresh with a loaded reader", async () => {
    let redirect = "";
    let mirrorRequests = 0;
    const baseUrl = await serve((request, response) => {
      if (request.url === "/checksums.json" && redirect) {
        response.writeHead(302, { location: redirect }).end();
      } else if (request.url === "/mirror/checksums.json") {
        mirrorRequests++;
        response.end(JSON.stringify(checksums));
      } else if (request.url === "/checksums.json") {
        response.end(JSON.stringify(checksums));
      } else {
        response.end(artifacts[request.url ?? ""]);
      }
    });
    const intel = createDn42Intel({ cacheDir: await cacheDir(), baseUrl });
    try {
      intel.setEnabled(true);
      await intel.refresh();
      redirect = "/mirror/checksums.json";
      await intel.refresh();
      expect(mirrorRequests).toBe(1);
      const existing = intel.lookup("fd42:1234::1");
      expect(existing?.asn).toBe(4242420001);
      redirect = "/mirror/checksums.json#invalid";
      await expect(intel.refresh()).rejects.toThrow(/fragment/);
      expect(mirrorRequests).toBe(1);
      expect(intel.lookup("fd42:1234::1")).toEqual(existing);
    } finally {
      intel.dispose();
    }
  });

  it.each(["streamed", "declared"])(
    "retains loaded results after an oversized %s manifest",
    async (size) => {
      let oversized = false;
      const baseUrl = await serve((request, response) => {
        if (request.url !== "/checksums.json") {
          response.end(artifacts[request.url ?? ""]);
          return;
        }
        if (oversized) {
          const body = " ".repeat(64 * 1024);
          if (size === "streamed") response.write(body);
          else {
            response.end(body + JSON.stringify(checksums));
            return;
          }
        }
        response.end(JSON.stringify(checksums));
      });
      const intel = createDn42Intel({ cacheDir: await cacheDir(), baseUrl });
      try {
        intel.setEnabled(true);
        await intel.refresh();
        const first = intel.lookup("172.20.0.1");
        oversized = true;
        await expect(intel.refresh()).rejects.toThrow(
          /checksums\.json exceeds/,
        );
        expect(intel.lookup("172.20.0.1")).toEqual(first);
        oversized = false;
        await intel.refresh();
        expect(intel.lookup("172.20.0.1")).toEqual(first);
      } finally {
        intel.dispose();
      }
    },
  );

  it("cancels a download and leaves no stale generation data", async () => {
    let received: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      received = resolve;
    });
    const baseUrl = await serve((request, response) => {
      if (request.url === "/checksums.json")
        response.end(JSON.stringify(checksums));
      else {
        received();
        request.on("close", () => response.destroy());
      }
    });
    const dir = await cacheDir();
    const errors: Error[] = [];
    const intel = createDn42Intel({
      cacheDir: dir,
      baseUrl,
      onError: (error) => errors.push(error),
    });
    intel.setEnabled(true);
    const pending = intel.refresh();
    await started;
    intel.setEnabled(false);
    await pending;
    expect(errors).toHaveLength(0);
    expect(intel.lookup("172.20.0.1")).toBeUndefined();
    await expect(
      readFile(join(dir, "typescript", "v2", "current.json")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      (await readdir(join(dir, "typescript", "v2"))).filter((name) =>
        name.startsWith(".stage-"),
      ),
    ).toEqual([]);
    intel.dispose();
  });

  it("opens cached readers while another provider holds the update lock", async () => {
    let received: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      received = resolve;
    });
    let stall = false;
    let requests = 0;
    const baseUrl = await serve((request, response) => {
      requests++;
      if (stall) {
        received();
        request.on("close", () => response.destroy());
      } else if (request.url === "/checksums.json")
        response.end(JSON.stringify(checksums));
      else response.end(artifacts[request.url ?? ""]);
    });
    const dir = await cacheDir();
    const first = createDn42Intel({ cacheDir: dir, baseUrl });
    const second = createDn42Intel({ cacheDir: dir, baseUrl });
    try {
      first.setEnabled(true);
      await first.refresh();
      stall = true;
      const pending = first.refresh();
      await started;
      const before = requests;
      second.setEnabled(true);
      const updating = second.refresh();
      await vi.waitFor(() => {
        expect(second.lookup("172.20.0.1")?.asn).toBe(4242420001);
      });
      expect(requests).toBe(before);
      stall = false;
      first.setEnabled(false);
      await Promise.all([pending, updating]);
      expect(requests).toBe(before + 1);
    } finally {
      first.dispose();
      second.dispose();
    }
  });

  it.runIf(process.env.DN42_LIVE === "1")(
    "queries the published GeoIP2 bundle",
    async () => {
      const intel = createDn42Intel({ cacheDir: await cacheDir() });
      try {
        intel.setEnabled(true);
        await intel.refresh();
        expect(intel.lookup("172.23.33.0")).toMatchObject({
          asn: 4242420803,
          country: "CN",
          region: "HB",
          city: "Wuhan",
        });
        expect(intel.lookup("172.20.0.53")?.dn42).toMatchObject({
          anycast: "published",
          network_types: expect.arrayContaining(["anycast", "public-resolver"]),
        });
        expect(intel.lookupAsn(4242420803)?.prefixes.length).toBeGreaterThan(0);
      } finally {
        intel.dispose();
      }
    },
    60_000,
  );
});
