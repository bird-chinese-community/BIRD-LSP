# BIRD grammar size and first parse

`@birdcc/parser` loads the grammar and initializes Tree-sitter on the first
call to `parseBirdConfig`. Subsequent calls in the same process reuse the
parser. The isolated run below starts a process for each file. Each of the 93
measurements includes initialization.

The comparison uses `fafb9786` and `a47e49f8` on Linux x64 with Node 26.15.1,
pnpm 10.18.3 and logical CPU 17 on a Xeon Platinum 8259CL. Both revisions
read the same 93 public configurations from `refer/config-examples`
(251,719 bytes in total, 68 to 21,037 bytes per file).

| Measurement                    |    `fafb9786` |    `a47e49f8` | Change |
| ------------------------------ | ------------: | ------------: | -----: |
| Packaged grammar               | 297,559 bytes | 199,733 bytes | −32.9% |
| First parse, p50               |      62.84 ms |      55.76 ms | −11.3% |
| First parse, p95               |     227.73 ms |     193.55 ms | −15.0% |
| First parse, sum over 93 files |   8,582.92 ms |   7,316.06 ms | −14.8% |
| Warm file mean, p50            |      0.467 ms |      0.373 ms | −20.1% |
| Warm file mean, p95            |     10.296 ms |      7.937 ms | −22.9% |

Each cold run reports percentiles across files. The cold rows show the median
of each statistic over six runs per revision, alternating which revision
runs first. The timer covers the parser call, including WASM initialization,
declaration extraction and diagnostics. The worker starts, imports packages
and reads the configuration before the timer starts. All 1,116 first calls
finished without diagnostics, worker failures or timeouts. Each of the 93 files
had a lower median first-call time.

The warm run initializes the parser with `router id 192.0.2.1;` and then
parses each file seven times in the same process. The benchmark averages
the seven calls per file. The warm rows use four pairs of runs.
Median times fell for 87 files. Increases for the other six ranged from
0.015 to 0.365 ms per call.

## What changed

The WASM build compiles the generated lexer for size. Sharing the parse
states for unknown extended communities brings the state count from 839 to 797. The TypeScript adapter overlaps the grammar read with runtime startup,
groups BGP options by keyword and reads neighbor fields in one pass.

In ten more pairs of fresh processes, the first call on the minimal router
configuration took 27.33 ms before and 25.92 ms after. The first batch of
93 preloaded files then took 740.73 ms and 530.73 ms respectively. After
three more passes, the median of nine batches was 176.87 ms and 129.07 ms.
With the original TypeScript adapter and only the grammar changed, the
first batch took 751.67 ms and 657.94 ms across six independent pairs.

A separate BIRD 3 first call used the bundled [highlight example](../../packages/@birdcc/parser/test/highlight/bird3.bird).
Its median went from 61.71 ms to 57.26 ms across 20 pairs. The new revision
was faster in 18 pairs.

The grammar at `a1a17d6f` on the base branch was 122,581 bytes. The new
grammar is still 62.9% larger. Between `fafb9786` and `a47e49f8`, the
compressed grammar grew from 42,632 to 45,845 bytes with `gzip -n -9`.
The complete archive from `pnpm pack` grew from 161,183 to 165,267 bytes.

## Reproduce

Run these commands in each checkout on the same Linux machine. Set `CPU`
to an available logical processor and use separate JSON files for each run.

```sh
pnpm install --frozen-lockfile
pnpm --filter @birdcc/formatter... build
mkdir -p .tmp/parser-bench
CPU=17
wc -c packages/@birdcc/parser/dist/tree-sitter-birdcc.wasm
taskset -c "$CPU" node tools/bench-realworld-configs.mjs \
  --root refer/config-examples --limit 100 --max-bytes 524287 \
  --engine parse-only --isolate --no-warmup --repeats 1 \
  --json .tmp/parser-bench/first.json
taskset -c "$CPU" node tools/bench-realworld-configs.mjs \
  --root refer/config-examples --limit 100 --max-bytes 524287 \
  --engine parse-only --repeats 7 --json .tmp/parser-bench/warm.json
```

Use the committed grammar for each revision. The
[grammar build instructions](../../packages/@birdcc/parser/README.md#grammar-and-wasm)
cover regeneration with the pinned Tree-sitter CLI. The optimized binary
was built with Tree-sitter CLI 0.25.10 and Emscripten 3.1.69. Its SHA-256 is
`56302abdcd2178cedf9c0524357a54633adc90566e8682f3dea864689d4a8ecd`.
