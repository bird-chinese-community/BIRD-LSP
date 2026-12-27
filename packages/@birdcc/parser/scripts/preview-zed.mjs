import { execFileSync } from "node:child_process";
import {
  copyFile,
  cp,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "../tree-sitter.json" with { type: "json" };

const root = fileURLToPath(new URL("../", import.meta.url));
const rev = execFileSync("git", ["rev-parse", "HEAD"], {
  cwd: root,
  encoding: "utf8",
}).trim();
const [grammar] = manifest.grammars;
const repository = "https://github.com/bird-chinese-community/BIRD-LSP";

const scratch = join(root, "../../../.tmp");
await mkdir(scratch, { recursive: true });
const profile = await mkdtemp(join(scratch, "zed-"));
const extension = join(profile, "extensions", "installed", "bird");
const language = join(extension, "languages", "bird");
const grammars = join(extension, "grammars");

await mkdir(grammars, { recursive: true });
await copyFile(
  join(root, "src/tree-sitter-birdcc.wasm"),
  join(grammars, "bird.wasm"),
);
await copyFile(join(root, "LICENSE"), join(extension, "LICENSE"));
await cp(join(root, "queries"), language, { recursive: true });

// Zed themes use different names for protocol instances and route attributes.
const highlights = join(language, "highlights.scm");
const query = await readFile(highlights, "utf8");
await writeFile(
  highlights,
  query
    .replaceAll("@module", "@label")
    .replaceAll("@attribute", "@variable.special"),
);

await writeFile(
  join(extension, "extension.toml"),
  `id = "bird"
name = "BIRD"
version = "0.1.0"
schema_version = 1
authors = ["BIRD Chinese Community"]
description = "BIRD 2 and BIRD 3 router configurations"
repository = "${repository}"

[grammars.bird]
repository = "${repository}"
rev = "${rev}"
path = "packages/@birdcc/parser"
`,
);

await writeFile(
  join(language, "config.toml"),
  `name = "BIRD"
grammar = "${grammar.name}"
path_suffixes = ${JSON.stringify(grammar["file-types"])}
line_comments = ["# "]
block_comment = ["/* ", " */"]
tab_size = 4
hard_tabs = false
brackets = [
    { start = "{", end = "}", close = true, newline = true },
    { start = "(", end = ")", close = true, newline = false },
    { start = "[", end = "]", close = true, newline = false },
    { start = '"', end = '"', close = true, newline = false, not_in = ["string", "comment"] },
    { start = "'", end = "'", close = true, newline = false, not_in = ["string", "comment"] },
]
`,
);

console.log(profile);
