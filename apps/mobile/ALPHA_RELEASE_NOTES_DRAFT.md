# Adda — Alpha Release Notes (DRAFT)

> **Status: DRAFT — not published.** Local document only; not pushed,
> not a store listing, not a public announcement.
> **Overall progress: 80/100.** This is an **Alpha / preview** build
> for synthetic-data testing only. It is **not** a production release.

---

## English

### What this build is

- **Alpha / preview only.** Expect incomplete features, changed
  behaviour, and data that may not be kept.
- **Synthetic data only.** Do not enter real personal information,
  real credentials, or private conversations. Test accounts and
  sample content only.
- **CI status:** CI green at commit `8ab173b1`, with the
  `ORBIT-Alpha-USB` artifact (digest `fabcb74f`). Emulator checks:
  **1 passed / 1 failed** — the failing emulator check is not yet
  resolved, so this build is not fully emulator-verified.
- **No signed production APK.** There is no production-signed,
  store-ready Android package. Any APK from this stage is an
  unsigned/debug-style Alpha artifact for controlled testing.
- **Privacy policy is a draft and unpublished**
  (`PRIVACY_DRAFT.md`). Nothing in it is a published commitment yet.
- **Two-phone acceptance is still pending.** Real two-device
  acceptance testing by the owner has not been completed; a
  synthetic two-phone runbook exists (MA39) but a runbook is not
  acceptance.

### What is in this Alpha (MA33–MA49, flags off)

Unreviewed features ship **switched off by default** (prototype
flags off; production-forced off). The work below is implemented
and tested with fake transports / synthetic data unless stated
otherwise — "implemented" does not mean live-verified against a
production backend, and flag-off features are not visible to a
normal Alpha user.

- **MA33 — CI root-cause work** (Android-side CI fix; the CI/APK
  pipeline itself is owned outside `apps/mobile`). No dedicated
  MA33 section exists in `MUSE2_NEXT_REPORT.md`; it is referenced
  there only in passing.
- **MA34 — Meetup backend wiring:** meetup list/create/RSVP/cancel
  adapters with strict validation, honest failure states, drafts
  kept on failed create. Flag off.
- **MA35 — History backward pagination:** load older messages by
  cursor, stopping at the join floor; deleted messages are never
  resurrected by older pages; redacted (`hidden`) entries render
  as placeholders, never as content. Flag off.
- **MA36 — Contract-shape audit/fixes:** device rename/revoke,
  call-signal polling cursor, attachment redeem shape, central
  prototype-flag resolver (lab/staging opt-in, production forced
  off), MLS welcome dedupe, rate-limit backoff. Keystore
  proof-of-possession was **proposed on paper only** — not
  implemented.
- **MA37 — Exact-shape parsers, push adapter, MLS-suspended UX:**
  meetup/history responses validated field-for-field (anything
  unexpected fails closed); push register/unregister adapter with
  explicit "registered, no dispatch" state; sending-paused banner
  that keeps your draft and never claims delivery. Flags off.
- **MA38 — REV-03 / core-gate adaptation:** full feature-flag
  mirror; while the core gate is on, messaging is clearly labelled
  preview/synthetic and not end-to-end encrypted, and rooms,
  drafts and the outbox are preserved rather than forgotten.
- **MA39 — Synthetic two-phone runbook** (prep only, not
  acceptance): checklist and redacted results template.
- **MA40 — Comfort UX pass:** screen-reader announcements,
  reduced-motion support, large-text fixes at small screen sizes,
  Bangla search/composer keys, Bangla locale delegates.
- **MA41 — Adversarial self-review:** auth, purge, logging and
  parser hardening — stricter bounds on server data, secret
  redaction in diagnostics, server error codes no longer echoed
  verbatim.
- **MA42 — Offline resilience:** outbox retry with backoff and
  jitter, send timeout, sync merge fixes, restart dedupe, bounded
  drafts. Queued/failed is labelled honestly; "accepted" is never
  shown as "delivered" without a server signal.
