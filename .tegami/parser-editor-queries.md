---
packages:
  "@birdcc/parser": minor
---

## Use Tree-sitter queries in BIRD editors

Load syntax highlighting, bracket matching, indentation, outline and text object queries from `@birdcc/parser/queries/*.scm`. Filter conditions now expose members such as `bgp_path.len`. Tree-sitter selects BIRD-specific filenames and extensions. Select `source.bird` explicitly for other `.conf` files.

Issue: https://github.com/bird-chinese-community/BIRD-tm-language-grammar/issues/25

PR: https://github.com/bird-chinese-community/BIRD-LSP/pull/260
