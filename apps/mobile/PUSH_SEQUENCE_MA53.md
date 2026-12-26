# Push sequence — MA50–MA52+poll (with MA53 fixes), then MA53–MA55

Docs only. Local tree, **not landed, no push made by this note**.
Branch for both commits: `muse/adda-android-ci-fix`.
No rebase, no merge to main, no force-push. Flags stay off; no
live-backend / device / APK / CI claim is made here.

## Exact sequence

1. Verify the remote head of `muse/adda-android-ci-fix` is still
   `1e1af8bd` before starting. If it has moved, stop and re-derive
   the manifests against the new head — do not rebase this batch
   onto it silently.
2. **Commit 1** — apply exactly the 24 paths in
   `~/workspace/ma50-52-paths.bin` (null-separated manifest) onto
   `1e1af8bd`, nothing else. Commit, run the verification below,
   push to `muse/adda-android-ci-fix`.
3. **Commit 2** — on top of commit 1, same branch, **no rebase**,
   apply exactly the 6 paths in `~/workspace/ma53-55-paths.bin`
   (the original 5 plus this file). Commit, verify, push.
4. After each push, verify the push actually landed (remote head
   moved to the new commit) before reporting it. An approval card
   alone is not proof.

Commit-1 tree = remote `1e1af8bd` + the 24 manifest files, with
every other path byte-identical to remote. In particular the
remote `lib/core/two_phone_runbook.dart` (14-item checklist) and
remote `test/ma38_ma39_test.dart` stay in place for commit 1;
their MA54 updates arrive together in commit 2.

## Commit 1 — 24 files (`ma50-52-paths.bin`)

Docs (2):

- `apps/mobile/INTEGRATION_READINESS_MA50.md`
- `apps/mobile/MUSE2_NEXT_REPORT.md`

Lib (16):

- `apps/mobile/lib/call_screen.dart`
- `apps/mobile/lib/chrome_l10n.dart`
- `apps/mobile/lib/core/mls.dart`
- `apps/mobile/lib/core/performance.dart`
- `apps/mobile/lib/m04/account.dart`
- `apps/mobile/lib/m04/call_signalling.dart`
- `apps/mobile/lib/m04/calls.dart`
- `apps/mobile/lib/m04/history_backend.dart`
- `apps/mobile/lib/m04/media.dart`
- `apps/mobile/lib/m04/meetup_backend.dart`
- `apps/mobile/lib/m04/poll_backend.dart`
- `apps/mobile/lib/main.dart`
- `apps/mobile/lib/network_lab.dart`
- `apps/mobile/lib/network_ui.dart`
- `apps/mobile/lib/store.dart`
- `apps/mobile/lib/thread.dart`

Tests (6):

- `apps/mobile/test/m04_ma03_account_test.dart`
- `apps/mobile/test/ma41_adversarial_test.dart`
- `apps/mobile/test/ma51_poll_test.dart`
- `apps/mobile/test/ma51_rev04_test.dart`
- `apps/mobile/test/ma52_perf_bangla_test.dart`
- `apps/mobile/test/ma53_adversarial_test.dart`

**MA53 is inside commit 1, not commit 2.** The MA53 adversarial
fixes were made inside these pending-batch files, and the new
`test/ma53_adversarial_test.dart` (36 tests) is in this manifest.
So commit 1 is standalone: it does not ship the MA50–MA52+poll
code without its MA53 hardening, and it does not depend on any
commit-2 file to compile or pass. Do not move the MA53 test to
commit 2 — that would leave commit 1's fixes unverified in-tree.

## Commit 2 — 6 files (`ma53-55-paths.bin`)

- `apps/mobile/TWO_PHONE_RUNBOOK.md` (MA54)
- `apps/mobile/lib/core/two_phone_runbook.dart` (MA54, checklist
  14 → 20 items)
- `apps/mobile/test/ma38_ma39_test.dart` (MA54 assertions)
- `apps/mobile/ALPHA_RELEASE_NOTES_DRAFT.md` (MA55)
- `apps/mobile/MUSE2_NEXT_REPORT.md` (fuller version, see overlap)
- `apps/mobile/PUSH_SEQUENCE_MA53.md` (this file)

