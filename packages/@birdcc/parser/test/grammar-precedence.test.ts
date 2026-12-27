import { describe, expect, it } from "vitest";
import type { Node } from "web-tree-sitter";
import { getParser } from "../src/runtime.js";
import { parseBirdConfig } from "../src/index.js";

interface BinaryShape {
  operator: string;
  left: BinaryShape | string;
  right: BinaryShape | string;
}

const shapeOf = (node: Node): BinaryShape | string => {
  if (node.type === "simple_expression" && node.namedChildCount === 1) {
    const [child] = node.namedChildren;
    if (child) {
      return shapeOf(child);
    }
  }

  if (node.type !== "binary_expression") {
    return node.text;
  }

  const operator = node.childForFieldName("operator");
  const left = node.childForFieldName("left");
  const right = node.childForFieldName("right");
  if (!operator || !left || !right) {
    throw new Error(`Incomplete binary expression: ${node.text}`);
  }

  return {
    operator: operator.text,
    left: shapeOf(left),
    right: shapeOf(right),
  };
};

const parseCondition = async (
  condition: string,
): Promise<BinaryShape | string> => {
  const parser = await getParser();
  const tree = parser.parse(
    `protocol static s {\n  ipv4 {\n    export where ${condition};\n  };\n}\n`,
  );
  if (!tree) {
    throw new Error("Parser returned no tree");
  }

  try {
    expect(tree.rootNode.hasError).toBe(false);
    const [whereClause] = tree.rootNode.descendantsOfType("where_clause");
    const expression = whereClause?.childForFieldName("where_expression");
    if (!expression) throw new Error(`No where expression in: ${condition}`);
    return shapeOf(expression);
  } finally {
    tree.delete();
  }
};

