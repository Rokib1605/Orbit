# Alpha integration rescue — 26 Dec 2026

Candidate 816957bb was missing 22 Android paths or retained MA37 blobs even though MA38–MA119 work had been reported. This checkpoint builds on independently reviewed REV-06 (a475281e), restores **only** paths whose candidate hash matched the old MA37 hash (including paths absent in both trees), and keeps every later distinct MA94–MA119 file. Source for all restored files: verified MA93 checkpoint 6df6eda4. No code is reconstructed from reports.

Restored paths:
- `apps/mobile/lib/core/draft_vault.dart`: 73e6bb3d162408e514809b2899c3dcdd2c453d3f -> f14603d7f6909c8f6ac12fbd233c096e08719e34
- `apps/mobile/lib/core/l10n.dart`: 810d197407b054078b5a32b2b30d4ea5c34d193f -> 46a36bb1ff60f3a5bb27c4d0388f38d66be69045
- `apps/mobile/lib/m04/inbox_state.dart`: 68e2b6e6e58fcd5037cc503eb46025f3831c58be -> c649232791b7b1600356a1b1378c4524d7904016
- `apps/mobile/lib/m04/push_backend.dart`: 6b8fb7ed0898ee88c17c554362df15daec34160e -> 19d334ef8bbf2e63eadea40d39eb8b02afa70153
- `apps/mobile/test/a_ui_02_history_test.dart`: 079e222064e714e64834bbf89c55e29372b662ce -> 4a895c9afd69de3bd842f330df699b6a2defb667
- `apps/mobile/test/m04_ma04_storage_test.dart`: 1405f8078cd16db3ca1609045d68d8d475e4653b -> ea82873cd1e2fa5e6bd7a9c935d8295c56d35011
- `apps/mobile/test/ma17_inbox_test.dart`: dec29b16ea1da6321264e4c94b42db7d9d569ef5 -> 693151d9e39fd535e3d1d8b03889c3955cb4b597
- `apps/mobile/test/ma19_offline_test.dart`: 4d43eb32f853580fbdd5389a6be99ef4f2b9d35f -> 22ea53f213b396c29fee616b5122852c54fffeb1
- `apps/mobile/test/ma21_calls_test.dart`: b0751b52cc177c5987077a507b4ea08236c820d4 -> 0140a75cea0db9e12c087e48c4c4ee95f616a4ca
- `apps/mobile/test/ma22_notifications_test.dart`: 95a9467cae82837458b2bb530f382b904aadc21e -> ae4ffc1e29d84382d297f3171287d6448482c826
- `apps/mobile/test/ma30_integration_test.dart`: 883843679932e5850a0e8415f0f97a2c9cfdd7ed -> ac68f4352166d234b992e548ab8dc8cc85eb9037
- `apps/mobile/test/ma36_audit_test.dart`: 9da8dc592e847984de8018aff1e2bb551f5bcf46 -> 991638b147005b78c5fe5323caa2c1622181d1f6
- `apps/mobile/tool/prepare.sh`: f21b43b3f5c51752c0e39ebf292e5bb007f9627c -> 696f550c8855d02e9e98e2df4288bfb858a9fb7d
- `apps/mobile/tool/prepare_alpha.sh`: 74a4accf3a9fe948a081ae8438c080507e7da603 -> 3abfc69512d8ba738460c122f608a0433821f3dd
- `apps/mobile/tool/prepare_network.sh`: 1568997cf01b7560906f3f8affdc3d9f4d1c4d4d -> 7b8fb3883793b082b56e218bc31a6738f33ba1ae
- `apps/mobile/INTEGRATION_READINESS_MA47.md`: absent -> e469291ce29b71e27840cce627aaf402e2114973
- `apps/mobile/PRIVACY_DRAFT.md`: absent -> 2cbc5fc53eaa7f6390641e9cb1b73da52f12f48b
- `apps/mobile/RELEASE_READINESS_MA43.md`: absent -> d67c889e2d0c7a0a13b8bed2133208ba1119927a
- `apps/mobile/test/ma40_comfort_test.dart`: absent -> 9551d823537e20c1731c6230a353c62b26b798a4
- `apps/mobile/test/ma42_offline_test.dart`: absent -> ab919a4e1641b240490921f89903a34df3ed28e8
- `apps/mobile/test/ma46_test.dart`: absent -> 95f4e5a3764b7f98303daeb0d1751c4792028df3
- `apps/mobile/test/ma49_bangla_a11y_test.dart`: absent -> 94535b72dcbacde42026d5776a8b815aa978d2e4

The known 22 analysis errors were caused by stale DraftStore, inbox_state (formatInboxTime bangla argument) and push_backend definitions. Other restored paths include regression tests and build-preparation scripts. CI on this combined tree is required; no local Flutter or device pass claimed. No main merge, production promotion, hosting, or secrets. Synthetic data only.