- **MA43 — Release-readiness audit (docs only, no claim):**
  `RELEASE_READINESS_MA43.md` + `PRIVACY_DRAFT.md`. No gate was
  flipped by this audit.
- **MA44 — Emulator classification + parser-bound alignment:**
  emulator harness classified as workflow-side (outside
  `apps/mobile`); client parser bounds aligned to the published
  contract; per-draft cap of 4,000 characters, never silently
  truncated.
- **MA45 — Purge-by-default:** switching accounts, signing out, or
  revoking a device purges the other accounts' local data
  (rooms, drafts, outbox, diagnostics) instead of retaining it.
- **MA46 — Deletion/export preview + push lifecycle:** export is a
  counts-only preview summary (no file, no server export);
  account deletion is **not available yet** and the dialog says
  so; local purge is not server erasure. Push tokens are never
  persisted on the client and are hash-only on the server side;
  no dispatch.
- **MA47 — Integration-readiness audit** vs codex `b6af4c5e`
  (docs only): no mobile-file conflicts found at that point.
- **MA48 — Entry-level performance:** inbox/message projection
  caching, sync notification coalescing. No FPS or device claim.
- **MA49 — Bangla/accessibility deep pass:** Bangla chrome across
  main screens, Bangla digits in dates/numbers, ≥48dp touch
  targets, large-text overflow fixes. English unchanged. Some
  screens (thread chrome at that point, onboarding/auth body,
  network lab) remained for later passes.

### Implemented locally, NOT landed (MA50–MA52 + poll)

The following exist **locally only and have not landed** in the
build referenced above. They must not be described as shipped:

- **MA50** — Rebase/integration proof vs codex `8ab173b1` (REV-04)
  (docs only).
- **MA51** — REV-04 client shapes, fail-closed, flags off: hidden
  message stubs, idempotent meetup create, MLS state parsing,
  call signal shapes, attachment list cursor — **plus poll
  create/vote/close/get and poll-to-meetup convert adapters**
  (flag `b05` default off, no UI wired, plaintext preview, never
  E2EE). Poll shapes came from a project-head message; the
  contract-docs delta check is still pending.
- **MA52** — Performance/Bangla remainders: concurrent startup
  loads, gentler polling, Bangla thread/network-lab chrome and
  bubble clock digits.

Local test state for that batch (not a CI claim): 763 passed /
37 skipped / 0 failed on the exact local tree.

### What is gated / not working yet

None of the following may be claimed as working in this Alpha:

- **Verified identity provider (IdP)** — no verified identity /
  production sign-in.
- **Reviewed MLS / end-to-end encryption (E2EE)** — messaging in
  this Alpha is preview/synthetic and **not E2EE**. Do not treat
  any message here as private.
- **Media bytes / object store** — attachment metadata shapes
  exist; actual media upload/download bytes do not.
- **Call media / TURN** — call signalling shapes exist; real call
  audio/video media and TURN relay do not.
- **Push dispatch** — registration adapter exists (flag off,
  hash-only token storage); no notification is actually sent by
  any provider.
- **Android Keystore** — no production Keystore-backed device
  proof; interface proposal only.
- **Account deletion / data export contract** — no server
  deletion or export operation; preview-only UI that deletes and
  exports nothing on the server.
- **Two-phone acceptance** — pending (see above).
- **Signed production APK / store release** — none.
- **Published privacy policy** — draft only, unpublished.

### Known limits for testers

- Use synthetic data only; assume anything entered can be seen,
  lost, or wiped by purge-on-switch/sign-out.
- Flag-off features (meetups/history backend paths, push, MLS,
  polls) will not appear or will show honest "off / not available
  yet" states. That is intended, not a bug.
- Emulator verification is partial (1 pass / 1 fail at
  `8ab173b1`); on-device behaviour beyond that is unverified.
