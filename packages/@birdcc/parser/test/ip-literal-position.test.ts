import { expect, it } from "vitest";
import { findNetworkLiteralAt } from "../src/index.js";

it("finds IP tokens without treating comments or strings as addresses", async () => {
  const input = [
    "# 172.20.0.53",
    'define NAME = "172.20.0.53";',
    "protocol bgp example { neighbor 172.20.0.53 as 4242420001; }",
    "protocol bgp example6 { neighbor fd00::1234 as 4242420001; }",
  ].join("\n");
  expect(
    await findNetworkLiteralAt(input, { line: 0, character: 5 }),
  ).toBeNull();
  expect(
    await findNetworkLiteralAt(input, { line: 1, character: 19 }),
  ).toBeNull();
  expect(
    await findNetworkLiteralAt(input, { line: 2, character: 36 }),
  ).toMatchObject({ kind: "ip", value: "172.20.0.53" });
  expect(
    await findNetworkLiteralAt(input, { line: 3, character: 36 }),
  ).toMatchObject({ kind: "ip", value: "fd00::1234" });
  const unicode =
    'define LABEL = "🌏"; protocol bgp edge { neighbor 172.20.0.53 as 1; }';
  const character = unicode.indexOf("172.20.0.53") + 3;
  expect(
    await findNetworkLiteralAt(unicode, { line: 0, character }),
  ).toMatchObject({
    kind: "ip",
    value: "172.20.0.53",
    range: { column: unicode.indexOf("172.20.0.53") + 1 },
  });
});

it.each([
  "192.0.2.1:42",
  "64512:100",
  "0:64512:100",
  "2:4200000000:12",
  "02:00:00:00:00:01",
  "hex:01:02",
  "00:11:22:33:44:55:66:77:88:99",
  "00112233445566778899",
  "00112233445566778899aabbccddeeff",
  "00:11:22:33:44:55:66:77:88:99:aa:bb",
])("keeps %s out of IP and ASN lookups", async (value) => {
  const source = `define SAMPLE = ${value};`;
  for (const offset of [0, value.length - 1]) {
    expect(
      await findNetworkLiteralAt(source, {
        line: 0,
        character: source.indexOf(value) + offset,
      }),
    ).toBeNull();
  }
});

it.each([
  "10:20:30:40:50:60:70:80",
  "2:123:10::1",
  "::ffff:192.0.2.1",
  "2001:db8:4:1::1",
])("keeps the complete IPv6 address %s", async (value) => {
  const source = `define ADDR = ${value};`;
  expect(
    await findNetworkLiteralAt(source, {
      line: 0,
      character: source.indexOf(value) + value.length - 1,
    }),
  ).toMatchObject({ kind: "ip", value });
});

it("finds integer tokens and excludes multiline comments and strings", async () => {
  const input = [
    "/* neighbor 172.20.0.1 as 4242420001;",
    "local as 4242420001; */",
    'define NAME = "local as 4242420001";',
    "protocol bgp test { neighbor 172.20.0.1 as 4242420001; }",
  ].join("\n");
  expect(
    await findNetworkLiteralAt(input, { line: 1, character: 12 }),
  ).toBeNull();
  expect(
    await findNetworkLiteralAt(input, { line: 2, character: 29 }),
  ).toBeNull();
  expect(
    await findNetworkLiteralAt(input, { line: 3, character: 45 }),
  ).toMatchObject({
    value: "4242420001",
    kind: "number",
  });
});
