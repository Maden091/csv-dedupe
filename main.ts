import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LF = 10;
const CR = 13;
const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;

interface LineTable {
  cap: number;
  mask: number;
  count: number;
  limit: number;
  starts: Int32Array;
  lens: Int32Array;
  hashes: Uint32Array;
}

function createLineTable(byteSpan: number): LineTable {
  let cap = 64;
  const est = Math.min(1 << 20, (byteSpan >>> 5) + 16);
  while (cap < est) cap <<= 1;
  return {
    cap,
    mask: cap - 1,
    count: 0,
    limit: (cap * 5) >>> 3,
    starts: new Int32Array(cap).fill(-1),
    lens: new Int32Array(cap),
    hashes: new Uint32Array(cap),
  };
}

function growLineTable(
  cap: number,
  starts: Int32Array,
  lens: Int32Array,
  hashes: Uint32Array,
): LineTable {
  const newCap = cap << 1;
  const newMask = newCap - 1;
  const nStarts = new Int32Array(newCap).fill(-1);
  const nLens = new Int32Array(newCap);
  const nHashes = new Uint32Array(newCap);

  for (let i = 0; i < cap; i++) {
    const start = starts[i];
    if (start !== -1) {
      const h = hashes[i];
      let slot = h & newMask;
      while (nStarts[slot] !== -1) slot = (slot + 1) & newMask;
      nStarts[slot] = start;
      nLens[slot] = lens[i];
      nHashes[slot] = h;
    }
  }

  return {
    cap: newCap,
    mask: newMask,
    count: 0,
    limit: (newCap * 5) >>> 3,
    starts: nStarts,
    lens: nLens,
    hashes: nHashes,
  };
}

// Ignore at most one trailing empty line (LF or CRLF) in data-row territory [dataStart, len).
// Since buf[dataStart - 1] === LF, contentEnd >= dataStart and buf[contentEnd - 1] === LF
// holds if and only if the final line is empty.
function trimTrailingEmptyLine(buf: Buffer, dataStart: number): number {
  const end = buf.length;
  if (dataStart < end && buf[end - 1] === LF) {
    const contentEnd = buf[end - 2] === CR ? end - 2 : end - 1;
    if (buf[contentEnd - 1] === LF) return contentEnd;
  }
  return end;
}

function emitSingleLine(buf: Buffer, lineEnd: number): Buffer {
  const out = Buffer.allocUnsafe(lineEnd + 1);
  buf.copy(out, 0, 0, lineEnd);
  out[lineEnd] = LF;
  return out;
}

export function dedupe(buf: Buffer): Buffer {
  const len = buf.length;
  if (len === 0) return buf;

  // Header is always emitted once (CRLF -> LF) and never added to the dedupe set.
  const headerNl = buf.indexOf(LF, 0);
  if (headerNl === -1) return emitSingleLine(buf, len);

  const headerEnd = headerNl > 0 && buf[headerNl - 1] === CR ? headerNl - 1 : headerNl;
  let pos = headerNl + 1;
  const end = trimTrailingEmptyLine(buf, pos);

  if (pos === end) {
    return headerEnd === headerNl ? buf.subarray(0, pos) : emitSingleLine(buf, headerEnd);
  }

  // Defer output allocation: if all rows are unique and LF-terminated, return buf.subarray(0, end)
  // with zero copies. Otherwise coalesce contiguous kept LF runs into bulk Buffer.copy calls.
  let out: Buffer | null = null;
  let outPos = 0;
  let runStart = -1;
  let runEnd = 0;

  if (headerEnd === headerNl) {
    runStart = 0;
    runEnd = pos;
  } else {
    out = Buffer.allocUnsafe(len + 1);
    outPos += buf.copy(out, 0, 0, headerEnd);
    out[outPos++] = LF;
  }

  // Keep typed-array references in locals for hot-loop register allocation.
  const init = createLineTable(end - pos);
  let { cap, mask, count, limit, starts, lens, hashes } = init;

  while (pos < end) {
    // Scan to LF and compute FNV-1a in one pass; prevH avoids re-hashing CRLF lines.
    let i = pos;
    let h = FNV_OFFSET;
    let prevH = FNV_OFFSET;
    while (i < end) {
      const b = buf[i];
      if (b === LF) break;
      prevH = h;
      h = Math.imul(h ^ b, FNV_PRIME);
      i++;
    }

    let lineEnd = i;
    let nextPos: number;
    let plainLf: boolean;
    if (i < end) {
      nextPos = i + 1;
      if (i > pos && buf[i - 1] === CR) {
        lineEnd = i - 1;
        h = prevH;
        plainLf = false;
      } else {
        plainLf = true;
      }
    } else {
      nextPos = end;
      plainLf = false;
    }

    // Finalize hash for uniform power-of-2 bucket distribution.
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    const uh = (h ^ (h >>> 13)) >>> 0;
    const lineLen = lineEnd - pos;

    let slot = uh & mask;
    let duplicate = false;
    while (true) {
      const existing = starts[slot];
      if (existing === -1) break;
      if (hashes[slot] === uh && lens[slot] === lineLen) {
        let eq = true;
        for (let k = 0; k < lineLen; k++) {
          if (buf[existing + k] !== buf[pos + k]) {
            eq = false;
            break;
          }
        }
        if (eq) {
          duplicate = true;
          break;
        }
      }
      slot = (slot + 1) & mask;
    }

    if (!duplicate) {
      starts[slot] = pos;
      lens[slot] = lineLen;
      hashes[slot] = uh;

      if (++count >= limit) {
        const grown = growLineTable(cap, starts, lens, hashes);
        cap = grown.cap;
        mask = grown.mask;
        limit = grown.limit;
        starts = grown.starts;
        lens = grown.lens;
        hashes = grown.hashes;
      }

      if (plainLf) {
        if (runStart === -1) runStart = pos;
        runEnd = nextPos;
      } else {
        if (out === null) out = Buffer.allocUnsafe(len + 1);
        if (runStart !== -1) {
          outPos += buf.copy(out, outPos, runStart, runEnd);
          runStart = -1;
        }
        outPos += buf.copy(out, outPos, pos, lineEnd);
        out[outPos++] = LF;
      }
    } else if (runStart !== -1) {
      if (out === null) out = Buffer.allocUnsafe(len + 1);
      outPos += buf.copy(out, outPos, runStart, runEnd);
      runStart = -1;
    }

    pos = nextPos;
  }

  if (out === null) return buf.subarray(0, end);
  if (runStart !== -1) outPos += buf.copy(out, outPos, runStart, runEnd);
  return out.subarray(0, outPos);
}

function listInputFiles(inputDir: string): string[] {
  try {
    return readdirSync(inputDir, { withFileTypes: true })
      .filter((entry) => !entry.isDirectory() && entry.name.endsWith('.in'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

async function readStdin(): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'latin1') : chunk);
  }
  return Buffer.concat(chunks);
}

async function writeStdout(out: Buffer): Promise<void> {
  if (out.length === 0) return;
  await new Promise<void>((resolve, reject) => {
    process.stdout.write(out, (err) => (err ? reject(err) : resolve()));
  });
}

async function main(): Promise<void> {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';
  const files = listInputFiles(inputDir);

  if (files.length > 0) {
    mkdirSync(outputDir, { recursive: true });
    for (const name of files) {
      const outName = name.slice(0, -3) + '.out';
      const out = dedupe(readFileSync(join(inputDir, name)));
      writeFileSync(join(outputDir, outName), out);
    }
    return;
  }

  if (!process.stdin.isTTY) {
    await writeStdout(dedupe(await readStdin()));
  }
}

await main();
