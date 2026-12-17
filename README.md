[![make.fun · u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96](https://make.fun/badge/u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96.svg)](https://make.fun/bounty/u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96)
[![rank](https://make.fun/badge/u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96/Maden091/csv-dedupe/rank.svg)](https://make.fun/bounty/u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96)
[![reward](https://make.fun/badge/u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96/Maden091/csv-dedupe/reward.svg)](https://make.fun/bounty/u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96?utm_source=github&utm_medium=readme&utm_campaign=u-jackxyz72-fastest-csv-dedupe-sprint-in-node-23c99a96)

# csv-dedupe

Single-file, zero-dependency Node.js TypeScript (`main.ts`) CSV whole-line deduplicator.

## Semantics

- **Whole-line byte comparison:** Rows are compared as raw byte sequences with no CSV field parsing, trimming, case folding, or normalization. Quoted commas and embedded quotes are ordinary bytes.
- **Byte-preserving:** Operates directly on `Buffer` bytes (no UTF-8 decoding), so arbitrary bytes including invalid UTF-8 sequences and NUL bytes survive round-trip unchanged.
- **Header handling:** The first line is always written once unchanged (with CRLF normalized to LF) and is not inserted into the deduplication set. A data row identical to the header is kept on its first occurrence.
- **Data rows:** Exact duplicate data rows are removed, keeping the first occurrence in original order.
- **Line endings (CRLF / LF):** `\r\n` is treated as a line ending for both comparison and output, and emitted as `\n`. A lone `\r` not immediately followed by `\n` is preserved as data. Every emitted line ends with a single `\n`, including header-only files and the final row.
- **Trailing empty line:** At most one trailing empty line (LF or CRLF) is ignored (e.g., `h\na\n\n` -> `h\na\n`, `h\na\n` -> `h\na\n`, `h\na` -> `h\na\n`). If two trailing empty lines appear, only the final one is ignored and the remaining empty line is treated as a normal data row subject to deduplication. Interior empty lines are ordinary data rows (first kept, duplicates dropped).
- **Empty and minimal inputs:**
  - `0` bytes -> `0` bytes (no header invented).
  - `\n` or `\r\n` -> `\n` (empty header).
  - Header without trailing newline -> header + `\n`.

## How it works

`dedupe(buf)` runs in a single pass over raw `Buffer` bytes without splitting the file into strings or allocating per-row `Buffer` slices:

1. Emits the header line and strips at most one trailing empty line in O(1) before scanning data rows.
2. Scans each data row to `\n` while computing a 32-bit FNV-1a hash (tracking the prior hash step to handle `\r\n` without re-hashing) followed by a Murmur3 finalizer.
3. Deduplicates using an open-addressed typed-array hash table (`Int32Array` offsets/lengths + `Uint32Array` hashes) with exact byte-for-byte comparison on every hash match.
4. Defers output allocation so unique LF-terminated files return a zero-copy `Buffer.subarray` slice; otherwise coalesces contiguous kept LF-terminated rows into batched `Buffer.copy` calls.

## Usage

Requires Node.js 22.18+ / 24+ (native TypeScript execution, no build step or external packages).

### Batch mode (default)

Reads all `*.in` files from `MAKEFUN_INPUT_DIR` (default `/input`) and writes deduplicated `<id>.out` files to `MAKEFUN_OUTPUT_DIR` (default `/output`), creating the output directory if needed:

```bash
node main.ts
MAKEFUN_INPUT_DIR=/tmp/in MAKEFUN_OUTPUT_DIR=/tmp/out node main.ts
```

Works from any working directory with a read-only filesystem outside the output directory.

### Stdin fallback

If no `*.in` files are found and stdin is not a TTY, reads from stdin and writes to stdout:

```bash
printf 'id,name\n1,alice\n2,bob\n1,alice\n\n' | node main.ts
```

## Example

Input:

```csv
id,name
1,alice
2,bob
1,alice
id,name
id,name

```

Output:

```csv
id,name
1,alice
2,bob
id,name
```

## License

MIT — see [LICENSE](LICENSE).
