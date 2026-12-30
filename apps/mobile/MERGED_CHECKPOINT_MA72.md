# MA72 — Merged checkpoint prep: one commit for MA50–MA71 (local, no push)

Date: 2026-12-26. **No push was made in MA72.** This document prepares
the single checkpoint commit decided by Muse 1 (project head): the
final MA50–MA71 tree lands as **one commit, one approval**, byte-
identical to the local final tree — not as eight stage commits.
Per-stage counts below are history/accounting only; intermediate
stages are **not** claimed standalone-compilable (see Limitations).

Local tree: `~/workspace/adda-ma34-36-rehearsal/apps/mobile`
(1032 passed / 37 skipped / 0 failed as handed to MA72; MA72 edited
no `lib/` or `test/` file).

**Snapshot note (concurrent MA73/MA74 work):** the union hashes and
ZIP contents are a frozen snapshot captured 2026-12-26 ~04:02 UTC,
before MA73/MA74 edits reached the tree. During MA72 verification,
MA73/MA74 workers began editing the live tree (first observed
`lib/m04/spaces.dart` 04:02:26 UTC; new `test/ma73_*`/`ma74_*` files
followed), and the live tree already differs from this snapshot on
several union files. That is expected and is exactly why the union
must be recomputed after MA73/MA74 (above) — do not treat this
snapshot's hashes as describing the live tree after that point.

## Union manifest

`~/workspace/ma50-71-union-paths.bin` — null-separated
`apps/mobile/...` paths, deduplicated in stage order (first
occurrence wins), trailing NUL, same format as the stage manifests.

- Stage entries total: 165
- **Union paths: 90** (overlaps removed: 75)
- Union manifest SHA-256: `90eda2a1019ca51538213c59c882109b946c5c1daeb4c1bd0a536886ba6ca6c8`
- Union content: 2138196 bytes total
- Union aggregate SHA-256 (over `path\0sha256\n` lines in union
  order): `39abf8739c4fe2a820fabcd8767ae54e0efde7c3827ec9640d2cea964c69d22a`
- Every union path verified present as a file in the local tree
  (90/90; none missing, none outside
  `apps/mobile/`, no duplicates within any stage manifest).

| # | Stage manifest | Paths | New to union | Overlap | Manifest SHA-256 |
|---|---|---|---|---|---|
| 1 | ma50-52-paths.bin | 24 | 24 | 0 | `aaabce7ce784ece887792384f0b65ab8de9d4fe5b97c954b37049333a0f8fbcf` |
| 2 | ma53-55-paths.bin | 6 | 5 | 1 | `3264b66738ba1a0ed029392580e8a273f1685d3e1382258b2cee0995db56dad8` |
| 3 | ma56-58-paths.bin | 9 | 4 | 5 | `5df71e6c9e01692edde93149ff6631cc6f69e354c8619f59aabd655585d10cb2` |
| 4 | ma59-61-paths.bin | 25 | 19 | 6 | `e21aa2ae13dfb2c861f206db682c28555cd5d0e081d88ee9fd43931f4c801b29` |
| 5 | ma62-paths.bin | 14 | 2 | 12 | `2ad101278ae6cc935e3345821d5ad76e262c9b47f516f9fa3f37552c00cf3358` |
| 6 | ma63-65-paths.bin | 27 | 15 | 12 | `d342b008fdc90855faa26ed8dcab37c3601bf9841f313003356587eac7ae5c6f` |
| 7 | ma66-68-paths.bin | 42 | 14 | 28 | `26561ab802f6909841fab9d7fa930607ab59896cc61bcf8a9311fbb7241f78b1` |
| 8 | ma69-71-paths.bin | 18 | 7 | 11 | `1a59aba225b35ec5c004c6defb13a4bde98de08afe590f270e5a5e8127258b22` |

## Byte-identical overlay verification (local)

