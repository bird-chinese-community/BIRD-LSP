import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { Query } from "web-tree-sitter";
import manifest from "../tree-sitter.json" with { type: "json" };
import { getParser } from "../src/runtime.js";

const require = createRequire(import.meta.url);
const fixture = (name: string) =>
  readFileSync(new URL(`./highlight/${name}.bird`, import.meta.url), "utf8");

const matches = async (name: string, source: string) => {
  const path = require.resolve(`@birdcc/parser/queries/${name}.scm`);
  const parser = await getParser();
  if (!parser.language) throw new Error("BIRD grammar is not loaded");
  const query = new Query(parser.language, readFileSync(path, "utf8"));
  const tree = parser.parse(source);
  try {
    if (!tree) throw new Error("Parser returned no tree");
    expect(tree.rootNode.hasError).toBe(false);
    return query
      .matches(tree.rootNode)
      .map(({ captures }) =>
        captures.map(({ name, node }) => ({ name, text: node.text })),
      );
  } finally {
    tree?.delete();
    query.delete();
  }
};

describe("BIRD editor queries", () => {
  it("associates specific BIRD files and keeps general .conf files available to other languages", () => {
    const [bird] = manifest.grammars;
    expect(bird.highlights).toBe("queries/highlights.scm");
    expect(bird["file-types"]).toEqual([
      "bird",
      "bird2",
      "bird3",
      "bird6",
      "bird.conf",
      "bird2.conf",
      "bird3.conf",
      "bird6.conf",
    ]);
  });

  it.each([
    [
      "bird2",
      [
        "function:permitted",
        "variable.parameter:candidate",
        "property:len",
        "type:v2",
        "number:198.51.100.0/24{24,28}",
        "module:common",
        "operator:&&",
      ],
    ],
    [
      "bird3",
      [
        "module:routers",
        "module:upstream",
        "attribute:source",
        "number:2001:db8::2",
        "constant:RTS_STATIC",
        "boolean:yes",
      ],
    ],
    [
      "filters",
      [
        "number:192.0.2.1:42",
        "number:02:00:00:00:00:01",
        "string:00:11:22:33:44:55:66:77:88:99",
        "string:hex:01:02",
        "constant.builtin:--empty--",
        "property:add",
        "operator:++",
        "operator:!~",
        "operator:?",
        "number:64515..64520",
        "function:'edge-pair'",
        "property:mask",
        "number:192.0.2.42",
        "type:flow6",
        "type:pair",
        "type:rd",
        "type:mac",
        "type:bytestring",
      ],
    ],
    [
      "direct",
      [
        "keyword:host",
        "keyword:prefix",
        "keyword:ignore",
        "keyword:otc",
        "boolean:off",
        "boolean:no",
      ],
    ],
  ] as const)(
    "highlights %s with the packaged WASM",
    async (file, expected) => {
      const result = await matches("highlights", fixture(file));
      const tokens = result.flat().map(({ name, text }) => `${name}:${text}`);
      expect(tokens).toEqual(expect.arrayContaining([...expected]));
    },
  );

  it("keeps FlowSpec components separate from members, route attributes and Direct switches", async () => {
    const captures = (await matches("highlights", fixture("flowspec"))).flat();
    const texts = (name: string) =>
      captures
        .filter((capture) => capture.name === name)
        .map(({ text }) => text);
    const keywords = texts("keyword");
    expect(keywords.filter((word) => word === "dst")).toHaveLength(4);
    expect(keywords.filter((word) => word === "dport")).toHaveLength(4);
    expect(keywords).toEqual(
      expect.arrayContaining([
        "else",
        "offset",
        "next",
        "header",
        "tcp",
        "flags",
        "route",
        "proto",
      ]),
    );
    expect(texts("constant.builtin")).toEqual(
      expect.arrayContaining(["is_fragment", "first_fragment"]),
    );
    expect(texts("type")).toEqual(
      expect.arrayContaining(["prefix", "set", "flow4", "flow6"]),
    );
    expect(texts("property")).toContain("dst");
    expect(keywords).not.toContain("prefix");
    expect(texts("attribute")).not.toContain("proto");
  });

  it("distinguishes the EVPN route attribute from its net property", async () => {
    const captures = (
      await matches(
        "highlights",
        "filter has_esi { if defined(evpn_esi) then print net.evpn_esi; reject; }",
      )
    ).flat();
    const names = captures
      .filter(({ text }) => text === "evpn_esi")
      .map(({ name }) => name);
    expect(names.filter((name) => name === "attribute")).toHaveLength(1);
    expect(names.filter((name) => name === "property")).toHaveLength(1);
  });

  it("matches braces and indents for a FlowSpec value inside a function", async () => {
    const input =
      "function f() -> prefix { return flow4 { dst 192.0.2.0/24; }; }";
    const pairs = await matches("brackets", input);
    expect(pairs.filter(([open]) => open?.text === "{")).toHaveLength(2);
    const indents = await matches("indents", input);
    expect(indents.flat()).toContainEqual({
      name: "indent",
      text: "{ dst 192.0.2.0/24; }",
    });
  });

  it("pairs a path mask with its nested ASN set", async () => {
    const input = "filter f { if bgp_path !~ [= * [1, 2] ? * =] then reject; }";
    const brackets = await matches("brackets", input);
    expect(
      brackets.map((pair) => pair.map(({ text }) => text).join("")).sort(),
    ).toEqual(["[]", "[]", "{}"]);
  });

  it("keeps adjacent filter operators and operands separate", async () => {
    const tokens = (
      await matches(
        "highlights",
        "filter f { if bgp_path.len/2>8&&source!=RTS_STATIC then reject; }",
      )
    ).flat();
    expect(
      tokens.filter(({ name }) => name === "operator").map(({ text }) => text),
    ).toEqual([".", "/", ">", "&&", "!="]);
    expect(tokens).toContainEqual({ name: "constant", text: "RTS_STATIC" });
  });

  it("captures enum attribute types and their names", async () => {
    const tokens = (
      await matches("highlights", "attribute enum net_type set families;")
    ).flat();
    for (const text of ["enum", "net_type", "set"]) {
      expect(tokens).toContainEqual({ name: "type", text });
    }
    expect(tokens).toContainEqual({ name: "property", text: "families" });
  });

  it("distinguishes user names from protocol directives and members", async () => {
    const result = await matches(
      "highlights",
      `
      protocol bgp host {
        ipv4 { import where net.len <= 24; export none; };
      }
      filter prefix { if defined(bgp_otc) then reject; accept; }
      filter from_edge { if proto = "edge" then accept; reject; }
    `,
    );
    const tokens = result.flat().map(({ name, text }) => `${name}:${text}`);
    expect(tokens).toContain("module:host");
    expect(tokens).toContain("function:prefix");
    expect(tokens).toContain("property:len");
    expect(tokens).toContain("attribute:bgp_otc");
    expect(tokens).toContain("attribute:proto");
    expect(tokens).not.toContain("keyword:host");
    expect(tokens).not.toContain("keyword:prefix");
  });

  it("captures complete channel names without styling table references as types", async () => {
    const captures = (await matches("highlights", fixture("channels"))).flat();
    const types = captures.filter(({ name }) => name === "type");
    for (const text of [
      "ipv4 multicast",
      "ipv6 multicast",
      "vpn4 multicast",
      "vpn6 multicast",
      "neighbors",
    ]) {
      expect(types).toContainEqual({ name: "type", text });
    }
    expect(captures).toContainEqual({ name: "module", text: "vpn_multicast4" });
    expect(types).not.toContainEqual({ name: "type", text: "vpn_multicast4" });
  });

  it.each([
    "bgp",
    "ospf",
    "rip",
    "bfd",
    "babel",
    "rpki",
    "radv",
    "bmp",
    "evpn",
    "bridge",
    "static",
    "l3vpn",
  ])("captures the %s protocol by position", async (type) => {
    const result = await matches("highlights", `protocol ${type} example {}`);
    expect(result.flat()).toContainEqual({ name: "type", text: type });
  });

  it("includes named definitions and anonymous protocols in the outline", async () => {
    const result = await matches(
      "outline",
      fixture("bird2") + fixture("bird3"),
    );
    const names = result.flat().filter(({ name }) => name === "name");
    expect(names.map(({ text }) => text)).toEqual([
      "LOCAL_AS",
      "PREFIXES",
      "permitted",
      "inbound",
      "common",
      "edge",
      "backbone",
      "routers",
      "upstream",
      "device",
      "uplink",
    ]);
  });

  it("pairs nested delimiters and ends indents before their closers", async () => {
    const input =
      "protocol static s { flow4 { import where check([ 10.0.0.0/8 ]); }; }";
    const brackets = await matches("brackets", input);
    expect(
      brackets.map((pair) => pair.map(({ text }) => text).join("")).sort(),
    ).toEqual(["()", "[]", "{}", "{}"]);
    const indents = await matches("indents", input);
    expect(indents).toHaveLength(4);
    for (const group of indents) {
      const range = group.find(({ name }) => name === "indent")?.text;
      expect(range).toBeDefined();
      expect(group.find(({ name }) => name === "end")?.text).toBe(
        range?.at(-1),
      );
    }
    expect(indents.flat()).toContainEqual({ name: "start", text: "(" });
    const highlights = await matches("highlights", input);
    expect(highlights.flat()).toContainEqual({ name: "type", text: "flow4" });
  });

  it("selects function bodies and protocol blocks as text objects", async () => {
    const result = await matches(
      "textobjects",
      "filter admit { accept; } protocol device { scan time 10; }",
    );
    expect(result).toEqual([
      [
        { name: "function.around", text: "filter admit { accept; }" },
        { name: "function.inside", text: "accept;" },
      ],
      [
        { name: "class.around", text: "protocol device { scan time 10; }" },
        { name: "class.inside", text: "scan time 10;" },
      ],
    ]);
  });
});
