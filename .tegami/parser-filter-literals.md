---
packages:
  "@birdcc/parser": patch
---

## Parse BIRD filter literals and chained calls

The parser handles BGP path masks, community tuples, method chains and FlowSpec expressions. It groups logical operators from left to right and recognizes `!~` and `++`. IP and ASN lookups skip route distinguishers, MAC addresses and byte strings.

Issue: https://github.com/bird-chinese-community/BIRD-tm-language-grammar/issues/25

PR: https://github.com/bird-chinese-community/BIRD-LSP/pull/260
