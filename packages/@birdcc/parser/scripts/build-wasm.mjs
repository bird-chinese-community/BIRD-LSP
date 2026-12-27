import { execSync } from "node:child_process";
import { copyFileSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

// Keep the generated native parser intact. Tree-sitter builds parser.c in its
// source directory with either the host emcc or the Emscripten container.
const build = mkdtempSync(join("node_modules", ".bird-wasm-"));
const source = join(build, "src");
try {
  execSync(`tree-sitter generate --output "${source}"`, { stdio: "inherit" });
  copyFileSync("tree-sitter.json", join(build, "tree-sitter.json"));
  renameSync(join(source, "parser.c"), join(source, "generated.c"));
  copyFileSync("scripts/wasm-parser.c", join(source, "parser.c"));

  execSync("tree-sitter build --wasm", {
    cwd: build,
    stdio: "inherit",
  });
  renameSync(join(build, "tree-sitter-bird.wasm"), "tree-sitter-bird.wasm");
} finally {
  rmSync(build, { recursive: true, force: true });
}