- Overall progress is **80/100**: the remaining 20 is the gated
  list above plus landing MA50–MA52/poll, emulator resolution,
  and two-phone acceptance.

---

## বাংলা

### এই বিল্ডটি কী

- **শুধুমাত্র Alpha / preview।** অসম্পূর্ণ ফিচার, আচরণের পরিবর্তন
  এবং ডেটা সংরক্ষিত না-ও থাকতে পারে — এগুলো প্রত্যাশিত।
- **শুধুমাত্র synthetic (কৃত্রিম/পরীক্ষামূলক) ডেটা।** আসল ব্যক্তিগত
  তথ্য, আসল পাসওয়ার্ড/credential বা ব্যক্তিগত কথোপকথন দেবেন না।
  শুধু টেস্ট অ্যাকাউন্ট ও নমুনা কনটেন্ট ব্যবহার করুন।
- **CI অবস্থা:** `8ab173b1` কমিটে CI green, `ORBIT-Alpha-USB`
  artifact-সহ (digest `fabcb74f`)। Emulator চেক: **১টি pass /
  ১টি fail** — ব্যর্থ emulator চেকটি এখনো সমাধান হয়নি, তাই এই
  বিল্ড সম্পূর্ণ emulator-verified নয়।
- **Signed production APK নেই।** Production-signed, store-এর জন্য
  প্রস্তুত কোনো Android প্যাকেজ নেই। এই পর্যায়ের যেকোনো APK
  নিয়ন্ত্রিত পরীক্ষার জন্য Alpha artifact মাত্র।
- **Privacy policy এখনো draft এবং অপ্রকাশিত**
  (`PRIVACY_DRAFT.md`)। এর কোনো কিছুই এখনো প্রকাশিত প্রতিশ্রুতি নয়।
- **দুই-ফোন (two-phone) acceptance এখনো বাকি।** মালিকের আসল
  দুই-ডিভাইস acceptance পরীক্ষা সম্পন্ন হয়নি; synthetic two-phone
  runbook আছে (MA39), কিন্তু runbook মানেই acceptance নয়।

### এই Alpha-তে যা আছে (MA33–MA49, flags off)

Unreviewed ফিচারগুলো **default অবস্থায় বন্ধ (flags off;
production-এ জোর করে off)** থাকে। নিচের কাজগুলো fake transport /
synthetic ডেটা দিয়ে পরীক্ষিত, অন্যথা বলা না থাকলে — "implemented"
মানেই production backend-এর বিপরীতে live-verified নয়, আর flag-off
ফিচার সাধারণ Alpha ব্যবহারকারীর কাছে দৃশ্যমান নয়।

- **MA33 — CI root-cause কাজ** (Android-পক্ষের CI fix; CI/APK
  pipeline নিজে `apps/mobile`-এর বাইরে পরিচালিত)। `MUSE2_NEXT_REPORT.md`-তে
  MA33-এর আলাদা কোনো section নেই; সেখানে শুধু প্রসঙ্গক্রমে উল্লেখ আছে।
- **MA34 — Meetup backend wiring:** meetup list/create/RSVP/cancel
  adapter, কঠোর validation, সৎ failure state, create ব্যর্থ হলে
  draft থেকে যায়। Flag off।
- **MA35 — History backward pagination:** cursor দিয়ে পুরোনো
  মেসেজ লোড, join floor-এ থামে; মুছে ফেলা মেসেজ পুরোনো page দিয়ে
  কখনো ফিরে আসে না; redacted (`hidden`) এন্ট্রি placeholder হিসেবে
  দেখায়, কনটেন্ট হিসেবে কখনো নয়। Flag off।
- **MA36 — Contract-shape audit/fix:** device rename/revoke,
  call-signal polling cursor, attachment redeem shape, কেন্দ্রীয়
  prototype-flag resolver (lab/staging-এ opt-in, production-এ জোর
  করে off), MLS welcome dedupe, rate-limit backoff। Keystore
  proof-of-possession **শুধু কাগজে প্রস্তাবিত** — implemented নয়।