## Overlap

The **only** path in both manifests is
`apps/mobile/MUSE2_NEXT_REPORT.md`. Commit 2 overwrites it with
the fuller version (MA53–MA55 sections included); the final tree
must contain that fuller version. If both commits are copied from
the current local tree the second copy is identical and commit 2's
effective diff is the other 5 files — that is fine. What must not
happen: reversing the order, or ending with a report that lacks
the MA53–MA55 sections. No other file is touched twice, so there
is no other overwrite/conflict surface between the commits.

Keep `two_phone_runbook.dart` and `ma38_ma39_test.dart` paired in
commit 2: the updated test asserts the new checklist ids and
template fields, so landing the test without the runbook fails;
landing the runbook without the test passes but loses the MA54
coverage.

## Expected test counts

Current full local tree: **799 passed / 37 skipped / 0 failed**
(763 + 36 MA53, per `MUSE2_NEXT_REPORT.md`).

Delta analysis for commit 1 (by inspection, tree not modified):

- `test/ma38_ma39_test.dart` contains 9 `test(` and 0
  `testWidgets(`. The MA54 checklist assertions were added
  **inside the existing** `template is prep-only, synthetic,
  redacted` test — `containsAll` on the new ids
  (`history-hidden-stub`, `meetup-idempotent`, `poll-backend`,
  `poll-convert`, `account-purge`, `session-cap`), the new
  template fields, and `twoPhoneChecklist.length` still asserted
  as `greaterThanOrEqualTo(12)`, not `== 20`. The checklist
  growing 14 → 20 therefore adds assertions, **not test cases**.
- Commit 2 adds no test file and no new `test(` anywhere; its
  only test change is that one file.
- So the commit-2 delta to the test count is **0**, and the
  commit-1 estimate is **799 passed / 37 skipped / 0 failed** —
  the same as the full tree. Reasoning: the 763 baseline already
  included the remote 14-item runbook + remote `ma38_ma39_test`
  pair passing, and commit 1 adds exactly the 36 MA53 tests
  (35 `test(` + 1 `testWidgets(`) on top.
- This is an **estimate, not a run result**. Commit 1 has not
  been executed as a standalone tree yet.

Verification method (for whoever pushes; do it on a simulated
tree, not by mutating the working tree):

1. Create a temp worktree/clone at remote `1e1af8bd`.
2. Copy in only the 24 commit-1 manifest paths; confirm
   `git status --porcelain` / `git diff --name-only` lists
   exactly those 24 paths (no extras, no deletions).
3. Run `flutter analyze` and the full `flutter test`; expect
   analyze clean and 799 / 37 / 0. If the count differs, stop
   and explain the delta before pushing — do not adjust the
   manifest to make the number match.
4. Commit + push, verify remote head moved.
5. Apply the 6 commit-2 paths the same way, confirm the diff is
   exactly those paths (5 effective if the report copy is
   identical), re-run analyze + full test, expect the same
   799 / 37 / 0, then commit + push + verify head.

## Unfixed MA53 questions — for Muse 1

