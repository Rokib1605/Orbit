# Adda lock ordering (REV-03, 2026-12-25)

Purpose: every multi-lock path takes locks in one global order, so
no deadlock cycle exists. Advisory-lock namespaces are two-int keys
`(namespace, hashtext(id))`; hashtext collisions only add harmless
extra serialization between unrelated ids, never incorrectness.
PGlite tests serialize transactions, so parallelism is established
by this design + code inspection, not by local concurrency tests;
real-PostgreSQL CI should add a parallel lock test before scale-up.

## Namespaces

| Namespace | Key | Held by | Meaning |
|---|---|---|---|
| 246187101 | — (single bigint) | migrate() | migration serialization |
| 246187102 | hashtext(accountId) | relationships | friend/block/room graph, per account, sorted |
| 246187103 | hashtext(accountId) | sessions.deviceMutation, device-approval review/decide/claim | one account's device set |
| 246187104 | hashtext(len(issuer):issuer+subject) | enrollment bindDevice, device-approval request/claim | one IdP identity |
| 246187105 | hashtext(thumbprint) | enrollment bindDevice, device-approval request/claim | one device key |

## Global order

1. Identity lock (246187104), then thumbprint lock (246187105),
   then account-device lock (246187103). Enrollment bindDevice
   takes 104→105 only; device-approval claim takes 104→105→103;
   request takes 104→105; review/decide take 103 only;
   rename/revoke take 103 only. No path takes 103 then 104/105.
2. Graph account locks (246187102) in sorted account-id order,
   covering every account whose friend/block state the op reads
   (invite: issuer; accept/block/unblock/transfer: pair; create:
   all members; addMember: peeked roster + new member, with the
   revision check failing safe if the roster moved). Profile reads
   take the shared variant for its own account.
3. Row locks after advisory locks: room row (`FOR UPDATE` in
   create/addMember/transfer, `FOR SHARE` in delivery/attachments/
   MLS), then member/friend/block/invite rows. Block closes direct
   rooms (room row update) while holding the pair's graph locks;
   delivery/attachment/MLS paths holding room `FOR SHARE` never
   wait on graph locks, so they always complete and release.
4. Account row locks (`orbit_accounts ... FOR NO KEY UPDATE`) in
   attachment reserve/grant and MLS claim serialize per-account
   quotas. Those paths then take room/device/package row locks and
   never wait on graph/identity locks, so they cannot cycle with
   relationships or enrollment.
5. MLS group/member row locks (`queueDeviceRevocation`,
   commit) are taken under the account-device lock (revoke) or
   after room-share + device-share locks (commit), in room-id
   order for revocation. Commit locks added devices sorted by id
   before the group row, matching revocation's device-before-group
   order.

## What changed in REV-03

- Relationships: one global graph lock → sorted per-account locks;
  profile shared lock; invite expiry sweep scoped to the issuer.
- Enrollment/device-approval: one global device lock → scoped
  identity/thumbprint/account-device locks above. Note the old
  global lock (single-bigint 246187103) never actually conflicted
  with deviceMutation's two-int (246187103, hashtext) lock, so
  approval-vs-revoke serialization now genuinely holds via the
  shared account-device key, with row locks as backstop.
- MLS claim: claimer account row lock serializes drain-cap
  accounting across the claimer's devices.
- Attachment grant: account row lock (same as reserve) serializes
  the live-grant cap.

Deferred: delivery per-room locks and scheduled/worker locks were
already scoped; a real-PostgreSQL parallel deadlock test is owed
in CI (no Docker/PostgreSQL on the Muse 1 machine).