- **MA37 — Exact-shape parser, push adapter, MLS-suspended UX:**
  meetup/history response ক্ষেত্র-অনুযায়ী যাচাই (অপ্রত্যাশিত কিছু
  এলেই fail closed); push register/unregister adapter, স্পষ্ট
  "registered, no dispatch" অবস্থাসহ; sending-paused banner যা
  draft ধরে রাখে এবং কখনো delivery দাবি করে না। Flags off।
- **MA38 — REV-03 / core-gate adaptation:** পূর্ণ feature-flag
  mirror; core gate চালু থাকলে messaging স্পষ্টভাবে
  preview/synthetic ও end-to-end encrypted নয় বলে চিহ্নিত, এবং
  room, draft ও outbox ভুলে না গিয়ে সংরক্ষিত থাকে।
- **MA39 — Synthetic two-phone runbook** (শুধু প্রস্তুতি,
  acceptance নয়): checklist ও redacted results template।
- **MA40 — Comfort UX pass:** screen-reader announcement,
  reduced-motion সমর্থন, ছোট স্ক্রিনে বড় লেখার fix, বাংলা
  search/composer key, বাংলা locale delegate।
- **MA41 — Adversarial self-review:** auth, purge, logging ও parser
  hardening — server ডেটার ওপর কঠোর সীমা, diagnostics-এ secret
  redaction, server error code আর হুবহু দেখানো হয় না।
- **MA42 — Offline resilience:** backoff ও jitter-সহ outbox retry,
  send timeout, sync merge fix, restart dedupe, সীমাবদ্ধ draft।
  Queued/failed সততার সঙ্গে চিহ্নিত; server signal ছাড়া "accepted"
  কখনো "delivered" হিসেবে দেখানো হয় না।
- **MA43 — Release-readiness audit (শুধু docs, কোনো দাবি নয়):**
  `RELEASE_READINESS_MA43.md` + `PRIVACY_DRAFT.md`। এই audit কোনো
  gate চালু করেনি।
- **MA44 — Emulator classification + parser-bound alignment:**
  emulator harness workflow-পক্ষের ( `apps/mobile`-এর বাইরে) বলে
  চিহ্নিত; client parser bound প্রকাশিত contract-এর সঙ্গে মেলানো;
  প্রতি draft-এ ৪,০০০ অক্ষরের সীমা, কখনো নীরবে কেটে ফেলা হয় না।
- **MA45 — Purge-by-default:** অ্যাকাউন্ট বদল, sign out বা device
  revoke করলে অন্য অ্যাকাউন্টের স্থানীয় ডেটা (room, draft, outbox,
  diagnostics) ধরে না রেখে মুছে ফেলা হয়।
- **MA46 — Deletion/export preview + push lifecycle:** export শুধু
  সংখ্যা-ভিত্তিক preview summary (কোনো file নয়, server export নয়);
  অ্যাকাউন্ট deletion **এখনো available নয়** এবং dialog তা-ই বলে;
  স্থানীয় purge মানেই server erasure নয়। Push token client-এ কখনো
  সংরক্ষিত হয় না, server-পক্ষে শুধু hash থাকে; কোনো dispatch নেই।
- **MA47 — Integration-readiness audit** codex `b6af4c5e`-এর বিপরীতে
  (শুধু docs): তখন mobile-file conflict পাওয়া যায়নি।
- **MA48 — Entry-level performance:** inbox/message projection
  caching, sync notification coalescing। কোনো FPS বা device দাবি নয়।
- **MA49 — বাংলা/accessibility deep pass:** প্রধান স্ক্রিনগুলোতে
  বাংলা chrome, তারিখ/সংখ্যায় বাংলা অঙ্ক, ≥48dp touch target,
  বড় লেখায় overflow fix। English অপরিবর্তিত। কিছু স্ক্রিন
  (তখনকার thread chrome, onboarding/auth body, network lab) পরের
  pass-এর জন্য বাকি ছিল।