Each union file was SHA-256 hashed in the local final tree (table
below). The checkpoint ZIP `~/workspace/ma72-checkpoint.zip` contains
exactly those 90 files at their `apps/mobile/...` paths
(final content only), plus this document at
`apps/mobile/MERGED_CHECKPOINT_MA72.md` (not itself a union path)
and `RESUME_MA72.md` at the ZIP root. The ZIP was verified with
`unzip -t`, extracted to a scratch directory, and every extracted
union file re-hashed and compared against the table below: all
90 identical. A simulated overlay — copy of `apps/mobile`
(excl. `build/`, `.dart_tool/`, this document; 180
files, aggregate SHA-256 `337744667b4254191121a5fab6c362145108fa8a853e67f303061305b22bfc4f`) with the union paths removed,
then the ZIP's union files overlaid — reproduced the local tree
byte-identically (same aggregate). The ZIP's own SHA-256 and size
are recorded in the MA72 checkpoint report, not here, since this
document is inside the ZIP.

## One-commit push sequence (when rokib is present to approve)

1. **Recompute first if MA73/MA74 have landed locally** (see below).
   Do not push this MA72 union as-is if the tree has moved on.
2. Fetch the remote and verify the branch head is exactly
   `1e1af8bd` on `muse/adda-android-ci-fix`. **If the head has moved,
   STOP** — do not rebase, force-push, or overlay onto a different
   base; report to Muse 1 and recompute the union/diff against the
   new head first.
3. In a fresh worktree at `1e1af8bd`, overlay the union files at
   their `apps/mobile/...` paths (final content), plus this document
   (and any MA73/MA74 additions from step 1). Touch nothing outside
   `apps/mobile/`.
4. `git status` / `git diff --stat`: confirm the changed set is
   exactly the union (+ checkpoint docs), no deletions, renames, or
   stray files. Any extra or missing path: STOP and report.
5. Verify each overlaid file's SHA-256 against the table below
   (updated table if recomputed in step 1).
6. Run `flutter analyze` and the full test suite in `apps/mobile`.
   Expected at the MA50–MA71 tree: **1032 passed / 37 skipped /
   0 failed**. Any other result: STOP, do not commit, report the
   actual counts. (After MA73/MA74 extension, use the recomputed
   expected counts instead.)
7. One commit only, message listing MA50–MA71 (plus MA72 checkpoint
   doc; plus MA73/MA74 if extended), stating it is the merged
   byte-identical final tree. No merge to main, no force-push.
8. One approval card, triggered only while rokib is present; push
   once; then verify the remote head actually moved to the new
   commit and report its full SHA to Muse 1. An expired/old card
   approves nothing — re-run with a fresh card, do not assume.

## MA73/MA74 will extend this union

MA73/MA74 work after MA72 will add/change files. Before any push,
the union **must be recomputed**: append the MA73/MA74 manifest(s)
after `ma69-71` in stage order, dedupe, re-verify every path exists,
re-hash every union file, regenerate this table and the checkpoint
ZIP, and update the expected test counts. The hashes below describe
the MA50–MA71 final tree only and will be stale for any file
MA73/MA74 touches.

## Limitations — honest limits

1. **No true-base verification yet.** No local clone contains
   `1e1af8bd` and the rehearsal tree has no `.git` (per
   PUSH_SEQUENCE_VERIFICATION_MA69.md), so byte-identity is proven
   against the local final tree, not against the remote. Whether
   the overlaid tree compiles/tests green on the real base is only
   proven at step 6 above. That is precisely why this is one commit:
   intermediate stage trees were never proven standalone (final
   files import symbols from files whose final content arrived in
   later stages), and per-stage test counts are history, not
   standalone guarantees.
2. **Manifests record paths, not deletions/renames.** If any file
   was deleted or renamed locally during MA50–MA71 relative to the
   base, an overlay of union paths will not reproduce that deletion.
   Step 4's diff check on the real worktree is the guard.
3. **Anything changed but in no manifest will not land.** The union
   is exactly the eight stage manifests; unmanifested local edits
   (if any) are excluded by construction.
4. **History is squashed.** One commit carries final content only;
   intermediate MA50–MA71 stage contents are not recoverable from
   the pushed history (stage manifests + checkpoint ZIPs remain the
   local record).
5. **Gated capabilities remain gated, not claimed working:**
   verified identity/IdP, reviewed MLS encryption, media bytes,
   call media/TURN, push delivery, native Keystore/biometric,
   signed APK, and rokib's two-phone acceptance. Unreviewed
   features stay switched off.

## Union file SHA-256 manifest (MA50–MA71 final tree)

