import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseBirdConfig } from "../src/index.js";

const channelsIn = async (source: string) => {
  const { issues, program } = await parseBirdConfig(source);
  expect(issues).toEqual([]);
  return program.declarations
    .filter((declaration) => declaration.kind === "protocol")
    .flatMap((protocol) =>
      protocol.statements.filter((item) => item.kind === "channel"),
    );
};

describe("channel declarations", () => {
  it("retains policies for every BGP address family and the related protocol channels", async () => {
    const source = readFileSync(
      new URL("./highlight/channels.bird", import.meta.url),
      "utf8",
    );
    const channels = await channelsIn(source);
    const bgpFamilies = [
      "ipv4",
      "ipv6",
      "ipv4-multicast",
      "ipv6-multicast",
      "ipv4-mpls",
      "ipv6-mpls",
      "vpn4-mpls",
      "vpn6-mpls",
      "vpn4-multicast",
      "vpn6-multicast",
      "flow4",
      "flow6",
      "evpn",
    ];
    expect(channels.map((item) => item.channelType)).toEqual([
      ...bgpFamilies,
      "eth",
      "aspa",
      "neighbors",
    ]);
    for (const { entries } of channels.slice(0, bgpFamilies.length)) {
      expect(entries.slice(-2)).toMatchObject([
        { kind: "import", mode: "all" },
        { kind: "export", mode: "none" },
      ]);
    }
    const multicast = channels.find(
      (channel) => channel.channelType === "vpn4-multicast",
    );
    expect(multicast?.entries[0]).toMatchObject({
      kind: "table",
      tableName: "vpn_multicast4",
    });
  });

  it("does not turn commented or quoted examples into channels", async () => {
    const channels = await channelsIn(`
      protocol bgp customer {
        # ipv4 mpls { table hidden; };
        description "vpn6 mpls { table ignored; }";
        ipv6 /* topology */ multicast { import filter inbound; export none; };
      }
    `);
    expect(channels).toMatchObject([
      {
        channelType: "ipv6-multicast",
        entries: [
          { kind: "import", mode: "filter", filterName: "inbound" },
          { kind: "export", mode: "none" },
        ],
      },
    ]);
  });
});
