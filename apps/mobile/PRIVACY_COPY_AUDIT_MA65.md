# MA65 — Privacy Copy Audit (EN/BN)

Local audit only; nothing pushed. Scope: every user-facing string in
`lib/` (59 Dart files, English + Bangla) plus the mobile docs in this
directory (`PRIVACY_DRAFT.md`, `ALPHA_RELEASE_NOTES_DRAFT.md`,
`RELEASE_READINESS_MA43.md`, `TWO_PHONE_RUNBOOK.md`,
`MA15_SECURITY_STORAGE.md`, `MA16_MLS_EVALUATION.md`, integration
notes), grepped for E2EE/encrypted, deletion, export, push/delivered,
call/media, upload, and verified-identity claims.

Ground truth this audit checks copy against (unchanged by MA65):
reviewed MLS/E2EE not integrated (flag `a05` off, lab only), no
verified IdP, no push provider/dispatch, no call media/TURN (signalling
only), no media-byte object store, no account-deletion or data-export
contract, local purge is device-only, diagnostics are redacted
counts/states the user copies manually.

Guard: `test/ma65_privacy_copy_test.dart` scans all `lib/` string
literals (adjacent literals joined, so line-split negations count) and
fails on any banned claim whose own clause lacks a negation/qualifier
(`not/no/never/nothing/synthetic/preview/pending/…`, Bangla
`নয়/না/নেই/এখনো/ছাড়া/কৃত্রিম/প্রিভিউ/শুধু সিগন্যালিং`), except the exact
allowlist in §4. Matcher self-checks cover EN and BN positives,
negated passes, and cross-clause negation not excusing a claim.

## 1. Fixed in MA65 (fake / overclaim copy)

| # | Was (claim) | Where | Now |
|---|---|---|---|
| F1 | "Private conversations with the friends who matter most" — implied private/E2EE | `lib/m03/onboarding/onboarding.dart` | "Conversations … Preview only: not end-to-end encrypted yet; use fictional data." |
| F2 | "Pick up conversations across your phone and other devices" — cross-device sync claim | `lib/m03/onboarding/onboarding.dart:169` | "Preview build: conversations do not sync across devices yet, and real accounts are not supported." |
| F3 | "By continuing you agree to the Terms and Privacy Policy" — neither is published | `lib/m03/auth/auth.dart:487` | "Preview only: no published Terms or Privacy Policy yet, and no real account is created. …" |
| F4 | "Send verification code" + "Enter the 6-digit code sent to +880…" — no SMS/email is sent (mock) | `lib/m03/auth/auth.dart:495,547` | Button "Continue with preview code"; "No SMS or email code was sent in this preview. Preview code: 123456." |
| F5 | "Recovery is a reviewed ceremony … encrypted message history keys … new encryption leaves" — no reviewed recovery, no encryption | `lib/m03/auth/auth.dart:595` | "Account recovery is not available yet in this preview … no reviewed recovery ceremony has shipped. Encryption is not active yet, so there is no encrypted history to restore." |
| F6 | Panel titled "Encrypted group members" even with MLS gate off / no group | `lib/core/mls.dart:1171` | Title is "Encryption group members" unless gate is effective **and** a group exists. |
| F7 | Stored attachment JSON with `"encryption":"reviewedEncrypted"` rendered "Encrypted (reviewed)" — untrusted data asserting reviewed encryption | `lib/m04/attachments.dart:187` | `fromJson` always reads back `syntheticUnencrypted` until CP02 sets it from a reviewed engine. Covered by a unit test. |
| F8 | "Poor connection — switched to audio-only to keep the call going" — fake media adaptation; no media flows | `lib/m04/calls.dart:952` | "Poor connection (synthetic stats) — camera turned off in this preview; no audio/video media is flowing." |
| F9 | "Your place in the call is kept while we retry" — unconfirmed reconnect/media claim | `lib/m04/calls.dart:1391` | "Retrying signalling — reconnect is not confirmed yet and no audio/video media is flowing." |
| F10 | Diagnostics titled "Safe to share" — absolute safety claim | `lib/core/diagnostics.dart:335` | "Check before sharing" (subtitle already: counts/states only, preview exact text, nothing sent automatically). |
| F11 | Network-lab buttons "Voice call" / "Video call" (EN+BN) unqualified | `lib/network_lab.dart:321,340` | "Voice/Video call (signalling only)" / "ভয়েস/ভিডিও কল (শুধু সিগন্যালিং)", matching `lib/thread.dart`. |
| F12 | "Signed in (verified by server)" — a current lab session is not verified identity (no IdP) | `lib/core/auth_session.dart:289` | "Signed in (server session — not verified identity)". |
| F13 | Media ready label "Uploaded — confirmed by server" even over the synthetic transport (no bytes moved) | `lib/m04/media.dart:533` | "Confirmed by server as ready — \<transport label\>", e.g. "… — Synthetic byte transfer — no bytes moved". |
| F14 | Privacy screen absolutes: "Nothing here is shared until you turn it on", "you appear offline to everyone", "others never see typing", read-receipt cross-device behaviour as current fact | `lib/m04/advanced_chat.dart:980` ff. | Qualified as preview settings with server enforcement pending verified accounts. |

