// B60-B X01/X02 gate evaluation, behind flags
// x01_gate / x02_gate (default OFF every mode incl.
// lab, staging synthetic-ack opt-in only, production/
// unknown forced off in flags.mjs + startup-refused in
// config.mjs). Roadmap gates: X01 after G01 covers
// F38 Mystery, F39 Favour, F43 Surprise, F44 Date
// Keeper, F45 Split, F50 Pact, F53 Draw, F54 Borrow
// (budget conflicts, circular approvals, hidden
// membership, birthdays, integer balancing, verifiable
// draw, returns, NO money movement). X02 after
// CP04-CP06 covers F46 Echo, F47 Focus, F49 Pool,
// F51 Sky, F55 Pulse (unlock after own submission,
// quiet timers, consent + upload window, manual sunset
// override, daily limits).
//
// evaluate() runs real invariant checks over the
// constituent features' tables in one room (counts and
// violation counts only, never content or other
// members' identities; account-scoped features count
// the caller's own rows only) and durably records the
// evaluation. It can NEVER report promotion-ready:
// prerequisites (G01 / CP04-CP06), P01+P02 and real
// PG/CI/device/provider evidence are not satisfiable
// from synthetic data, so promotionReady is always
// false and blockers always list them. 0/56.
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
const hashOf = (parts) => createHash("sha256")
  .update(JSON.stringify(parts)).digest("base64url");
export const X_GATE_TTL_MS = 30 * 86400_000;
export const X01_FEATURES = Object.freeze(
  ["F38", "F39", "F43", "F44", "F45", "F50", "F53", "F54"]);
export const X02_FEATURES = Object.freeze(
  ["F46", "F47", "F49", "F51", "F55"]);
// B61-B: X03 games/reveal (F56 Bluff anchor per plan),
// X04 simulated/scene, X05 consent/mesh; G01 Fair Meet
// (F31 anchor), G02 Sound Tables (F29 anchor) group
// audio-token, G03 group consent/circle. Groupings for
// non-anchor features are the analogous B61-B assignment,
// documented here, not a roadmap promotion claim.
export const X03_FEATURES = Object.freeze(
  ["F33", "F35", "F56"]);
export const X04_FEATURES = Object.freeze(
  ["F37", "F40", "F41"]);
export const X05_FEATURES = Object.freeze(["F10", "F42"]);
export const G01_FEATURES = Object.freeze(["F31"]);
export const G02_FEATURES = Object.freeze(
  ["F27", "F29", "F34"]);
export const G03_FEATURES = Object.freeze(["F36", "F48"]);
const GATES = Object.freeze({
  X01: Object.freeze({
    features: X01_FEATURES, prerequisite: "G01",
  }),
  X02: Object.freeze({
    features: X02_FEATURES, prerequisite: "CP04_CP05_CP06",
  }),
  X03: Object.freeze({
    features: X03_FEATURES, prerequisite: "X02",
  }),
  X04: Object.freeze({
    features: X04_FEATURES, prerequisite: "P05",
  }),
  X05: Object.freeze({
    features: X05_FEATURES, prerequisite: "P03",
  }),
  G01: Object.freeze({
    features: G01_FEATURES, prerequisite: "P06",
  }),
  G02: Object.freeze({
    features: G02_FEATURES, prerequisite: "P05",
  }),
  G03: Object.freeze({
    features: G03_FEATURES, prerequisite: "P06",
  }),
});
const blockersFor = (gate) => [
  `prerequisite_${GATES[gate].prerequisite}_not_evidenced`,
  "p01_identity_not_evidenced",
  "p02_mls_not_evidenced",
  "evidence_real_postgres_missing",
  "evidence_ci_missing",
  "evidence_device_missing",
  "evidence_provider_missing",
  // B65-B: security_review is a required promotion
  // evidence kind (promotion-evidence.mjs); omitting it
  // understated the blocker list. B66-B: owner_approval
  // likewise (distinct from the promotion grant below).
  "evidence_owner_approval_missing",
  "evidence_security_review_missing",
  "owner_promotion_not_granted",
];

