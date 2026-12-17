import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const LF = 10;
const CR = 13;
const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;

function dedupe(buf) {
  const len = buf.length;
  if (len === 0) return buf;

  // Header is always emitted once (CRLF normalized to LF) and excluded from the dedupe set.
  const headerNl = buf.indexOf(LF, 0);
  if (headerNl === -1) {
    const out = Buffer.allocUnsafe(len + 1);
    buf.copy(out, 0, 0, len);
    out[len] = LF;
    return out;
  }

  let pos = headerNl + 1;
  let end = len;

  // Ignore a single trailing empty line (LF or CRLF). Because buf[pos - 1] === LF,
  // contentEnd >= pos is guaranteed and buf[contentEnd - 1] === LF holds iff the last line is empty.
  if (pos < end && buf[end - 1] === LF) {
    const contentEnd = buf[end - 2] === CR ? end - 2 : end - 1;
    if (buf[contentEnd - 1] === LF) end = contentEnd;
  }

  const headerEnd = headerNl > 0 && buf[headerNl - 1] === CR ? headerNl - 1 : headerNl;
  if (pos === end) {
    if (headerEnd === headerNl) return buf.subarray(0, pos);
    const out = Buffer.allocUnsafe(headerEnd + 1);
    buf.copy(out, 0, 0, headerEnd);
    out[headerEnd] = LF;
    return out;
  }

  // Output never exceeds len + 1 bytes (at most one added trailing LF).
  const out = Buffer.allocUnsafe(len + 1);
  let outPos = 0;
  let runStart = -1;
  let runEnd = 0;

  if (headerEnd === headerNl) {
    runStart = 0;
    runEnd = pos;
  } else {
    outPos += buf.copy(out, outPos, 0, headerEnd);
    out[outPos++] = LF;
  }

  // Zero-string-allocation open-addressed hash table over raw Buffer byte ranges,
  // with exact byte-for-byte comparison on every hash match.
  let cap = 64;
  const est = Math.min(1 << 20, ((end - pos) >>> 5) + 16);
  while (cap < est) cap <<= 1;
  let mask = cap - 1;
  let starts = new Int32Array(cap).fill(-1);
  let lens = new Int32Array(cap);
  let hashes = new Uint32Array(cap);
  let count = 0;
  let limit = (cap * 5) >>> 3;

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
    let nextPos;
    let plainLf;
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
      const s = starts[slot];
      if (s === -1) break;
      if (hashes[slot] === uh && lens[slot] === lineLen) {
        let eq = true;
        for (let k = 0; k < lineLen; k++) {
          if (buf[s + k] !== buf[pos + k]) {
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
        const newCap = cap << 1;
        const newMask = newCap - 1;
        const nStarts = new Int32Array(newCap).fill(-1);
        const nLens = new Int32Array(newCap);
        const nHashes = new Uint32Array(newCap);
        for (let j = 0; j < cap; j++) {
          const s = starts[j];
          if (s !== -1) {
            const jh = hashes[j];
            let ns = jh & newMask;
            while (nStarts[ns] !== -1) ns = (ns + 1) & newMask;
            nStarts[ns] = s;
            nLens[ns] = lens[j];
            nHashes[ns] = jh;
          }
        }
        cap = newCap;
        mask = newMask;
        starts = nStarts;
        lens = nLens;
        hashes = nHashes;
        limit = (cap * 5) >>> 3;
      }

      // Coalesce contiguous kept LF-terminated rows into a single Buffer.copy.
      if (plainLf) {
        if (runStart === -1) runStart = pos;
        runEnd = nextPos;
      } else {
        if (runStart !== -1) {
          outPos += buf.copy(out, outPos, runStart, runEnd);
          runStart = -1;
        }
        outPos += buf.copy(out, outPos, pos, lineEnd);
        out[outPos++] = LF;
      }
    } else if (runStart !== -1) {
      outPos += buf.copy(out, outPos, runStart, runEnd);
      runStart = -1;
    }

    pos = nextPos;
  }

  if (runStart !== -1) outPos += buf.copy(out, outPos, runStart, runEnd);
  return out.subarray(0, outPos);
}

async function main() {
  const inputDir = process.env.MAKEFUN_INPUT_DIR || '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR || '/output';

  let files = [];
  try {
    files = readdirSync(inputDir, { withFileTypes: true })
      .filter((d) => !d.isDirectory() && d.name.endsWith('.in'))
      .map((d) => d.name)
      .sort();
  } catch {
    // Missing or unreadable input directory falls back to stdin when piped.
  }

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
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const out = dedupe(Buffer.concat(chunks));
    if (out.length > 0) {
      await new Promise((resolve, reject) => {
        process.stdout.write(out, (err) => (err ? reject(err) : resolve()));
      });
    }
  }
}

await main();
