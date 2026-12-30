# P49–P52 — device-budget logic

Base `4f4f4c03`. apps/mobile only, flags off, no fake
claims. No device/battery/storage outcome claimed.

- **P49 notification coalescing**
  (`lib/core/production_p49.dart`): per-room window collapses
  repeats into a count; room id and count only, no content.
- **P50 background sync budget** — max 6 runs/hour, minimum
  gap, relaxed only while charging on unmetered, cap kept.
- **P51 storage cleanup planner** — oldest-first eviction
  to budget, pinned entries never evicted, reports when
  pinned alone exceed budget.
- **P52 announcement queue** — polite order with duplicate
  collapse, assertive jumps ahead but rate-limited, bounded.

Limits: on-device behaviour unmeasured. Push only on
signal after re-verifying head.