export function xGateService(database, resolve,
    clock = Date.now) {
  // B61-A BA61-1: database.transaction was re-read per
  // op, so swapping it after wiring retargeted gate
  // evaluations (BA60-3 parity), and array/function/
  // shapeless wiring or a non-function resolve crashed
  // raw. Pin transaction exactly once (intrinsic bind);
  // shapeless wiring refuses ops pinned unavailable.
  let transactionFn = null;
  try {
    const tx = database && typeof database === "object" &&
        !Array.isArray(database) ? database.transaction : null;
    if (typeof tx === "function")
      transactionFn = Function.prototype.bind.call(tx, database);
  } catch { transactionFn = null; }
  const transact = (fn) => {
    check(transactionFn !== null, "unavailable");
    return transactionFn(fn);
  };
  const nowMs = () => {
    let now;
    try { now = clock(); } catch { now = NaN; }
    check(Number.isFinite(now) && Math.abs(now) <= 8.64e15 &&
      new Date(now).getUTCFullYear() >= 1000 &&
      new Date(now + X_GATE_TTL_MS)
        .getUTCFullYear() <= 9999, "unavailable");
    return now;
  };
  const resolveSnap = async (db, access) => {
    check(typeof resolve === "function", "sign_in");
    const raw = await resolve(db, access);
    let accountId, deviceId;
    try {
      // B61-A: an array/function resolve result carrying
      // the ids was accepted as a session principal.
      if (raw && typeof raw === "object" &&
          !Array.isArray(raw)) {
        accountId = raw.accountId; deviceId = raw.deviceId;
      }
    } catch { accountId = null; deviceId = null; }
    check(uuidOk(accountId) && uuidOk(deviceId), "sign_in");
    return { accountId, deviceId };
  };
  const exact = (data, keys) => snap(() => {
    check(data && typeof data === "object" &&
      !Array.isArray(data));
    // B61-A: symbol-keyed extras rode along unseen.
    check(Object.getOwnPropertySymbols(data).length === 0);
    check(Object.keys(data).length === keys.length &&
      keys.every((k) => Object.hasOwn(data, k)));
    return Object.fromEntries(keys.map((k) => [k, data[k]]));
  });
  // Lock order: resolve -> 156 account -> 156 room.
  const locks = async (db, p, room) => {
    await db.query(
      "SELECT pg_advisory_xact_lock(246187156, hashtext($1))",
      [`a:${p.accountId}`]);
    await db.query(
      "SELECT pg_advisory_xact_lock(246187156, hashtext($1))",
      [`r:${room}`]);
  };
  const members = async (db, p, room) => {
    const r = await one(db,
      `SELECT id FROM orbit_rooms
       WHERE id=$1 AND kind='group' AND NOT closed`, [room]);
    check(r, "unavailable");
    const m = await one(db,
      `SELECT account_id FROM orbit_members
       WHERE room_id=$1 AND account_id=$2 AND active`,
      [room, p.accountId]);
    check(m, "unavailable");
  };
  const count = async (db, sql, params) =>
    Number((await one(db, sql, params)).n);

  // Each check: violation count + observed count only.
  async function x01Checks(db, room, accountId) {
    const checks = [];
    const add = (id, feature, violations, observed) =>
      checks.push({ id, feature,
        status: violations === 0 ? "pass" : "fail",
        violations, observed });
    // No money movement: no money/payment/deposit/points
    // column may exist on the X01 social tables at all.
    // B75-C: introspect current_schema(), never hardcoded
    // 'public' -- postgres({schema}) + migrate() put the
    // tables in the configured/disposable schema, so the
    // public arm counted 0 on real PG (b62 BA62-5 failed
    // there while embedded public passed). lower() so a
    // quoted mixed-case column cannot evade the match.
    add("no_money_columns", "F45",
      await count(db,
        `SELECT count(*)::int AS n
         FROM information_schema.columns
         WHERE table_schema=current_schema() AND table_name IN
           ('orbit_favour_requests','orbit_split_ledgers',
            'orbit_split_shares','orbit_borrow_listings',
            'orbit_pact_sessions')
           AND (lower(column_name) LIKE '%money%'
             OR lower(column_name) LIKE '%payment%'
             OR lower(column_name) LIKE '%deposit%'
             OR lower(column_name) LIKE '%points%')`, []),
      X01_FEATURES.length);
    // F38 mystery: terminal consistency in this room.
    add("mystery_terminal_consistency", "F38",
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_mystery_sessions
         WHERE room_id=$1 AND
           (state='open') <> (terminal_at IS NULL)`, [room]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_mystery_sessions
         WHERE room_id=$1 AND state='open'`, [room]));
    // F39 favour: circular approvals are detected, and a
    // done favour always has a distinct helper.
    const edges = (await db.query(
      `SELECT requester, helper FROM orbit_favour_requests
       WHERE room_id=$1 AND state='done'
         AND helper IS NOT NULL`, [room])).rows;
    const selfDone = edges.filter(
      (e) => e.requester === e.helper).length;
    const graph = new Map();
    for (const e of edges) {
      if (!graph.has(e.helper)) graph.set(e.helper, []);
      graph.get(e.helper).push(e.requester);
    }
    let cycles = 0;
    const seen = new Set(), stack = new Set();
    // B61-A BA61-2: the recursive DFS overflowed the
    // call stack (raw RangeError) on a long done-favour
    // chain instead of evaluating. Iterative DFS with
    // the same seen/stack cycle counting.
    for (const start of graph.keys()) {
      if (seen.has(start)) continue;
      const work = [[start, 0]];
      seen.add(start); stack.add(start);
      while (work.length) {
        const frame = work[work.length - 1];
        const nexts = graph.get(frame[0]) ?? [];
        if (frame[1] >= nexts.length) {
          stack.delete(frame[0]); work.pop(); continue;
        }
        const next = nexts[frame[1]++];
        if (stack.has(next)) { cycles++; continue; }
        if (seen.has(next)) continue;
        seen.add(next); stack.add(next);
        work.push([next, 0]);
      }
    }
    add("favour_circular_approval_detection", "F39",
      selfDone, cycles);
    // F43 surprise: a revealed session had >=1 accepted
    // invite (declined/pending are never the reveal set).
    add("surprise_reveal_requires_accepted", "F43",
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_surprise_sessions s
         WHERE s.room_id=$1 AND s.state='revealed'
           AND NOT EXISTS (SELECT 1
             FROM orbit_surprise_invites i
             WHERE i.session_id=s.id
               AND i.state='accepted')`, [room]),
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_surprise_sessions
         WHERE room_id=$1 AND state='open'`, [room]));
    // F44 date keeper (own rows only): room-visible dates
    // name at least one room; reminder jobs only for
    // accounts with a reminder opt-in.
    add("date_visibility_and_reminder_optin", "F44",
      await count(db,
        `SELECT
          (SELECT count(*) FROM orbit_dates d
            WHERE d.owner=$1 AND d.visibility='rooms'
              AND NOT EXISTS (SELECT 1
                FROM orbit_date_rooms r
                WHERE r.date_id=d.id))
          + (SELECT count(*) FROM orbit_date_reminder_jobs j
              JOIN orbit_dates d ON d.id=j.date_id
              WHERE d.owner=$1 AND NOT EXISTS (SELECT 1
                FROM orbit_date_remind_optins o
                WHERE o.date_id=j.date_id
                  AND o.account_id=j.account_id))
          AS n`, [accountId]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_dates
         WHERE owner=$1`, [accountId]));
    // F45 split: settled ledgers balance EXACTLY in
    // integer minor units.
    add("split_integer_exact_balance", "F45",
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_split_ledgers l
         WHERE l.room_id=$1 AND l.state='settled'
           AND l.total_minor <> COALESCE((SELECT
             sum(share_minor) FROM orbit_split_shares s
             WHERE s.split_id=l.id), 0)`, [room]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_split_ledgers
         WHERE room_id=$1 AND state='settled'`, [room]));
    // F50 pact: active pledges never exceed the budget.
    add("pact_budget_conflicts", "F50",
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_pact_sessions s
         WHERE s.room_id=$1 AND s.budget_minutes <
           COALESCE((SELECT sum(pledge_minutes)
             FROM orbit_pact_participants p
             WHERE p.session_id=s.id
               AND p.state='active'), 0)`, [room]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_pact_sessions
         WHERE room_id=$1 AND state='open'`, [room]));
    // F53 draw: revealed draws carry winner + transcript.
    add("draw_verifiable_transcript", "F53",
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_draw_sessions
         WHERE room_id=$1 AND state='revealed'
           AND (winner IS NULL OR transcript_hash IS NULL)`,
        [room]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_draw_sessions
         WHERE room_id=$1 AND state='revealed'`, [room]));
    // F54 borrow: closed listings had a borrower (the
    // two-step return/confirm cannot close unclaimed).
    add("borrow_return_states", "F54",
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_borrow_listings
         WHERE room_id=$1 AND state='closed'
           AND borrower IS NULL`, [room]),
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_borrow_listings
         WHERE room_id=$1
           AND state IN ('listed','claimed','returned')`,
        [room]));
    return checks;
  }

  async function x02Checks(db, room, accountId, now) {
    const checks = [];
    const add = (id, feature, violations, observed) =>
      checks.push({ id, feature,
        status: violations === 0 ? "pass" : "fail",
        violations, observed });
    // F46 echo: deleted answers hold no answer text
    // (unlock-after-own-submission is the read path;
    // deletion must not retain the body).
    add("echo_deleted_answers_cleared", "F46",
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_echo_answers
         WHERE room_id=$1 AND deleted_at IS NOT NULL
           AND answer IS NOT NULL`, [room]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_echo_answers
         WHERE room_id=$1 AND deleted_at IS NULL`, [room]));
    // F47 focus (own rows): quiet timers are coherent
    // (end after start, duration matches minutes).
    add("focus_quiet_timers", "F47",
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_focus_sessions
         WHERE account_id=$1 AND (ends_at <= started_at
           OR ended_at < started_at
           OR extract(epoch FROM (ends_at - started_at))
              <> minutes * 60)`, [accountId]),
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_focus_sessions
         WHERE account_id=$1 AND ended_at IS NULL
           AND ends_at > $2`,
        [accountId, new Date(now)]));
    // F49 pool: submissions only with consent and inside
    // the upload window; references only (no bytes col).
    add("pool_consent_and_window", "F49",
      await count(db,
        `SELECT count(*)::int AS n
         FROM orbit_pool_submissions sub
         JOIN orbit_pool_sessions s
           ON s.id=sub.session_id
         LEFT JOIN orbit_pool_participants p
           ON p.session_id=sub.session_id
          AND p.account_id=sub.account_id
         WHERE s.room_id=$1 AND (p.account_id IS NULL
           OR p.consent IS NOT TRUE
           OR sub.created_at < s.created_at
           OR sub.created_at > s.window_ends_at)`, [room]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_pool_sessions
         WHERE room_id=$1 AND state='open'`, [room]));
    // F51 sky (own row): manual override stays bounded.
    add("sky_manual_override_bounded", "F51",
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_sky_prefs
         WHERE account_id=$1 AND override_minutes
           NOT BETWEEN -120 AND 120`, [accountId]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_sky_prefs
         WHERE account_id=$1
           AND override_minutes IS NOT NULL`, [accountId]));
    // F55 pulse (own rows): daily limit of one, opt-in
    // row must exist for every pulse sent.
    add("pulse_daily_limit_and_optin", "F55",
      await count(db,
        `SELECT
          (SELECT count(*) FROM (SELECT pulse_date
             FROM orbit_pulses WHERE account_id=$1
             GROUP BY pulse_date
             HAVING count(*) > 1) dup)
          + (SELECT count(*) FROM orbit_pulses p
              WHERE p.account_id=$1 AND NOT EXISTS
                (SELECT 1 FROM orbit_pulse_optins o
                 WHERE o.account_id=p.account_id))
          AS n`, [accountId]),
      await count(db,
        `SELECT count(*)::int AS n FROM orbit_pulses
         WHERE account_id=$1`, [accountId]));
    return checks;
  }


  // B61-B checks: violation + observed counts only.
  async function extraChecks(gate, db, room, accountId) {
    const checks = [];
    const add = (id, feature, violations, observed) =>
      checks.push({ id, feature,
        status: violations === 0 ? "pass" : "fail",
        violations, observed });
    if (gate === "X03") {
      // F56 bluff: individual votes deleted at reveal;
      // no honesty/biometric column may exist.
      add("bluff_votes_deleted_at_reveal", "F56",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_bluff_votes v
           JOIN orbit_bluff_rounds r ON r.id=v.round_id
           WHERE r.room_id=$1
             AND r.state IN ('revealed','ended','expired')`,
          [room]),
        await count(db,
          `SELECT count(*)::int AS n FROM orbit_bluff_rounds
           WHERE room_id=$1 AND state='open'`, [room]));
      add("no_honesty_or_biometric_columns", "F56",
        await count(db,
          `SELECT count(*)::int AS n
           FROM information_schema.columns
           WHERE table_schema=current_schema() AND table_name IN
             ('orbit_bluff_rounds','orbit_bluff_votes',
              'orbit_fusion_sessions','orbit_fusion_samples')
             AND lower(column_name) ~ '(honest|biometric|lie_|_lie)'`, []),
        X03_FEATURES.length);
      // F35 said: quotes/guesses deleted at terminal.
      add("said_quotes_deleted_at_terminal", "F35",
        await count(db,
          `SELECT
            (SELECT count(*) FROM orbit_said_quotes q
              JOIN orbit_said_sessions s
                ON s.id=q.session_id
              WHERE s.room_id=$1 AND s.state IN
                ('finished','ended','expired'))
            + (SELECT count(*) FROM orbit_said_guesses g
                JOIN orbit_said_sessions s
                  ON s.id=g.session_id
                WHERE s.room_id=$1 AND s.state IN
                  ('finished','ended','expired'))
            AS n`, [room]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_said_sessions WHERE room_id=$1
             AND state IN ('collecting','playing')`,
          [room]));
      // F33 joke: active entries carry a consent from
      // someone other than the proposer; an entry about
      // a subject needs THAT subject's consent (B62-A
      // BA62-3: any third party satisfied the check).
      add("joke_active_requires_other_consent", "F33",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_joke_entries e
           WHERE e.room_id=$1 AND e.state='active'
             AND NOT EXISTS (SELECT 1
               FROM orbit_joke_consents c
               WHERE c.entry_id=e.id
                 AND c.account_id <> e.proposer
                 AND (e.subject IS NULL
                   OR c.account_id = e.subject))`, [room]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_joke_entries
           WHERE room_id=$1 AND state='active'`, [room]));
    } else if (gate === "X04") {
      // F37 verse: acked_seq never ahead of session seq.
      add("verse_ack_not_ahead", "F37",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_verse_participants p
           JOIN orbit_verse_sessions s
             ON s.id=p.session_id
           WHERE s.room_id=$1 AND p.acked_seq > s.seq`,
          [room]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_verse_sessions
           WHERE room_id=$1 AND state='open'`, [room]));
      // F40 shield: withdrawn/expired bodies nulled.
      add("shield_terminal_body_nulled", "F40",
        await count(db,
          `SELECT count(*)::int AS n FROM orbit_shield_posts
           WHERE room_id=$1
             AND state IN ('withdrawn','expired')
             AND body IS NOT NULL`, [room]),
        await count(db,
          `SELECT count(*)::int AS n FROM orbit_shield_posts
           WHERE room_id=$1 AND state='sealed'`, [room]));
      // F41 fusion: samples deleted at terminal
      // (simulated only, no retained samples).
      add("fusion_samples_deleted_at_terminal", "F41",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_fusion_samples sm
           JOIN orbit_fusion_sessions s
             ON s.id=sm.session_id
           WHERE s.room_id=$1
             AND s.state IN ('ended','expired')`, [room]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_fusion_sessions
           WHERE room_id=$1 AND state='open'`, [room]));
    } else if (gate === "X05") {
      // F10 universe (own rows): room-scoped consent
      // names at least one room; any other scope (none/
      // friends) has no consent rooms (B62-A BA62-2).
      add("universe_consent_scope_coherent", "F10",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_universe_consents c
           WHERE c.owner=$1 AND (
             (c.scope='rooms' AND NOT EXISTS (SELECT 1
                FROM orbit_universe_consent_rooms r
                WHERE r.owner=c.owner
                  AND r.source=c.source))
             OR (c.scope<>'rooms' AND EXISTS (SELECT 1
                FROM orbit_universe_consent_rooms r
                WHERE r.owner=c.owner
                  AND r.source=c.source)))`, [accountId]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_universe_consents WHERE owner=$1`,
          [accountId]));
      // F42 mesh (own rows): terminal envelopes hold no
      // payload; hops never exceed max_hops. Delivered
      // is NOT terminal (074 CHECK: payload NOT NULL
      // until ack/withdraw/expiry); B62-A BA62-2 counted
      // every legit delivery as a violation.
      add("mesh_terminal_payload_nulled", "F42",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_mesh_envelopes
           WHERE sender=$1 AND (
             (state IN ('acked','withdrawn',
                'expired') AND payload IS NOT NULL)
             OR hops > max_hops)`, [accountId]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_mesh_envelopes WHERE sender=$1
             AND state IN ('queued','claimed')`,
          [accountId]));
    } else if (gate === "G01") {
      // F31 fair meet: cancelled comparisons retain no
      // candidates/reports; no GPS/coordinate columns.
      add("fairmeet_cancel_deletes_detail", "F31",
        await count(db,
          `SELECT
            (SELECT count(*) FROM orbit_fairmeet_candidates c
              JOIN orbit_fairmeets f
                ON f.id=c.fairmeet_id
              WHERE f.room_id=$1
                AND f.cancelled_at IS NOT NULL)
            + (SELECT count(*)
                FROM orbit_fairmeet_reports r
                JOIN orbit_fairmeets f ON f.id=r.fairmeet_id
                WHERE f.room_id=$1
                  AND f.cancelled_at IS NOT NULL)
            AS n`, [room]),
        await count(db,
          `SELECT count(*)::int AS n FROM orbit_fairmeets
           WHERE room_id=$1 AND cancelled_at IS NULL`,
          [room]));
      add("fairmeet_no_location_columns", "F31",
        await count(db,
          `SELECT count(*)::int AS n
           FROM information_schema.columns
           WHERE table_schema=current_schema() AND table_name IN
             ('orbit_fairmeets',
              'orbit_fairmeet_candidates',
              'orbit_fairmeet_reports')
             AND (lower(column_name) LIKE '%lat%'
               OR lower(column_name) LIKE '%lng%'
               OR lower(column_name) LIKE '%longitude%'
               OR lower(column_name) LIKE '%gps%'
               OR lower(column_name) LIKE '%coord%'
               OR lower(column_name) LIKE '%location%'
               OR lower(column_name) LIKE '%geo%')`, []),
        G01_FEATURES.length);
    } else if (gate === "G02") {
      // F29 sound tables: notes only by active table
      // participants; closed tables hold no notes.
      add("sound_notes_active_participants_only", "F29",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_table_notes n
           JOIN orbit_sound_tables tb ON tb.id=n.table_id
           WHERE tb.room_id=$1 AND (
             tb.state <> 'open' OR NOT EXISTS (SELECT 1
               FROM orbit_table_participants p
               WHERE p.table_id=n.table_id
                 AND p.account_id=n.account_id
                 AND p.state='active'))`, [room]),
        await count(db,
          `SELECT count(*)::int AS n FROM orbit_sound_tables
           WHERE room_id=$1 AND state='open'`, [room]));
      // F34 mic: current holder is an active participant;
      // terminal sessions hold no holder at all (B62-A
      // BA62-4: terminate() nulls current_account, but a
      // finished session retaining an active holder
      // passed).
      add("mic_holder_is_active_participant", "F34",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_mic_sessions s
           WHERE s.room_id=$1
             AND s.current_account IS NOT NULL
             AND (s.state IN ('finished','expired')
               OR NOT EXISTS (SELECT 1
                 FROM orbit_mic_participants p
                 WHERE p.session_id=s.id
                   AND p.account_id=s.current_account
                   AND p.state='active'))`, [room]),
        await count(db,
          `SELECT count(*)::int AS n FROM orbit_mic_sessions
           WHERE room_id=$1 AND state='live'`, [room]));
      // F27 minute: <=4 active clips; withdrawn nulled;
      // terminal sessions retain no clip token (B62-A
      // BA62-4: terminate() nulls every token, but an
      // active clip's token in a finished session
      // passed).
      add("minute_clip_cap_and_withdrawal", "F27",
        await count(db,
          `SELECT
            (SELECT count(*) FROM (
               SELECT c.session_id
               FROM orbit_minute_clips c
               JOIN orbit_minute_sessions s
                 ON s.id=c.session_id
               WHERE s.room_id=$1 AND c.state='active'
               GROUP BY c.session_id
               HAVING count(*) > 4) over_cap)
            + (SELECT count(*) FROM orbit_minute_clips c
                JOIN orbit_minute_sessions s
                  ON s.id=c.session_id
                WHERE s.room_id=$1
                  AND c.token IS NOT NULL
                  AND (c.state='withdrawn'
                    OR s.state IN
                      ('finished','ended','expired')))
            AS n`, [room]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_minute_sessions WHERE room_id=$1
             AND state IN ('lobby','live')`, [room]));
    } else if (gate === "G03") {
      // F48 shot: offered refs only from consenting
      // active participants in an open session;
      // terminate() deletes every photo, so any photo
      // row in an ended/expired session is retention
      // (B62-A BA62-5: consent alone satisfied it).
      add("shot_refs_require_consent", "F48",
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_shot_photos ph
           JOIN orbit_shot_sessions s
             ON s.id=ph.session_id
           WHERE s.room_id=$1 AND (
             s.state IN ('ended','expired')
             OR (ph.state='offered'
               AND NOT EXISTS (SELECT 1
                 FROM orbit_shot_participants p
                 WHERE p.session_id=ph.session_id
                   AND p.account_id=ph.account_id
                   AND p.state='active'
                   AND p.consent IS TRUE)))`, [room]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_shot_sessions
           WHERE room_id=$1 AND state='open'`, [room]));
      // F36 circle (own memberships): check-ins only by
      // active members; no location columns exist.
      add("circle_checkins_active_members_only", "F36",
        await count(db,
          `SELECT
            (SELECT count(*) FROM orbit_circle_checkins c
              WHERE c.account_id=$1 AND NOT EXISTS
                (SELECT 1 FROM orbit_circle_members m
                 WHERE m.circle_id=c.circle_id
                   AND m.account_id=c.account_id
                   AND m.state='active'))
            + (SELECT count(*)
                FROM information_schema.columns
                WHERE table_schema=current_schema()
                  AND table_name IN ('orbit_circles',
                    'orbit_circle_members',
                    'orbit_circle_checkins')
                  AND (lower(column_name) LIKE '%lat%'
                    OR lower(column_name) LIKE '%lng%'
                    OR lower(column_name) LIKE '%longitude%'
                    OR lower(column_name) LIKE '%gps%'
                    OR lower(column_name) LIKE '%coord%'
                    OR lower(column_name) LIKE '%location%'
                    OR lower(column_name) LIKE '%geo%'))
            AS n`, [accountId]),
        await count(db,
          `SELECT count(*)::int AS n
           FROM orbit_circle_members
           WHERE account_id=$1 AND state='active'`,
          [accountId]));
    }
    return checks;
  }

  const shape = (row, duplicate) => ({
    id: row.id, gate: row.gate, room: row.room_id,
    features: [...GATES[row.gate].features],
    prerequisite: GATES[row.gate].prerequisite,
    verdict: row.verdict,
    promotionReady: false,
    blockers: blockersFor(row.gate),
    checks: JSON.parse(row.checks_json),
    violationCount: row.violation_count,
    evaluatedAt: new Date(row.created_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    ...(duplicate === undefined ? {} : { duplicate }),
  });

  async function evaluate(gate, access, data) {
    const input = exact(data, ["room", "clientId"]);
    check(uuidOk(input.room) && uuidOk(input.clientId));
    const payloadHash = hashOf([gate, input.room]);
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      let prior = await one(db,
        `SELECT * FROM orbit_x_gate_evaluations
         WHERE account_id=$1 AND gate=$2 AND client_id=$3
         FOR UPDATE`, [p.accountId, gate, input.clientId]);
      // B61-A BA61-2: an expired evaluation replayed by
      // clientId returned the stale verdict as duplicate
      // forever (state already hides expired rows, and
      // cleanup may not have reaped it). Expired rows are
      // replaced by a fresh evaluation under the locks.
      if (prior &&
          +new Date(prior.expires_at) <= now) {
        await db.query(
          "DELETE FROM orbit_x_gate_evaluations WHERE id=$1",
          [prior.id]);
        prior = null;
      }
      if (prior) {
        check(prior.payload_hash === payloadHash,
          "id_conflict");
        return shape(prior, true);
      }
      const checks = gate === "X01"
        ? await x01Checks(db, input.room, p.accountId)
        : gate === "X02"
          ? await x02Checks(db, input.room, p.accountId, now)
          : await extraChecks(gate, db, input.room,
              p.accountId);
      const violations = checks.reduce(
        (sum, c) => sum + c.violations, 0);
      const verdict = violations > 0
        ? "synthetic_failed"
        : "synthetic_pass_promotion_blocked";
      const row = await one(db,
        `INSERT INTO orbit_x_gate_evaluations
           (id, gate, room_id, account_id, client_id,
            payload_hash, verdict, violation_count,
            checks_json, created_at, expires_at)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         RETURNING *`,
        [randomUUID(), gate, input.room, p.accountId,
          input.clientId, payloadHash, verdict, violations,
          JSON.stringify(checks), new Date(now),
          new Date(now + X_GATE_TTL_MS)]);
      return shape(row, false);
    });
  }

  async function state(gate, access, data) {
    const input = exact(data, ["room"]);
    check(uuidOk(input.room));
    return transact(async (db) => {
      const p = await resolveSnap(db, access);
      await locks(db, p, input.room);
      await members(db, p, input.room);
      const now = nowMs();
      // B63-A BA63-4: state returned the latest evaluation
      // by ANY member, handing the evaluator's
      // account-scoped own-row counts to every other
      // member (header: own rows only). Own latest only.
      const row = await one(db,
        `SELECT * FROM orbit_x_gate_evaluations
         WHERE gate=$1 AND room_id=$2 AND account_id=$3
           AND expires_at > $4
         ORDER BY created_at DESC, id DESC LIMIT 1`,
        [gate, input.room, p.accountId, new Date(now)]);
      return {
        gate, room: input.room,
        features: [...GATES[gate].features],
        prerequisite: GATES[gate].prerequisite,
        promotionReady: false,
        blockers: blockersFor(gate),
        latest: row ? shape(row) : null,
      };
    });
  }

  return {
    x01Evaluate: (access, data) =>
      evaluate("X01", access, data),
    x01State: (access, data) => state("X01", access, data),
    x02Evaluate: (access, data) =>
      evaluate("X02", access, data),
    x02State: (access, data) => state("X02", access, data),
    x03Evaluate: (access, data) =>
      evaluate("X03", access, data),
    x03State: (access, data) => state("X03", access, data),
    x04Evaluate: (access, data) =>
      evaluate("X04", access, data),
    x04State: (access, data) => state("X04", access, data),
    x05Evaluate: (access, data) =>
      evaluate("X05", access, data),
    x05State: (access, data) => state("X05", access, data),
    g01Evaluate: (access, data) =>
      evaluate("G01", access, data),
    g01State: (access, data) => state("G01", access, data),
    g02Evaluate: (access, data) =>
      evaluate("G02", access, data),
    g02State: (access, data) => state("G02", access, data),
    g03Evaluate: (access, data) =>
      evaluate("G03", access, data),
    g03State: (access, data) => state("G03", access, data),
  };
}
