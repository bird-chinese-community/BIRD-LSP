import { describe, expect, it } from "vitest";
import type { Node } from "web-tree-sitter";
import { getParser } from "../src/runtime.js";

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

  expect(tree.rootNode.hasError).toBe(false);

  const [whereClause] = tree.rootNode.descendantsOfType("where_clause");
  const outermost = whereClause
    ?.childForFieldName("where_expression")
    ?.descendantsOfType("binary_expression")[0];
  if (!outermost) {
    throw new Error(`No binary expression in: ${condition}`);
  }

  return shapeOf(outermost);
};

describe("@birdcc/parser operator precedence", () => {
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
      expect(nodes("/")).toEqual(["/"]);
    } finally {
      tree.delete();
    }
  });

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

  it("keeps comparisons below logical operators", async () => {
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
