# ORBIT Android QA — Performance Report

Date: 2026-12-16
Target: `apps/mobile` on `codex/android-preview` (PR #4)
Benchmarks: `tests/perf_qa_test.dart`, run via `qa/android/run_qa.sh`

## ⚠️ Measurement limits — read first

All numbers below were measured **headlessly on a Linux host**
(Flutter 3.38.5, Dart 3.10.4, `flutter test`), not on an Android
device. No emulator (no `/dev/kvm`) or physical device was available
in the QA environment.

These results are valid for:
- comparing 1,000 vs 10,000 messages (algorithmic scaling),
- catching order-of-magnitude regressions,
- sizing local storage.

They are **not** device cold-start times, frame rates, or memory
figures, and must not be quoted as such. Device measurements are
listed in `DEVICE_TEST_CHECKLIST.md` and remain outstanding.

## Results (best of 5 reps, headless host)

| Operation | 1,000 msgs | 10,000 msgs | Scaling |
| --- | ---: | ---: | --- |
| Store load (JSON decode + build) | 3.8 ms | 21.6 ms | ~linear |
| Inbox list build | 0.5 ms | 0.8 ms | flat (6 rooms) |
| Search, hit ("needle") | 0.6 ms | 1.0 ms | mild |
| Search, miss (full scan) | 2.8 ms | 3.4 ms | mild |
| Message list for one room | 0.1 ms | 0.3 ms | linear, small |
| Unread count | 0.3 ms | 0.6 ms | linear, small |
| Send (store mutation only) | 0.1 ms | 0.3 ms | small |
| **Encode full state to JSON** | **3.1 ms** | **24.6 ms** | **linear, dominant** |
| **Encoded state size** | **161 KB** | **1.60 MB** | **linear** |

Headless UI proxies (unstable across runs; host-load dependent):
first frame 0.8–1.7 s in the test harness, 20 scroll drags through
a 10,000-message thread ≈ 0.4–1.0 s total with no layout errors,
host RSS delta ≈ 46–49 MB for the 10k store + widget tree. None of
these are device figures.

## Findings

### PERF-01 — Persistence is O(history) on every change (QA-BUG-04)
Every mutation (send, react, save, RSVP, mark-read, block…) triggers
`flush()`: encode the **entire** state (~25 ms and 1.6 MB at 10k
messages, headless) and write it to SharedPreferences. Typing pays
the same cost after each 220 ms debounce pause. On a low-end phone
the encode runs on the main isolate, so this becomes visible jank
and battery/storage wear as real histories grow.
*Recommendation:* incremental persistence before CP02 sync (per-room
records or an append-only message table). Preview scale (tens of
messages) is unaffected.

### PERF-02 — Search is a full scan, currently cheap
Search scans message text across visible rooms; a miss at 10k
messages costs ~3.4 ms headless. Fine now; an index only becomes
necessary well beyond preview scale or with many rooms.

### PERF-03 — Inbox/unread scale with rooms, not history (mostly)
Inbox build stays sub-millisecond at 10k messages with 6 rooms.
Unread counting scans a room's messages after the read index —
cheap at these sizes. With hundreds of rooms, per-room scans would
need revisiting; not a CP01 concern.

### PERF-04 — Thread scrolling structure is sound
The thread uses `ListView.builder` (visible window only), reversed
so it opens at the latest message. Headless drags through 10,000
messages produced no exceptions or overflow. Real frame times
(jank %) must be measured on a low-end device with
`flutter run --profile` + DevTools timeline.

## Local storage reliability (measured)

- Round-trip at 1,000 and 10,000 messages: draft + full history
  survive encode → save → reload, `failed == false`.
- Save failure (simulated throwing writer): `failed` banner state
  set; next successful save clears it and data is intact.
- Corrupt saved JSON: falls back to seed, banner shown, app usable.
- Semantically corrupt state (QA-BUG-02/03) can still crash — see
  `BUG_REPORT.md`.
- Storage footprint: ~160 bytes/message encoded. 10k messages ≈
  1.6 MB in SharedPreferences — workable, but SharedPreferences is
  the wrong long-term home for message history (whole-file rewrite
  per change; see PERF-01).

## Not measured (needs hardware)

- Cold/warm startup on small and low-end Android phones.
- Scroll frame rate / jank in a 10k-message thread on a low-end GPU.
- Memory (PSS) with 10k messages, background kill behaviour.
- APK size and install time (PR CI builds a debug APK; QA did not
  verify it in this environment).
- Battery impact of the persistence write pattern.
