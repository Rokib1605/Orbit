# ORBIT Android QA — Bug Report

Date: 2026-12-16
Target: `apps/mobile` on `codex/android-preview`
@ `5b4c9ab8f0710bdda537b7444454f65133555ddf` (PR #4)

Summary: **no Critical or High defects found.** Three Medium/Low
defects confirmed by failing repro tests (kept in the suite as
skipped tests so they cannot be forgotten), plus two Low issues.
Everything else in the coverage matrix passed (63 tests).

Repro tests live in `tests/store_qa_test.dart`. To see a defect fail,
remove its `skip:` argument and run `qa/android/run_qa.sh`.

---

## QA-BUG-01 — No duplicate-send protection in the store

- **Severity:** Medium
- **Area:** duplicate message prevention
- **Evidence:** repro test "same send invoked twice creates one
  message" fails when unskipped (verified 2026-12-16): two identical
  `send()` calls create two messages with distinct ids.
- **Current user impact:** none observed in the preview UI — the
  composer clears the field synchronously, and a headless double-tap
  test sends exactly once.
- **Why it matters:** there is no client-generated idempotency key.
  The moment sending gains a retry path (network send in CP02,
  accessibility double-fire, queued offline send), a retry will
  duplicate the message. Fixing it now is a small store change;
  fixing it after sync exists is a protocol change.
- **Suggested fix:** accept an optional client message id in
  `send()` and ignore a second send with an id already present.

## QA-BUG-02 — Corrupt direct room crashes the inbox (crash loop)

- **Severity:** Medium
- **Area:** reliability / persisted-state robustness
- **Repro:** persisted state containing a direct room (empty name)
  whose members are only `["rokib"]`. On load, `canSee()` calls
  `peer()`, whose `firstWhere(id != me)` throws `StateError`,
  crashing inbox rendering.
- **Evidence:** repro test "direct room with only myself does not
  crash the inbox" fails when unskipped (verified 2026-12-16).
- **Reachability:** not producible through the current UI. It needs
  corrupt, hand-edited or future-migrated local data.
- **Why it matters:** the bad state is persisted, so the app would
  crash on every launch until app data is cleared — a crash loop
  with total local data loss as the only recovery. The store already
  falls back to seed on undecodable JSON; semantically invalid (but
  decodable) state should get the same treatment or be sanitised.
- **Suggested fix:** validate rooms on load (direct rooms need
  exactly one other known member) or make `peer()`/`canSee()`
  null-safe.

## QA-BUG-03 — Negative persisted read count crashes `unread()`

- **Severity:** Low
- **Area:** reliability / persisted-state robustness
- **Repro:** persisted `read` map with a negative value
  (e.g. `"rokib:friday": -3`). `unread()` calls
  `Iterable.skip(-3)`, which throws `RangeError`.
- **Evidence:** repro test "negative read count does not crash
  unread()" fails when unskipped (verified 2026-12-16).
- **Reachability:** same class as QA-BUG-02 — corrupt/migrated data
  only. Fix together with QA-BUG-02 by clamping read counts to
  `[0, messages.length]` on load.

## QA-BUG-04 — Every change re-encodes and rewrites the whole state

- **Severity:** Low (preview scale) — revisit before real histories
- **Area:** performance / local storage
- **Evidence:** measured headless (see `PERFORMANCE_REPORT.md`):
  at 10,000 messages, `encode()` takes ~25 ms and produces a
  ~1.6 MB JSON string; `flush()` runs it on every mutation (send,
  react, RSVP, mark-read…) and writes the full string to
  SharedPreferences. Typing is debounced 220 ms, then pays the same
  cost. On a low-end phone this is main-isolate work per action and
  will grow linearly with history.
- **Suggested fix:** incremental persistence (per-room or append-only
  message store) before message counts grow beyond preview scale;
  at minimum, move encode off the critical path and skip writes
  when nothing changed.

## QA-BUG-05 — First launch shows unread badges for sample history

- **Severity:** Low
- **Area:** UX
- **Evidence:** fresh store, headless render: Friday Adda badge "4",
  direct chats "1" each. Read counts start empty, so all seeded
  history counts as unread.
- **Impact:** a new user sees 8 unread messages they never received.
  For a friends-first app whose pitch is calm, first-run badges
  should probably start at zero (seed read counts at fixture load),
  or the samples should be framed as a tour.

---

## Verified not-bugs (checked because they looked risky)

- Double-tap on Send: sends once (field cleared synchronously).
- Group creation with duplicate/self/blocked/non-contact members:
  all rejected; members are a `Set`, so duplicates cannot occur.
- Search does not leak blocked direct-chat content.
- Non-members cannot read/send/react/save/edit/delete in rooms they
  are not part of, direct or group.
- Blocked users cannot be re-requested; blocking clears the
  blocker's draft and hides the direct chat for both sides while
  shared groups keep working.
- Message ids do not collide across restarts (`next` is persisted).
- Corrupt (undecodable) saved JSON falls back to seed with a visible
  "Storage error · Changes may be lost" banner, and a later
  successful save clears the failure state.