Existing copy-assertion tests updated to the honest wording:
`test/ma14_auth_test.dart` (terms notice, preview-code button, session
label), `test/m03_test.dart` + `test/m04_ma03_account_test.dart`
(preview-code button), `test/ma29_diagnostics_test.dart`
("Check before sharing"), `test/ma20_media_test.dart` (ready label
names the synthetic transport).

## 2. Claim → status matrix (verified honest, no change)

Status key: **OK-negated** = copy explicitly says not active/not
available; **OK-gated** = positive wording reachable only behind a
gate/state that cannot occur in this build (see §4); **OK-local** =
true device-local/preview behaviour, labelled as such;
**OK-future** = explicitly future/conditional ("arrives with…",
"once configured").

### E2EE / encryption
| Claim surface | Status |
|---|---|
| Settings/Help "End-to-end encryption is not active yet" (`m04/settings.dart`) | OK-negated |
| Storage "not encrypted yet — end-to-end encryption is still in review" (`m04/storage.dart`, `main.dart`, BN "এন্ড-টু-এন্ড এনক্রিপশন ছাড়া") | OK-negated EN+BN |
| "Messages and the saved queue are unencrypted" (`alpha/linked_widgets.dart`, `alpha/phone_screen.dart`) | OK-negated |
| Attachment/voice "Not encrypted — synthetic data only" (`m04/attachments.dart`, `m04/voice.dart`) | OK-negated |
| "Synthetic encoding — not encryption" / "base64 is not encryption" (`m04/storage.dart`, `m04/connected_conversation.dart`, `network_ui.dart` EN+BN "গোপন কিছু নির্ধারণ করবেন না") | OK-negated |
| Call "Call encryption is not active in this build" (`m04/calls.dart`) | OK-negated |
| MLS badge "End-to-end encrypted" / panel "Encrypted group members" (`core/mls.dart`) | OK-gated (§4) |
| Attachment "Encrypted (reviewed)" (`m04/attachments.dart`) | OK-gated, unreachable after F7 (§4) |
| App lock "does not encrypt your messages/data" (`core/secure_storage.dart`, `m04/settings.dart`) | OK-negated |
| Poll/meetup "is not end-to-end encrypted" / "never E2EE" (`m04/poll_backend.dart`, runbook strings) | OK-negated |

### Deletion / export
| Claim surface | Status |
|---|---|
| "Account deletion is not available yet — nothing is deleted" + dialog + snackbar (`m04/settings.dart`, profile BN "অ্যাকাউন্ট মোছা (এখনো পাওয়া যাচ্ছে না)") | OK-negated EN+BN |
| "Export summary (preview) … no file is created and no server export is available yet" (`m04/settings.dart`, BN "রপ্তানি সারাংশ … এখনো পাওয়া যাচ্ছে না") | OK-negated EN+BN |
| "Delete data on this device … your account is not deleted and nothing is erased from a server"; failure path never shows success | OK-local |
| Local purge on switch/sign-out/revocation copy (`m04/account.dart`, `main.dart` BN "লোকাল ডেটা মুছে ফেলা হয়েছে") | OK-local (device only, stated) |
| Message "Delete for everyone" — connected: "not wired in USB lab yet" (EN+BN); local preview dialog scopes to "every sample profile" | OK-negated / OK-local |
| "Deleted" / "Deleted for everyone." lifecycle semantics (`m04/message_lifecycle.dart`) | OK-gated: tombstone state only |
| Share/export prototype "nothing was shared" (`m04/advanced_chat.dart`) | OK-negated |
| Meetup "Export .ics" shows the generated calendar text; place follows privacy projection (`m04/spaces.dart`, `m04/meetups.dart`) | OK-local (real local text, no server export claim) |
| Diagnostics export = user-copied redacted text, "nothing is sent automatically" | OK-local |

### Push / delivery
| Claim surface | Status |
|---|---|
| "push delivery not active yet" (`m04/settings.dart`, profile BN "পুশ ডেলিভারি এখনো সক্রিয় নয়", `main.dart` BN "কৃত্রিম পুশ, এখনো ডেলিভারি নেই") | OK-negated EN+BN |
| "Registered (synthetic). No push will be delivered." / "No push provider is configured yet, so notifications will not arrive." (`m04/notifications.dart`, `m04/push_backend.dart`, `m04/attachments.dart`) | OK-negated |
| "Content-free by default … Background delivery is not active in this build"; preview opt-in warns about lock screen | OK-negated |
| Message "Accepted by server. Not yet confirmed delivered." (EN+BN "পৌঁছেছে কিনা নিশ্চিত নয়"); sending-paused "It has not been delivered." (BN "এটি এখনো পৌঁছায়নি।") | OK-negated EN+BN |
| "Delivered" / "পৌঁছেছে" labels (`core/l10n.dart`, `m04/message_lifecycle.dart`) | OK-gated: no delivered signal exists, nothing produces the state (§4) |
| Scheduled "awaiting server dispatch, not yet delivered" / "Dispatched by server (recipient delivery not confirmed)" | OK-negated |
| Reminder "Best-effort reminder — delivery is not guaranteed" | OK-negated |