From the MA53 section of `MUSE2_NEXT_REPORT.md` ("Not fixed, for
Muse 1"). None of these block the push sequence above; each needs
a contract decision before the client can fail closed on it.
Recommended option first in each row.

| # | Question | Recommended option | Contract shape Muse 1 should publish |
|---|----------|--------------------|--------------------------------------|
| 1 | Session cap "5 per device" semantics: per device or per account? Session or refresh family? What happens to the 6th? | Cap keyed by (account, device), counting live refresh families; 6th sign-in evicts the oldest family **on that device only**; copy already says this, make the server match it. | In login + session-list results: `{sessionCap: {limit: 5, scope: "account_device", unit: "refresh_family", eviction: "oldest_first"}, evictedSessionIds: [...]}` — exact keys, evicted ids always present (possibly empty). |
| 2 | Poll convert room echo unavailable: `poll_convert` result is exactly `{poll, option, startsAt}`, so the client cannot verify the created meetup is in the poll's room. | Add the room (and meetup id) echo; client rejects on mismatch. | `poll_convert` → `{poll: {id, room, ...}, option, startsAt, meetup: {id, room, startsAt}}`, exact keys, `meetup.room == poll.room` guaranteed or the call errors. |
| 3 | Meetup `startsAt` microsecond echo: client sends ISO with microseconds and compares exact instants; a server that truncates/rounds breaks the echo check. | Canonical millisecond precision both ways: client sends ms-only, server echoes the identical string (truncate, never round). | `startsAt` is ISO-8601 UTC with exactly `.sssZ` in request and every response; echo is string-identical to the accepted request value. |
| 4 | MLS `_record` exact-shape/epoch + seen-id 10k replay window: create/commit result `{room, epoch, rosterHash, suspended}` is type-checked but unknown fields are tolerated and epoch jumps are not bounded; seen message ids clear-all at 10,000, reopening replay. | Exact-shape reject unknown fields (as `mls_state` already does); epoch must be prior + 1 (0 only on create/reset); replace clear-all with bounded FIFO/LRU eviction so the window never fully reopens. | Publish: exact key set for create/commit results; epoch transition rule (`epoch == prior + 1`, reset only at 0 with `reset: true`); message-id uniqueness scope `(room, epoch, senderDevice, seq)` and minimum server retention, so client eviction can mirror it. |
| 5 | Call signal seq gaps: gaps currently mean "seqs belonging to signals not addressed to this device" (MA36 note), so loss and privacy-filtering are indistinguishable. | Keep gaps permitted but make the cursor authoritative: never reuse a seq, strictly increasing per call, client advances to last returned seq and treats gaps as filtered, not lost. (Per-recipient contiguous seq is cleaner but a bigger server change.) | `call_signal_poll` → `{signals: [{seq, kind, payload}], nextCursor, hasMore}` exact keys; publish gap semantics explicitly: gap ⇒ not-addressed-to-you, never ⇒ dropped; `nextCursor` is the resume point even when `signals` is empty. |
| 6 | `ServerAttachment` extra fields: parse type-checks known fields but tolerates unknown ones, unlike the exact-shape parsers elsewhere. | Fail closed on unknown fields, consistent with MA53; new fields arrive via a contract bump, not silently. | Exact key set `{id, room, sizeBytes, kind, status, expiresAt?, duplicate?, sha256?}` with optionality stated per RPC (reserve/complete/list/redeem), kind/status allowlists, and a versioning rule for adding fields. |
| 7 | `totalUnread` clock-backwards: mute-expiry cache assumes the clock only moves forward; a backwards clock can serve a stale badge. | Client-side fix (monotonic guard / invalidate cache when `now` < cached instant); no server change needed. | No backend contract. Muse 1 to confirm no server field is involved; if server mute state is ever authoritative, publish `{muteUntil, serverNow}` so the client can sanity-check its clock. |
| 8 | `synchronize()` partial state: it clears rooms/plans/queues then rebuilds; a throw mid-rebuild leaves half-empty state. | Client-side: build the new projection fully, then swap atomically; keep prior state on failure. | No backend contract. Muse 1 to confirm the projection payload is all-or-nothing per sync (single response, no partial pages), shape `{rooms: [...], rev}` with rev monotonic. |
| 9 | Scheduled/pref refresh generation: async refreshes of scheduled jobs and chat prefs can land after account switch/purge or out of order (other refreshes got generation guards in MA53; these did not). | Client-side generation guard like the rest; discard results from a stale generation/account. | Publish the refresh result shapes so the guard can validate echoes: `scheduled_list` → `{account, jobs: [{id, room, sendAt, status}]}` and prefs → `{account, rev, prefs: {...}}`, exact keys, account echo mandatory. |
| 10 | Error strings not re-translated on language switch: already-shown errors stay in the old language. | Client-side: store error codes, render through l10n at display time (MA53 already bounded error strings to code shape). | Publish the stable error-code catalogue: `{code, retryable}` with codes enumerated and never reused for a different meaning; human text is client-owned per language, server sends no display strings. |

Until Muse 1 publishes these, the client keeps current
behaviour: flags off, fail-closed where MA53 already landed, and
no claim that any of the ten is handled.