describe("@birdcc/parser operator precedence", () => {
  it.each([
    [
      "filter x { if foo(a, b, ) then reject ; }",
      "parser/missing-symbol",
      24,
      24,
    ],
    ["define T = (1, 2, 3, 4);", "parser/syntax-error", 19, 21],
    [
      'filter test { if foo(1,(2,3),bar(1)) then accept "x",a,; }',
      "parser/missing-symbol",
      56,
      56,
    ],
  ] as const)(
    "preserves error ranges while editing %s",
    async (source, code, column, endColumn) => {
      const { issues } = await parseBirdConfig(source);
      expect(issues).toMatchObject([
        { code, line: 1, column, endLine: 1, endColumn },
      ]);
    },
  );

  it("distinguishes filter members and division from IPv4 and IPv6 prefixes", async () => {
    const parser = await getParser();
    const tree = parser.parse(`
      define SUBNETS = [ 10.0.0.0/8+, 2001:db8::/32{48,64}, ::/0- ];
      define INVALID = 192.0.2.0/invalid;
      filter inbound {
        if net ~ [example/24, 2001:db8::zz/64] then reject;
        if bgp_path.first != 64512 && net.len > 24 then reject;
        if net.evpn_esi = 1 then reject;
        if bgp_path.len/2 > 8 then reject;
        bgp_community.add((64512,42));
      }
    `);
    if (!tree) throw new Error("Parser returned no tree");

    try {
      const nodes = (type: string) =>
        tree.rootNode.descendantsOfType(type).map((node) => node.text);
      expect(tree.rootNode.hasError).toBe(false);
      expect(nodes("member_expression")).toEqual([
        "bgp_path.first",
        "net.len",
        "net.evpn_esi",
        "bgp_path.len",
        "bgp_community.add",
      ]);
      expect(nodes("prefix_literal")).toEqual([
        "10.0.0.0/8+",
        "2001:db8::/32{48,64}",
        "::/0-",
      ]);
      expect(nodes("prefix_candidate")).toEqual([
        "192.0.2.0/invalid",
        "example/24",
        "2001:db8::zz/64",
      ]);
      expect(nodes("phrase_operator")).toEqual([
        "~",
        "!=",
        "&&",
        ">",
        "=",
        "/",
        ">",
      ]);
    } finally {
      tree.delete();
    }
  });

  it("distinguishes a FlowSpec channel from network values in the same config", async () => {
    const parser = await getParser();
    const tree = parser.parse(`
      function traffic() -> prefix {
        return flow6 { dst 2001:db8::/32; dport 443; };
      }
      protocol static flows {
        flow4 { import all; export none; };
        route flow4 { dst 192.0.2.0/24; proto 6; };
      }
    `);
    if (!tree) throw new Error("Parser returned no tree");
    try {
      expect(tree.rootNode.hasError).toBe(false);
      const nodes = (type: string) => tree.rootNode.descendantsOfType(type);
      expect(nodes("channel_type").map((node) => node.text)).toEqual(["flow4"]);
      expect(
        nodes("flow_literal").map(
          (node) => node.childForFieldName("family")?.text,
        ),
      ).toEqual(["flow6", "flow4"]);
      expect(
        nodes("flow_component").map(
          (node) => node.childForFieldName("name")?.text,
        ),
      ).toEqual(["dst", "dport", "dst", "proto"]);
    } finally {
      tree.delete();
    }
  });

  it("groups logical operators left to right as in conf/confbase.Y", async () => {
    expect(await parseCondition("!!a || b && c")).toEqual({
      operator: "&&",
      left: { operator: "||", left: "!!a", right: "b" },
      right: "c",
    });
  });

  it("binds bitwise operations between arithmetic and comparison", async () => {
    expect(await parseCondition("a = b & c + 1")).toEqual({
      operator: "=",
      left: "a",
      right: {
        operator: "&",
        left: "b",
        right: { operator: "+", left: "c", right: "1" },
      },
    });
  });

  it.each([
    ["bgp_path", "!~", "[= * [] 1..3 [4, 6] (7 + 1) ? * =]"],
    ["bgp_path", "~", "[= 1 2+ 3 =]"],
    ["bgp_path", "!~", "[= 1 .. 3 [5, 7] * =]"],
    ["(1, 2)", "~", "-empty-.add((1, 2)).add((3, 4))"],
    ["(--empty--).add((rt, 64512, 42))", "=", "bgp_ext_community"],
    ["---empty---.add((1, 2, 3))", "=", "bgp_large_community"],
    ["+ empty +.prepend(1).len", "=", "1"],
    ["hex:01:02.append(hex:03)", "=", "hex:010203"],
    ["hex:", "++", "hex:ff"],
    ["format(0:1:2)", "=", '"1:2"'],
    ["192.0.2.42.mask(24)", "=", "192.0.2.0"],
    ["(unknown 2, 10, 1)", "=", "(rt, 10, 1)"],
    ["(64512, 1)", "~", "[(64512, 1..4), (64513, *), (*, (2 + 1))]"],
    ["5", "!~", "[1, minimum..(2 * minimum)]"],
  ])(
    "parses %s %s %s in a channel condition",
    async (left, operator, right) => {
      expect(await parseCondition([left, operator, right].join(" "))).toEqual({
        operator,
        left,
        right,
      });
    },
  );

  it("binds arithmetic tighter than comparison", async () => {
    expect(await parseCondition("a + 1 > b * 2")).toEqual({
      operator: ">",
      left: { operator: "+", left: "a", right: "1" },
      right: { operator: "*", left: "b", right: "2" },
    });
  });

  it("binds multiplication tighter than addition", async () => {
    expect(await parseCondition("a + b * c - d = 0")).toEqual({
      operator: "=",
      left: {
        operator: "-",
        left: {
          operator: "+",
          left: "a",
          right: { operator: "*", left: "b", right: "c" },
        },
        right: "d",
      },
      right: "0",
    });
  });

  it("binds comparisons tighter than logical operators", async () => {
    expect(await parseCondition("a + 1 = b && c < d")).toEqual({
      operator: "&&",
      left: {
        operator: "=",
        left: { operator: "+", left: "a", right: "1" },
        right: "b",
      },
      right: { operator: "<", left: "c", right: "d" },
    });
  });
});