### Call / media
| Claim surface | Status |
|---|---|
| "Signalling only — no audio/video media in this build. Camera is off." (EN+BN "শুধু সিগন্যালিং — এই বিল্ডে অডিও/ভিডিও মিডিয়া নেই। ক্যামেরা বন্ধ।", `call_screen.dart`, `m04/calls.dart`, `thread.dart`, `network_lab.dart` after F11) | OK-negated EN+BN |
| "Connected (signalling only — no audio or video is flowing)" (BN "সংযুক্ত (শুধু সিগন্যালিং — কোনো অডিও বা ভিডিও যাচ্ছে না)") | OK-negated EN+BN |
| Live rooms "Preview only — live rooms are not available yet. No microphone or camera permission is requested." (EN+BN) | OK-negated EN+BN |
| "Synthetic transfer — not uploaded" / "Synthetic download — no file fetched" / "Downloaded (synthetic bytes)" | OK-negated |
| Upload progress "not confirmed yet"; ready label names transport after F13; unavailable transport "Media storage not available yet" | OK-negated |
| Voice note "Synthetic voice note — no microphone recording"; recorder-unavailable errors | OK-negated |
| Camera consent "In this build no video is sent — this only changes synthetic state" | OK-negated |

### Identity / privacy settings
| Claim surface | Status |
|---|---|
| "Preview sign-in — not verified identity" (EN+BN "প্রিভিউ সাইন-ইন — যাচাই করা পরিচয় নয়") across profile/main/account/auth | OK-negated EN+BN |
| "Verified provider — not configured in this build" / "Use a passkey (prototype — not verified)" | OK-negated |
| Session label after F12 | OK-negated |
| Presence/typing/receipts after F14; blocked "on this device; server block list not published yet" | OK-local |
| Anonymous poll toggle subtitle "Needs backend support — votes are visible in this build" | OK-negated |

## 3. Docs audit

No doc edits were needed. `PRIVACY_DRAFT.md` is explicitly a draft,
states no E2EE, deletion/export preview-only, local purge ≠ server
erasure, push registration ≠ delivery, and lists unverified backend
facts as Muse 1 confirmation pending. `ALPHA_RELEASE_NOTES_DRAFT.md`
(EN and BN) lists IdP, MLS/E2EE, media bytes, call media/TURN, push
dispatch, deletion/export, signed APK and published privacy policy as
gated/not working, in both languages. `RELEASE_READINESS_MA43.md`,
`TWO_PHONE_RUNBOOK.md`, `MA15_SECURITY_STORAGE.md` and
`MA16_MLS_EVALUATION.md` likewise keep every gate blocked/labelled.
Historical milestone docs (M01–MA31) describe their own checkpoint
state and make no current product claim. `MUSE2_NEXT_REPORT.md` was
not edited (per assignment).

## 4. Scanner allowlist (exact strings, with gate)

| String | Why it cannot render as a live claim |
|---|---|
| `core/mls.dart` "End-to-end encrypted" | Badge only for `EncryptionIndicator.established` = reviewed engine + gate on + group established. |
| `core/mls.dart` "Encrypted group members" | After F6, only when MLS gate effective and group exists. |
| `m04/attachments.dart` "Encrypted (reviewed)" | Reserved enum label; no path sets `reviewedEncrypted` (F7). |
| `m04/message_lifecycle.dart` "Delivered", "Delivered to recipient device." | State semantics; contract has no delivered signal, nothing produces it. |
| `core/l10n.dart` "Delivered", "পৌঁছেছে" | String-table labels for the same unreachable state. |
| `core/l10n.dart` "delivered" | Map key in both tables, not rendered copy. |
| `core/release.dart` "reviewed E2EE (MLS)" | Release-gate name; status `blocked` in the same entry. |

Removing any gate above requires removing its allowlist entry and
re-auditing the copy in the same change.

## 5. Residual limits (not claimed fixed)

- The scanner is lexical: it catches claim phrases in `lib/` string
  literals, not misleading icons, layout, or server-supplied text.
  Server error text is already genericised elsewhere (MA53/MA62).
- Several deep screens remain English-only (auth body, advanced
  privacy, settings dialogs); their EN copy is audited above, and no
  BN claim exists there to audit. BN chrome that does exist was
  checked and is negated where the EN is.
- "Trusted" device chips and signed-device-approval copy describe the
  synthetic-lab device flow and are labelled "(synthetic lab)" at the
  profile entry point; they are not a verified-identity claim.
- This audit changes copy (and one deserialization guard, F7) only.
  It does not make any gated capability work, and no gate in
  `core/release.dart` flips because of it.
