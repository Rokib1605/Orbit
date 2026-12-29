// B54-B F25 Live Translation: owner glossary (BN<->EN)
// with exact-match lookup, behind flag
// f25_live_translation (default OFF every mode incl.
// lab, staging synthetic-ack opt-in only, production/
// unknown forced off in flags.mjs + startup-refused in
// config.mjs). Queue pri 33. 0/56 promoted. HONEST
// LABELLING: NO machine translation exists here -- no
// MT provider, model or cloud processing; lookup only
// returns a translation the owner themselves saved in
// their glossary, otherwise found=false. Original text
// is always returned alongside. Glossary text is
// server-readable PLAINTEXT until P01 + P02 + owner MT
// choice. Deleted entries null both texts at rest
// (hash kept for replay conflicts); tombstones 30 d.
import { createHash, randomUUID } from "node:crypto";
import { NetworkFailure } from "./delivery.mjs";

const check = (c, code = "invalid_request") => {
  if (!c) throw new NetworkFailure(code);
};
const one = async (db, sql, params = []) =>
  (await db.query(sql, params)).rows[0];
const snap = (read) => {
  try { return read(); }
  catch (e) {
    if (e instanceof NetworkFailure) throw e;
    check(false);
  }
};
const uuidOk = (v) => typeof v === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
// B55-A BB55-1: isWellFormed + code-point length
// (BA54-4 parity), as in memory-engine.
const textOk = (v) => typeof v === "string" &&
  v.isWellFormed() &&
  [...v].length >= 1 && [...v].length <= 500 &&
  v.trim() === v &&
  !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/u.test(v);
export const TRANSLATION_LANGS = Object.freeze(["bn", "en"]);
export const GLOSSARY_CAP = 500;
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");
const langsOk = (a, b) => TRANSLATION_LANGS.includes(a) &&
  TRANSLATION_LANGS.includes(b) && a !== b;

export function liveTranslationService(database, resolve,
    clock = Date.now) {
  // B64-B: database.transaction was re-read per op, so
  // swapping it after wiring -- or a getter/proxy flip
  // after the first read -- retargeted every op to a
  // substitute transaction, and shapeless/unreadable
  // wiring pinned it or crashed raw (B63-C residual).
  // Snapshot + pin it exactly once (intrinsic bind,
  // polls parity); plain-object database only, shapeless
  // wiring refuses unavailable, shapeless resolve
  // sign_in, before any query.
  let pinnedTx = null;
  try {
    const tx = database && typeof database === "object" &&
      !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      pinnedTx = Function.prototype.bind.call(tx, database);
  } catch { pinnedTx = null; }
  const resolveFn = typeof resolve === "function"
    ? resolve : null;
  const transact = (fn) => {
    check(pinnedTx !== null, "unavailable");
    check(resolveFn !== null, "sign_in");
    return pinnedTx(fn);
  };
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now).getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    const raw = await resolve(db, access);
    let accountId, deviceId;
    try { accountId = raw?.accountId; deviceId = raw?.deviceId; }
    catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  // Lock order: resolve -> 134 keyed by account
  // (namespace 246187134, new; 133 memory search).
  const lock = (db, accountId) => db.query(
    "SELECT pg_advisory_xact_lock(246187134, hashtext($1))",
    [accountId]);
  const shape = (row, duplicate) => ({
    id: row.id, sourceLang: row.source_lang,
    targetLang: row.target_lang,
    sourceText: row.source_text,
    targetText: row.target_text, state: row.state,
    createdAt: new Date(row.created_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function glossarySet(access, data) {
    const input = exact(data, ["clientId", "sourceLang",
      "targetLang", "sourceText", "targetText"]);
    check(uuidOk(input.clientId) &&
      langsOk(input.sourceLang, input.targetLang) &&
      textOk(input.sourceText) && textOk(input.targetText));
    const payloadHash = hashOf([input.sourceLang,
      input.targetLang, input.sourceText, input.targetText]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const prior = await one(db,
        `SELECT * FROM orbit_translation_glossary
         WHERE account_id=$1 AND client_id=$2 FOR UPDATE`,
        [p.accountId, input.clientId]);
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(prior, true);
      }
      // One active entry per source phrase/direction;
      // replacing means delete-then-set (no silent edit).
      const clash = await one(db,
        `SELECT id FROM orbit_translation_glossary
         WHERE account_id=$1 AND state='active'
           AND source_lang=$2 AND target_lang=$3
           AND lower(source_text)=lower($4)`,
        [p.accountId, input.sourceLang, input.targetLang,
          input.sourceText]);
      check(!clash, "id_conflict");
      const n = await one(db,
        `SELECT count(*)::int AS n
         FROM orbit_translation_glossary
         WHERE account_id=$1 AND state='active'`,
        [p.accountId]);
      check(n.n < GLOSSARY_CAP, "rate_limited");
      const row = await one(db,
        `INSERT INTO orbit_translation_glossary
           (id, account_id, client_id, source_lang,
            target_lang, source_text, target_text,
            payload_hash, state, created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',$9)
         RETURNING *`,
        [randomUUID(), p.accountId, input.clientId,
          input.sourceLang, input.targetLang,
          input.sourceText, input.targetText, payloadHash,
          new Date(nowMs())]);
      return shape(row, false);
    });
  }

  async function glossaryList(access, data) {
    exact(data ?? {}, []);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const rows = (await db.query(
        `SELECT * FROM orbit_translation_glossary
         WHERE account_id=$1 AND state='active'
         ORDER BY created_at DESC, id DESC LIMIT $2`,
        [p.accountId, GLOSSARY_CAP])).rows;
      return { entries: rows.map((r) => shape(r)) };
    });
  }

  async function glossaryDelete(access, data) {
    const input = exact(data, ["id"]);
    check(uuidOk(input.id));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const row = await one(db,
        `UPDATE orbit_translation_glossary
         SET state='deleted', source_text=NULL,
             target_text=NULL, deleted_at=$3
         WHERE id=$1 AND account_id=$2 AND state='active'
         RETURNING id`,
        [input.id, p.accountId, new Date(nowMs())]);
      if (!row) {
        const own = await one(db,
          `SELECT id FROM orbit_translation_glossary
           WHERE id=$1 AND account_id=$2`,
          [input.id, p.accountId]);
        check(own, "unavailable");
        return { id: input.id, deleted: false };
      }
      return { id: input.id, deleted: true };
    });
  }

  async function lookup(access, data) {
    const input = exact(data,
      ["sourceLang", "targetLang", "text"]);
    check(langsOk(input.sourceLang, input.targetLang) &&
      textOk(input.text));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await lock(db, p.accountId);
      const row = await one(db,
        `SELECT target_text FROM orbit_translation_glossary
         WHERE account_id=$1 AND state='active'
           AND source_lang=$2 AND target_lang=$3
           AND lower(source_text)=lower($4)`,
        [p.accountId, input.sourceLang, input.targetLang,
          input.text]);
      return { found: !!row, method: "glossary",
        sourceLang: input.sourceLang,
        targetLang: input.targetLang, text: input.text,
        translation: row ? row.target_text : null };
    });
  }

  return { glossarySet, glossaryList, glossaryDelete,
    lookup };
}
