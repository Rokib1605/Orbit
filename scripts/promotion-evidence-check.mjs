#!/usr/bin/env node
// B60-B promotion evidence gate checker CLI.
// Usage: node scripts/promotion-evidence-check.mjs
//   <manifest.json> --commit <40-hex>
// Prints the machine-readable verdict JSON. Exit 0 only
// when all 56 features are eligible for owner
// promotion (the checker itself promotes nothing,
// promotedCount stays 0), 1 when blocked, 2 on usage
// or unreadable/invalid manifest input. Fails closed:
// missing real PG/CI/device/provider evidence blocks.
// B64-C: --commit pinning is mandatory and may appear
// exactly once (an unpinned manifest for an invented
// commit, or an appended second pin overriding the
// reviewed one, must never exit 0), and duplicate JSON
// object keys are unreadable (JSON.parse last-wins let
// a reviewed empty evidence list hide a second one).
import { closeSync, constants, fstatSync, openSync,
  readSync } from "node:fs";
import { evaluatePromotion, isPromotionCommit } from
  "../services/network/promotion-evidence.mjs";

const usage = () => {
  console.error("usage: promotion-evidence-check.mjs " +
    "<manifest.json> --commit <40-hex>");
  process.exit(2);
};
const args = process.argv.slice(2);
let file = null, expectedCommit;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--commit") {
    if (expectedCommit !== undefined ||
        i + 1 >= args.length) usage();
    expectedCommit = args[++i];
  } else if (!file && !args[i].startsWith("--"))
    file = args[i];
  else usage();
}
if (!file || expectedCommit === undefined ||
    !isPromotionCommit(expectedCommit)) usage();

// Duplicate-key scan over already JSON.parse-validated
// text. Keys are compared decoded, so an escaped
// duplicate ("evid\u0065nce") is still a duplicate.
// Depth is capped: a real manifest nests 3 deep.
function hasDuplicateKeys(raw) {
  let pos = 0;
  const skipWs = () => {
    while (pos < raw.length &&
        " \t\r\n".includes(raw[pos])) pos++;
  };
  const parseString = () => {
    if (raw[pos] !== '"') throw new Error("string");
    pos++;
    let out = "";
    while (pos < raw.length) {
      const ch = raw[pos++];
      if (ch === '"') return out;
      if (ch !== "\\") { out += ch; continue; }
      const esc = raw[pos++];
      if (esc === "u") {
        const hex = raw.slice(pos, pos + 4);
        if (!/^[a-fA-F0-9]{4}$/.test(hex))
          throw new Error("unicode escape");
        out += String.fromCharCode(parseInt(hex, 16));
        pos += 4;
      } else {
        const decoded = { '"': '"', "\\": "\\", "/": "/",
          b: "\b", f: "\f", n: "\n", r: "\r",
          t: "\t" }[esc];
        if (decoded === undefined)
          throw new Error("escape");
        out += decoded;
      }
    }
    throw new Error("unterminated string");
  };
  const parseValue = (depth) => {
    if (depth > 32) throw new Error("too deep");
    skipWs();
    const ch = raw[pos];
    if (ch === "{") {
      pos++;
      const keys = new Set();
      skipWs();
      if (raw[pos] === "}") { pos++; return false; }
      for (;;) {
        skipWs();
        const key = parseString();
        if (keys.has(key)) return true;
        keys.add(key);
        skipWs();
        if (raw[pos++] !== ":") throw new Error("colon");
        if (parseValue(depth + 1)) return true;
        skipWs();
        if (raw[pos] === "}") { pos++; return false; }
        if (raw[pos++] !== ",") throw new Error("comma");
      }
    }
    if (ch === "[") {
      pos++;
      skipWs();
      if (raw[pos] === "]") { pos++; return false; }
      for (;;) {
        if (parseValue(depth + 1)) return true;
        skipWs();
        if (raw[pos] === "]") { pos++; return false; }
        if (raw[pos++] !== ",") throw new Error("comma");
      }
    }
    if (ch === '"') { parseString(); return false; }
    // number / true / false / null: JSON.parse already
    // validated the literal; skip to its delimiter.
    while (pos < raw.length &&
        !" \t\r\n,}]".includes(raw[pos])) pos++;
    return false;
  };
  const duplicate = parseValue(0);
  skipWs();
  if (pos !== raw.length) throw new Error("trailing");
  return duplicate;
}

// B65-B: the manifest is read bounded, from a regular
// file only. The previous readFileSync loaded the
// whole path before the size cap applied, so a device
// file (/dev/zero) or FIFO hung/OOMed the gate checker
// instead of failing closed, and a multi-GB regular
// file was fully loaded before refusal. O_NONBLOCK
// keeps a FIFO open from blocking; fstat refuses
// non-regular files; reads stop at cap+1 bytes even
// if the file grows after fstat. Invalid UTF-8 is
// unreadable JSON, never judged on replacement chars.
const MAX_MANIFEST_BYTES = 1_000_000;
function readManifestText(path) {
  const fd = openSync(path,
    constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_MANIFEST_BYTES)
      throw new Error("not a bounded regular file");
    const chunks = [];
    let total = 0;
    for (;;) {
      const buf = Buffer.alloc(
        Math.min(65_536, MAX_MANIFEST_BYTES + 1 - total));
      const read = readSync(fd, buf, 0, buf.length, null);
      if (read === 0) break;
      total += read;
      if (total > MAX_MANIFEST_BYTES)
        throw new Error("too large");
      chunks.push(buf.subarray(0, read));
    }
    return new TextDecoder("utf-8", { fatal: true })
      .decode(Buffer.concat(chunks, total));
  } finally {
    closeSync(fd);
  }
}

let manifest;
try {
  const raw = readManifestText(file);
  manifest = JSON.parse(raw);
  if (hasDuplicateKeys(raw))
    throw new Error("duplicate keys");
} catch {
  console.log(JSON.stringify({
    valid: false, verdict: "blocked", promotedCount: 0,
    total: 56, eligible: [], eligibleCount: 0,
    errors: ["manifest_unreadable"],
  }, null, 2));
  process.exit(2);
}
const result = evaluatePromotion(manifest,
  { expectedCommit });
console.log(JSON.stringify(result, null, 2));
process.exit(result.valid === true && result.verdict ===
  "eligible_for_owner_promotion" ? 0 : 1);
