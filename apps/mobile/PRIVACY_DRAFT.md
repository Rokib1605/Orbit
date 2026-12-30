# Adda — Privacy Policy (DRAFT, MA43; MA46 honesty update)

**Draft only — not published, not in effect, not legal advice.**
Do not link this from a store listing. It describes the current
preview/lab build truthfully so the owner can review, correct
and publish a real policy before any public release. Bracketed
items are placeholders the owner must fill; retention and
backend statements marked unverified must be confirmed with
Muse 1 (backend owner) before publication.

Last updated: [OWNER TO SET on publication]
Contact: [OWNER TO PROVIDE privacy contact email/address]
Operator: [OWNER TO PROVIDE legal name / entity, if any]

## Current status of the app

Adda is a preview under development. Current builds are for
synthetic/lab testing with fictional accounts and fictional
messages. **Do not use real accounts, real phone numbers or
real private conversations in preview/lab builds.** Production
use is not approved: the app fails closed for production
unless explicitly approved by the owner, and core messaging
is gated off outside the lab (staging requires a synthetic-
data acknowledgement; production is hard-off).

## Encryption — no end-to-end encryption claim

**Adda does not currently provide end-to-end encryption.**
The MLS encryption work is behind a feature flag (`a05`) that
is off by default and lab-only, and no reviewed MLS library
is integrated in this build. Messages sent in lab/synthetic
mode should be treated as visible to the lab server operator.
We will not claim end-to-end encryption until a reviewed
implementation ships and this policy is updated.

## Data the preview/lab build handles

- **Synthetic account/session data**: fictional identifiers,
  session and device records (device label, session times)
  needed to sign in to the lab backend and manage devices.
  Verified identity (IdP) is not configured; preview sign-in
  is not verified identity.
- **Synthetic message content**: fictional messages, drafts
  and queued (outbox) messages. Drafts/queued messages stay
  on the device while core messaging is gated. Local preview
  storage is ordinary app-private storage and is **not**
  encrypted at rest in this build — another reason to use
  fictional data only. Android backup is disabled
  (`allowBackup="false"` in the generated shell).
- **Push registration (flag `a07`, off by default)**: only
  if that flag is enabled in a lab build may a push token be
  registered with the lab server. The raw token is sent to
  the server solely so it can be hashed for registration;
  per the backend contract it is **hash-only at rest
  server-side**, and the client does **not persist the raw
  token and does not retain it in memory after registration
  completes** (provider/registration state only). No push
  provider dispatch exists yet, so notifications do not
  arrive — registration is not a promise of delivery. When
  a provider lands, push payloads are designed to be
  **content-free wake-ups only** — never message text.
  Unregister is attempted on explicit unregister and,
  best-effort where wired, on sign-out, `logout_all`,
  revocation and account switch; a failed unregister may
  leave the server-side hash registration in place until
  server cleanup. [How long the token hash is retained, and
  exactly when it is deleted on unregister / `logout_all` /
  revocation: **Muse 1 confirmation pending** — UNVERIFIED
  from the Android tree; do not publish a retention period
  until confirmed.]
- **Diagnostics (only if you export/share them)**: counts-and-
  states only, passed through a redactor (tokens, keys,
  message text, exact location, emails are stripped).
  Nothing is sent automatically; export is user-initiated.
- **No analytics or advertising SDKs** are included in the
  Android app's declared dependencies at this draft.
  [Transitive dependencies / backend logging: owner + Muse 1
  to confirm before publication.]

Permissions (camera, microphone, notifications, etc.) are not
declared in the current generated manifest; each will be
requested at runtime only with its feature and explained
before use. See `RELEASE_READINESS_MA43.md` §2.

## Deletion, logout, local purge and export

- **Account deletion is preview-only / not available yet.**
  Muse 1 has confirmed there is **no deletion contract** in
  this build: there is no server deletion operation, and the
  in-app "Delete account" flow explains this and **deletes
  nothing**. A real deletion path (in-app and web) must
  exist before public release. [Owner/Muse 1: contract +
  timeline.]
- **Export is preview-only.** "Export summary (preview)"
  shows preview counts of data on this device only (no
  message text), **creates no file**, and there is **no
  server export and no export contract** in this build. It
  must not be described as exporting your data.
- **Local purge is not server erasure.** "Delete data on
  this device" (where offered) and any sign-out purge remove
  local data from that device only; they do not delete the
  account, messages, or anything on a server, and they are
  not a substitute for account deletion.
- **Purge-by-default on switch / sign-out / revocation**
  (MA45 implementing): local account data is to be purged
  by default when switching accounts, signing out, or when
  a session is revoked, so one account's local data does
  not carry into the next session on the device. Push
  unregister is attempted best-effort as part of those
  transitions where wired (see push above). [MA45
  implementation + verification in the release build still
  in progress — re-check this statement against the shipped
  build before publication; until then do not rely on
  purge-by-default as a guarantee.]
- **Logout everywhere (`logout_all`)** ends all sessions for
  the account and, per the backend contract, deletes push
  registrations server-side; the app also unregisters push
  best-effort first where wired. It does not delete the
  account or messages. [Backend behaviour UNVERIFIED from
  Android tree; token-hash retention/deletion timing is
  Muse 1 confirmation pending.]
- Retention periods for lab data: [OWNER/Muse 1 TO SET —
  e.g. lab databases wiped on a stated schedule.]

## Children, rights, changes

- Target audience / minimum age: [OWNER TO SET; complete
  Play target-audience declaration consistently.]
- Depending on where users live, rights to access, correct,
  delete and export personal data may apply; the contact
  above is the route once published. [Owner/legal review.]
- Material changes will be announced in-app and in this
  policy before they take effect for a public release.

## Before this draft can be published

1. Owner fills contact/operator/retention/audience items and
   gets appropriate legal review for the launch regions.
2. Muse 1 confirms backend facts: push-token hash-only
   storage, **token-hash retention period and deletion on
   unregister / `logout_all` / revocation**, logging,
   retention, and the deletion/export contracts (neither
   exists yet — both are preview-only above).
3. MA45 purge-by-default on account switch / sign-out /
   revocation is finished and verified in the release
   build, including best-effort push unregister wiring on
   those paths and honest failure behaviour when unregister
   cannot be confirmed; verify the raw push token is not
   persisted client-side or retained after registration
   (storage, logs and diagnostics included).
4. Deletion and export either ship for real (contract +
   in-app/web paths, file actually produced for export) or
   every preview-only statement above stays exactly as
   honest in the published policy and in-app copy; local
   purge must never be presented as server erasure.
5. IdP, MLS/E2EE, push provider/dispatch, TURN and
   object-store decisions land, flag `a07` state for the
   release build is decided, and every statement above is
   re-checked against the actual release build
   (merged-manifest permissions, SDK list, data-safety
   form must match).
6. Publish at a stable public URL; link it in the store
   listing and in-app.
