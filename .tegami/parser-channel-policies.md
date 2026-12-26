---
packages:
  "@birdcc/parser": patch
---

## Keep import and export policies on BGP channels

The parser recognizes IPv4, IPv6, VPNv4 and VPNv6 multicast channels. It keeps the policies on MPLS channels and ignores channel examples inside strings and comments. Ethernet, EVPN, ASPA and neighbor discovery channels now have distinct types.

Issue: https://github.com/bird-chinese-community/BIRD-tm-language-grammar/issues/25

PR: https://github.com/bird-chinese-community/BIRD-LSP/pull/260
