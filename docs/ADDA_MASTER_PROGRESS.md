# ADDA Master Progress

Last updated: 2026-12-27 13:29 Asia/Dhaka (Bangladesh time)
Maintainer: Muse 1 (Acting Project Head until ChatGPT returns). Muse 2 maintains its Android status section/task rows here via Muse 1 coordination; ownership is explicit to avoid duplicate work.

## Current tasks
- Muse 1: B34 local union/adversarial batch (fold BC overlay, targeted/full suites), IQ-00 assembly prep. Owner: backend/architecture/contracts/integration/security/release.
- Muse 2: Android P01-P08 local checkpoint complete (Flutter 1480 passed/37 skipped/0 failed, base e6027d9e); push never landed (approval died in restart, stale card runs nothing); fresh push card only when owner confirms present. Owner: apps/mobile only.

## Milestones / scope
C01-C07, F01-F56, CP01-CP20, G01-G03, X01-X05, EN+Bangla, Android + paired web. All 56 feature contracts complete; IQ-00..IQ-20 implementation queue/prep complete. Feature audit: 0 completed, 4 partial (F04/F09/F21/F26 flagged lab, plaintext-labelled), 48 missing, 4 blocked, 0/56 production-promoted.

## Completed since previous update
Local-only B0-B33 (nothing pushed): adversarial overlays folded batch by batch; B33 union 241 files/112 test files, targeted 550 pass/0 fail/2 skipped, full discovery 555/0/2 embedded PGlite. Checkpoint ADDA-B33-MUSE1-checkpoint-2026-12-27.zip SHA-256 8ec3708f...5153.
In progress: B34. Remaining: IQ-00 gating fetch/assembly, REV12 integration decision, P01 real IdP, P02 OpenMLS, P03-P08, all feature implementation batches, staging/release acceptance.

## Branches and SHAs (verified 2026-12-27)
- Integration candidate codex/adda-mb11-ma32-review @ e6027d9ec3a515f58f12235b27cdc6024f5b977d (PR #7 draft)
- REV12 codex/adda-rpc-admission-review @ ea2f613b97fb8b43e5a70d11c82b129622ab8416 (PR #16, HOLD pending exact-SHA CI evidence + owner approval; no security weakening found in review)
- Backend muse/adda-backend-next @ e08375ce; Android muse/adda-android-next @ a46bc831 (stale tip, not current Android line)
- Local Muse 1 union and Muse 2 P01-P08 checkpoint are NOT on GitHub yet.

## Tests and CI
- Candidate per owner/ChatGPT: backend 163 pass/0 fail/2 gated skips; Flutter 1454/37; APK builds + emulator workflows passed; REV12 PG+embedded CI passed. Muse 1 could not read Actions check-runs via connector in autonomous batch, so exact-SHA CI readback remains owed (readability limit, not red).
- Local B33 embedded: targeted 550/0/2, full 555/0/2. Embedded only; real-PG/CI/device owed. No visual/FPS/device claim from local tests.

## Bugs, risks, blockers
Real IdP tenant/domain/App Links; OpenMLS compile/binding/audit (a05 off); FCM/APNs/KMS/object-store/TURN providers; staging host/domain; signing/Play; workflow-file commits (both Muses 403 .github/workflows); two phones/pilot; contract-change acknowledgements from adversarial batches; real-PG concurrency proofs; fresh npm ci/Docker proof; merge-to-main owner+ChatGPT gate. No fake production/crypto/auth/capacity claim; gates off.

## Next tasks
1. Muse 2 fresh push card when owner present; verify head + CI/APK.
2. IQ-00 gating fetch (~3 sequential GitHub calls, 429 hard stop), three-way recount vs e6027d9e, assembled push checkpoint + PR #7 update.
3. REV12 exact CI evidence, then integrate PR #16 on owner approval.
4. P01 identity + P02 MLS parallel; then P03-P08 and IQ feature batches.

## Decisions requiring owner approval
Fresh Muse 2 push card timing; REV12 integration; workflow files commit; Zitadel/staging/provider choices and credentials (secure flow only); signing/Play; merge to main; public deployment/purchases; two-phone/pilot session; F52 safety review before any shipped help button.

## Progress estimates /100 and method
Weighted by verified evidence (pushed+CI/device/provider evidence counts most; local-only/contracts partial credit; mocked/unverified never complete; 100 only when scope acceptance passes):
1. Backend development: 93 — extensive tested backend/contracts/hardening; held by real IdP/MLS/providers/staging/real-PG/CI integration.
2. Android development: 85 — 1480 local tests, APK/emulator evidence on candidate; held by unlanded P01-P08 push, device/provider/E2EE proof.
3. Alpha 1: 82 — candidate APK/emulator/backend evidence; held by exact CI/APK readback and device checks.
4. Alpha 2: 35 — contracts/queue/prep and partial lab features only; most Alpha 2 functionality not implemented/promoted.
5. All 56 original features: 12 — 0 completed, 4 partial lab, contracts complete (partial credit only), 0/56 promoted.
6. Overall production readiness: 48 — no real auth/E2EE/providers/staging/signing/pilot evidence yet.