### স্থানীয়ভাবে implemented, কিন্তু landed নয় (MA50–MA52 + poll)

নিচেরগুলো **শুধু স্থানীয়ভাবে (locally) আছে এবং উপরের বিল্ডে
landed হয়নি**। এগুলোকে shipped বলা যাবে না:

- **MA50** — codex `8ab173b1` (REV-04)-এর বিপরীতে
  rebase/integration proof (শুধু docs)।
- **MA51** — REV-04 client shape, fail-closed, flags off: hidden
  message stub, idempotent meetup create, MLS state parsing, call
  signal shape, attachment list cursor — **সঙ্গে poll
  create/vote/close/get এবং poll-থেকে-meetup convert adapter**
  (flag `b05` default off, কোনো UI wired নয়, plaintext preview,
  কখনো E2EE নয়)। Poll shape এসেছে project head-এর বার্তা থেকে;
  contract-docs delta যাচাই এখনো বাকি।
- **MA52** — Performance/বাংলা অবশিষ্টাংশ: একসঙ্গে startup load,
  হালকা polling, বাংলা thread/network-lab chrome ও bubble ঘড়ির
  বাংলা অঙ্ক।

ওই batch-এর স্থানীয় test অবস্থা (CI দাবি নয়): হুবহু স্থানীয়
tree-তে 763 passed / 37 skipped / 0 failed।

### যা gated / এখনো কাজ করে না

নিচের কোনোটিই এই Alpha-তে কাজ করছে বলে দাবি করা যাবে না:

- **Verified identity provider (IdP)** — verified identity /
  production sign-in নেই।
- **Reviewed MLS / end-to-end encryption (E2EE)** — এই Alpha-র
  messaging preview/synthetic এবং **E2EE নয়**। এখানকার কোনো
  মেসেজকে ব্যক্তিগত/গোপন মনে করবেন না।
- **Media bytes / object store** — attachment metadata shape আছে;
  আসল media upload/download bytes নেই।
- **Call media / TURN** — call signalling shape আছে; আসল call
  audio/video media ও TURN relay নেই।
- **Push dispatch** — registration adapter আছে (flag off, শুধু
  hash আকারে token সংরক্ষণ); কোনো provider আসলে notification
  পাঠায় না।
- **Android Keystore** — production Keystore-ভিত্তিক device proof
  নেই; শুধু interface প্রস্তাব।
- **Account deletion / data export contract** — server deletion বা
  export operation নেই; preview-only UI যা server-এ কিছুই মোছে বা
  export করে না।
- **Two-phone acceptance** — বাকি (উপরে দেখুন)।
- **Signed production APK / store release** — নেই।
- **প্রকাশিত privacy policy** — শুধু draft, অপ্রকাশিত।

### পরীক্ষকদের জন্য পরিচিত সীমাবদ্ধতা

- শুধু synthetic ডেটা ব্যবহার করুন; যা-ই দেবেন তা দেখা যেতে পারে,
  হারিয়ে যেতে পারে, বা অ্যাকাউন্ট বদল/sign-out-এর purge-এ মুছে
  যেতে পারে বলে ধরে নিন।
- Flag-off ফিচার (meetup/history backend পথ, push, MLS, poll)
  দেখা যাবে না, অথবা সৎ "off / এখনো available নয়" অবস্থা দেখাবে।
  এটা ইচ্ছাকৃত, bug নয়।
- Emulator যাচাই আংশিক (`8ab173b1`-এ ১ pass / ১ fail); এর বাইরে
  on-device আচরণ unverified।
- সামগ্রিক অগ্রগতি **80/100**: বাকি ২০ হলো উপরের gated তালিকা,
  সঙ্গে MA50–MA52/poll landing, emulator সমাধান এবং two-phone
  acceptance।