| Path | Bytes | SHA-256 |
|---|---|---|
| `apps/mobile/INTEGRATION_READINESS_MA50.md` | 18072 | `405f3ba894b767159df2965d9891c83889f6a562ee1d8b16bf2ea230603e88fb` |
| `apps/mobile/MUSE2_NEXT_REPORT.md` | 129729 | `321c6b8c5c49260415dcaac15e9658ee487f8462d9f830f485e2199e9428e692` |
| `apps/mobile/lib/call_screen.dart` | 19544 | `4c5422c581c88b878ce77d4b075905e3750323ffc8f9ee9442fa98cf595c8fef` |
| `apps/mobile/lib/chrome_l10n.dart` | 16985 | `a53ac193406c0e3d103cf3b9cb5e51441bfc214280672fcd6e0ea74111b728bd` |
| `apps/mobile/lib/core/mls.dart` | 44244 | `e573fca6c9231ffa84b58042d2d2bdcf5ec64e6cc1b616dc67548ebb8b43f0ab` |
| `apps/mobile/lib/core/performance.dart` | 3645 | `e320da397abc35f3ba209acc650a13caf8beee569fab5106ef024bbafd20ac18` |
| `apps/mobile/lib/m04/account.dart` | 58985 | `61f952940729d79b922f068605b7cf947bcdd6018eec4c021098db21ef267b59` |
| `apps/mobile/lib/m04/call_signalling.dart` | 13593 | `71b5c628999dfc6e15b99d2f73d359e6568cfd2c173614118753b0816f265ac6` |
| `apps/mobile/lib/m04/calls.dart` | 56763 | `e08d61db3cab8b83460b890e511da1d7eb59bd3df7916152463ca78d7d24f04e` |
| `apps/mobile/lib/m04/history_backend.dart` | 11505 | `0fb51c955e8683f8d80c6a9e5e048a53a677acaa0276699e0682a62775819570` |
| `apps/mobile/lib/m04/media.dart` | 37127 | `09bdedc6840ed24438efa92c0332a4d824a88cef4106a0aef668748964666022` |
| `apps/mobile/lib/m04/meetup_backend.dart` | 30795 | `fc42eaba25653df719f56ab56ad6ec32a1212c59e0546ed3cc39e2a0b6fdfa1d` |
| `apps/mobile/lib/main.dart` | 65326 | `3ca7a05ce1db0c8bd7d8a64565c255bcf0add1c4b12ef58768b22036602b3c1b` |
| `apps/mobile/lib/network_lab.dart` | 22657 | `04203b303e39f7a262681f7368e225894aae862f61895e3125d01ddef0ce52be` |
| `apps/mobile/lib/network_ui.dart` | 48617 | `ec4db3af2234acb444fdfef2dcb4663b02f629c5c34afc25598b6a2e5a2ecc80` |
| `apps/mobile/lib/store.dart` | 51772 | `8b01af0a0e9d8711c2456382e0aa0c0a1181dba10d2d16ac6d45ae180b41e241` |
| `apps/mobile/lib/thread.dart` | 57504 | `05a7eb676620c40a2450bb3bd1f79659cea2c8aaad006d93ac0bea6ad8719490` |
| `apps/mobile/test/m04_ma03_account_test.dart` | 20856 | `797f08fbd50f19e14ca9ff50694ca8ec170eb6ad3307a46cb7500306cd5b3c83` |
| `apps/mobile/test/ma41_adversarial_test.dart` | 20769 | `978865226bc58abc6fcd57c661224b7d98ebffb94e39577728a1efddbaefac73` |
| `apps/mobile/test/ma51_rev04_test.dart` | 13498 | `aa47bbd5f447fedbe30998e92aa879e998273129cc14a7cae5b3d142a98b9458` |
| `apps/mobile/test/ma52_perf_bangla_test.dart` | 14098 | `71a7f4932adbdc1c83041145e1620feaba6ce22ffa100b57a5537b82bf1f39cf` |
| `apps/mobile/lib/m04/poll_backend.dart` | 20159 | `c2d845395114b3c6251de4bf410fd20791377256abe981dcc6a710f719dc607a` |
| `apps/mobile/test/ma51_poll_test.dart` | 14013 | `a0c87fbe9faea0bec6cb0be578434c254b4fdeeb9bf512c1277f53639bc63f80` |
| `apps/mobile/test/ma53_adversarial_test.dart` | 27341 | `9db66453cd6ea3507678f911cd50f2a05c0587c5daf4bdf1002d0ed569ea1ff5` |
| `apps/mobile/TWO_PHONE_RUNBOOK.md` | 8004 | `0e07fcc6553d2cf2e62572beb03c3c59da696514058f227f499560786edcb41b` |
| `apps/mobile/lib/core/two_phone_runbook.dart` | 6819 | `7bda67d006c776e7a80fa81e613c76bf0a2dac5a429d635d31037f14abec3433` |
| `apps/mobile/test/ma38_ma39_test.dart` | 8616 | `a38be8e452bc28817bd9af99aaf715c119c00e0dfc35fb82a370849be7e3d212` |
| `apps/mobile/ALPHA_RELEASE_NOTES_DRAFT.md` | 20725 | `d1b89034355cbc170d59b66f49119b3fcc10a20aa27c196b49c8c49c06fea059` |
| `apps/mobile/PUSH_SEQUENCE_MA53.md` | 11878 | `9291ad396f95e28e1eb7c7388a8560471669255423462db9973fbb371785e7d8` |
| `apps/mobile/lib/core/diagnostics.dart` | 16051 | `c24ada4486c2ab1639ebaa8dca8c3ee21f20a118f3c03019137249836f228366` |
| `apps/mobile/test/ma56_mediums_test.dart` | 10517 | `7f082429d7bf530e40adf47800fb7272a0ab848e30522a9d4d761a50c8f2b513` |
| `apps/mobile/test/ma57_visual_bangla_test.dart` | 21991 | `9cc44f8458c148ba5fc5a2755e666dbabb5aefdfb7323656858e598ebf98a6de` |
| `apps/mobile/test/ma58_diagnostics_sentinel_test.dart` | 12811 | `49b41ec63b56f2e3800f552d4d0942638ef707f45582efd77dc16011fd66d4ec` |
| `apps/mobile/lib/m04/connected.dart` | 92077 | `6abca73d90040a69566397146505929def61147d8dca71bc0eadcd89dc2dc97f` |
| `apps/mobile/test/ma59_offline_chaos_test.dart` | 39161 | `7d287a91021755f7cfab5dd1aeb4a71ffbac93e973e85ce9cb604871f537a8bd` |
| `apps/mobile/BUDGET_AUDIT_MA60.md` | 18064 | `1cbe051079b521013acfb428b850443588ab8ee76b0d5f71ef2e559b4248871a` |
| `apps/mobile/tool/budget_audit.dart` | 3563 | `b742c273e9b8035cc7cf2171bbd9167bc487cf3004d5fa70a05919d18f8f715b` |
| `apps/mobile/lib/alpha/friends_screen.dart` | 8970 | `3c229b73ffc3e22f5dfc2c05487b5778a666473c7d8cc084c165a287d7778aee` |
| `apps/mobile/lib/alpha/phone_screen.dart` | 11205 | `22547b69b7080fa291912934a21b6af4f7bad18798047ac6dbff602570221328` |
| `apps/mobile/lib/alpha/linked_widgets.dart` | 8945 | `ffd74b4fdebf50446e48b50271ce70d5e675df14042c7473775c445982eb28e8` |
| `apps/mobile/lib/m02/composer.dart` | 12164 | `b410982822a45824d54a63fa43d90d64a50e29a6d251a54b0548ac2d2d34df18` |
| `apps/mobile/lib/m03/auth/auth.dart` | 26088 | `5478ddbdc736cda7a0ba71453c0933449c549cd426ed85e6ade6ea47f30431f1` |
| `apps/mobile/lib/m03/components/design.dart` | 14622 | `5e6ebfd486e2c22dbb39b20c9563cf06443d9572fdc7e859bef55f154cbdbd0a` |
| `apps/mobile/lib/m03/inbox/inbox.dart` | 14030 | `d592a0bbf3dc70758e872ed27c2dd45c88d03b35ef52d484a0caf9ecc531acf6` |
| `apps/mobile/lib/m04/advanced_chat.dart` | 45002 | `dd7ae5fcad60e09bf1125d72eb300b9f2a0b4e5a79310048ba4b33df0a1980f0` |
| `apps/mobile/lib/m04/connected_conversation.dart` | 55141 | `47f984e7e357415ad26028533442bcab68c6cfce57633eb30a197d0c8a00c2f8` |
| `apps/mobile/lib/m04/connected_panel.dart` | 19961 | `6865cf1cac8b11d93b55097fb1f81ac19d1d7fb868aef9540155eeebf5e949b8` |
| `apps/mobile/lib/m04/design_tokens.dart` | 24386 | `eb81f76278bc14e9c86a4bedfb2313167c76a6e1e8de7bfbaf123722fa747099` |
| `apps/mobile/lib/m04/inbox.dart` | 11952 | `e63aff555170554562869671b8fec2bfe4157c9d89e568d80d57aa12865c9d82` |
| `apps/mobile/lib/m04/message_lifecycle.dart` | 8313 | `9f7591278a4dad3fee0aae78333a580f82af462d55edfa9e9a75775026eb3406` |
| `apps/mobile/lib/m04/spaces.dart` | 69219 | `9d33781f7a210872e85ef16cfdadfa6ffdcc1c49fc7001c27d424ffbfef755fb` |
| `apps/mobile/test/ma61_bangla_error_empty_test.dart` | 18196 | `b49247d307cf74c81fe7569a52855892910e3b8d10afc984218e083e360b4d6e` |
| `apps/mobile/lib/core/auth_session.dart` | 27042 | `f065d5e79eeb85a06e8592c3df9fd4cf8a78430b43e8f07a8b5bc7dae53ad7c4` |
| `apps/mobile/test/ma62_decisions_test.dart` | 13542 | `a09c5ca568ce6f43887ea843974bff8558a30b83060d98ac862fe5fd2896bfad` |
| `apps/mobile/FLAG_SURFACE_AUDIT_MA63.md` | 12097 | `f8fe3ec1020efa3ffaeed02852abd1bf1d6008ce01f5d92cff7e59b711f61070` |
| `apps/mobile/PRIVACY_COPY_AUDIT_MA65.md` | 14682 | `2201fcec2dbaabbf0718faf43548d9ecc888e70f724c07d254ce68b1127e481c` |
| `apps/mobile/lib/core/network.dart` | 23368 | `15ed37b69e6f042c83368d81d652ffc0efa6e8800c20d3538cbf6ac92e0e0b7e` |
| `apps/mobile/lib/m03/onboarding/onboarding.dart` | 13032 | `ea663dc8994b9a42887733362e2b00fcc98c68804ef21db76b00cb53ee6cef80` |
| `apps/mobile/lib/m04/attachments.dart` | 59594 | `719e388af29a91aadd8d69a7eb6058d4253556ee1899e7e701ccd9dc847fd682` |
| `apps/mobile/lib/m04/notifications.dart` | 33526 | `120580a7d8fca093f643ed9227098394c1ff339e801798e40bb96614b67e75b4` |
| `apps/mobile/test/ma63_flags_test.dart` | 25179 | `de35aeb65543fca0d02e8d305c6fcfbcad0d706d610c70f3c8fb4fe0c56c2c60` |
| `apps/mobile/test/ma64_deeplink_test.dart` | 15449 | `97660253321d7f6b1164346fb976179d0fe6bfec56707ca9e5781004a475f468` |
| `apps/mobile/test/ma65_privacy_copy_test.dart` | 13096 | `6496a4a84b0b3a17b5da6253ed5114e6daa82bd1e380ae9d132658e486f9abaa` |
| `apps/mobile/test/ma14_auth_test.dart` | 15045 | `d3e303158f6ab05bfe45d6d26983463493fc9ae40ea02958457c6c09b8045f7a` |
| `apps/mobile/test/m03_test.dart` | 10740 | `5f265cb7c20eb17225f8149cc63df3c580a0744da675bfa21b546b0b3c0b3bac` |
| `apps/mobile/test/ma20_media_test.dart` | 16826 | `b9a61bb22b65fed3b7b9f811d40d4e5a1bd87c17499303122dcba84eda30c5f9` |
| `apps/mobile/test/ma29_diagnostics_test.dart` | 5834 | `9354ade236472ab2c8ff0af3e6e31b221b4585a1085ec3b9b393c1d2d52a712e` |
| `apps/mobile/test/m04_ma07_advanced_test.dart` | 17223 | `f7b34e0441533a406ce564b74afd68bf99fc5a7691055c0f772e3561c03ded83` |
| `apps/mobile/test/ma25_settings_test.dart` | 5217 | `89b568e7cfd2fe902c14e9bd049a0511e742167d2c401e546957a9482b287555` |
| `apps/mobile/lib/core/feature_flags.dart` | 8287 | `42d467344fde40f2f37a8417f629e50f9907e77f4238914d506f91a772bf794a` |
| `apps/mobile/lib/core/lifecycle.dart` | 6432 | `621b80d223af143f8483b65ab01df86c261b534191332654297f7b420c0325ae` |
| `apps/mobile/lib/core/secure_storage.dart` | 19225 | `b4ec09a29730812c7d221fac18e447c57fe7648e0075d65916c259385da9cb3f` |
| `apps/mobile/lib/m02/cards.dart` | 11129 | `01fe62654c9a6c8e86ce82168242a05b7c7d2a86f00c5e7b0638706dc2f33edf` |
| `apps/mobile/lib/m02/message_bubble.dart` | 15813 | `cde5d22e65188aad693277b03274673203a0abed61c5638df7630435c4ac7411` |
| `apps/mobile/lib/m03/components/sections.dart` | 7446 | `09e00bfcde5efde90857506555fc7000af949f1c319ba746490514b65c6db1b6` |
| `apps/mobile/lib/m03/profile/profile.dart` | 20073 | `7d3e62309de16f3b0c723b93a21f338c6596c05d62b96d8fcbf24de384deda91` |
| `apps/mobile/lib/m04/settings.dart` | 15211 | `90c90c4f9790d392f8c073095a46118d7383d7157e4bc6659e5be461e991882e` |
| `apps/mobile/lib/m04/storage.dart` | 42084 | `4810c9af6950fd08a4de7a78e8f7b26156ea51c3caff8b22fcdd0a97ce3b15fb` |
| `apps/mobile/lib/m04/thread_extras.dart` | 8876 | `d1e5fbc452160eb64a4f3979af4bc171f9a43eb0135764ba74445c07442ac60e` |
| `apps/mobile/test/a_ui_01_meetups_test.dart` | 15409 | `dc0f51b089ddd9f84ab77e9dca8c7fef1882403e216f1b1e407238dc0ae43276` |
| `apps/mobile/test/ma66_b05_usb_test.dart` | 12149 | `3b3b6c762d77d01351a2a43d2550949fb157e473827e7762cf76df56187bd746` |
| `apps/mobile/test/ma67_talkback_test.dart` | 32645 | `73cfc8a53b280f82f2942ae3d60abc7b2644ca7d559570a784982bd309c60a41` |
| `apps/mobile/test/ma68_corruption_test.dart` | 31118 | `8e58fd8944606d224b99817bda35fd5545dea7a6396d55a9bf6c06049ff8cc83` |
| `apps/mobile/PUSH_SEQUENCE_VERIFICATION_MA69.md` | 6591 | `bfd517ae2684a563f2d073db1e91906dbb6e94d40a978f1ebbaa64e431880c79` |
| `apps/mobile/lib/core/search_text.dart` | 6489 | `95b3b7d0954ca5dff08ad7eabaabcb1c87454306494ce9f0b34e6b902f0a2f64` |
| `apps/mobile/lib/m04/inbox_projection.dart` | 4399 | `20c9a3c4329727b98fce345e2fb3a2a8a76c81b0f6bdaca9447e1fee9e23fd2d` |
| `apps/mobile/test/ma70_search_filter_test.dart` | 12515 | `21ed374380b6d4066c99b5784649feca7270ca15d926b5e8fe39aae4a4814d99` |
| `apps/mobile/lib/m04/voice.dart` | 56113 | `50bf5c476b8f0d9bbe06709cad703956386396f5abb7a68c74ba980786cc7d17` |
| `apps/mobile/test/ma71_composer_test.dart` | 20931 | `70d6f6f5f22775a82b1dd1d759e909022467f12cea19067d94ff792e65be53da` |
| `apps/mobile/test/ma44_ma45_test.dart` | 27701 | `e9b3b20d2047ef9469b67e60b9a43c9f07280ea8124b668a95c2255fcc19dedc` |
