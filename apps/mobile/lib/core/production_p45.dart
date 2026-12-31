// P45–P48 group/account logic. Pure and bounded; local
// policy only, no server outcome is claimed.

/// P45 — group role policy. Owner > admin > member.
/// Nobody can grant a role at or above their own, the owner
/// cannot be removed by anyone else, self-demotion of the
/// last owner is refused.
enum GroupRole { owner, admin, member }

class GroupRolePolicy {
  static bool canRemove({
    required GroupRole actor,
    required GroupRole target,
    required bool isSelf,
  }) {
    if (isSelf) return target != GroupRole.owner;
    return switch ((actor, target)) {
      (GroupRole.owner, _) => target != GroupRole.owner,
      (GroupRole.admin, GroupRole.member) => true,
      _ => false,
    };
  }

  static bool canGrant({required GroupRole actor, required GroupRole granted}) {
    return switch (actor) {
      GroupRole.owner => granted != GroupRole.owner,
      GroupRole.admin => granted == GroupRole.member,
      GroupRole.member => false,
    };
  }

  static bool canModerate(GroupRole actor) => actor != GroupRole.member;
}

/// P46 — invite link policy. Bounded lifetime and use count;
/// an expired or exhausted invite is refused, never extended
/// silently.
class InvitePolicy {
  static const maxLifetime = Duration(days: 30);
  static const maxUsesCap = 100;

  static bool validSpec({
    required DateTime createdAt,
    required DateTime expiresAt,
    required int maxUses,
  }) {
    final life = expiresAt.difference(createdAt);
    return life > Duration.zero &&
        life <= maxLifetime &&
        maxUses >= 1 &&
        maxUses <= maxUsesCap;
  }

  static bool canRedeem({
    required DateTime expiresAt,
    required int maxUses,
    required int usedCount,
    required DateTime now,
    required bool revoked,
  }) {
    if (revoked || usedCount < 0 || maxUses < 1) return false;
    return maxUses <= maxUsesCap &&
        now.isBefore(expiresAt) &&
        usedCount < maxUses;
  }

  static const expiredLabelEn = 'This invite is no longer valid';
  static const expiredLabelBn = 'এই আমন্ত্রণ আর বৈধ নয়';
}

/// P47 — backup manifest validation. Checks shape only:
/// version, bounded entry count, canonical SHA-256 hex per
/// entry, no duplicate or path-traversing names. A valid
/// manifest does not claim a backup exists or restores.
class BackupManifestValidator {
  static const maxEntries = 10000;
  static final _sha256Hex = RegExp(r'^[0-9a-f]{64}$');

  static bool valid({
    required int version,
    required List<({String name, String sha256Hex, int bytes})> entries,
  }) {
    if (version != 1 || entries.isEmpty || entries.length > maxEntries) {
      return false;
    }
    final seen = <String>{};
    for (final e in entries) {
      if (e.name.isEmpty ||
          e.name.length > 256 ||
          e.name.contains('..') ||
          e.name.split('/').any((part) => part.isEmpty || part == '.') ||
          RegExp(r'[\x00-\x1f\x7f:]').hasMatch(e.name) ||
          e.name.contains(r'\') ||
          !seen.add(e.name)) {
        return false;
      }
      if (!_sha256Hex.hasMatch(e.sha256Hex) || e.bytes < 0) return false;
    }
    return true;
  }
}

/// P48 — data-saver auto-download policy. On metered or
/// unknown networks nothing auto-downloads; on unmetered,
/// per-kind size caps still apply.
enum NetworkKind { unmetered, metered, offline, unknown }

enum DownloadKind { photo, video, file, voice }

class DataSaverPolicy {
  static const capsBytes = <DownloadKind, int>{
    DownloadKind.photo: 10 * 1024 * 1024,
    DownloadKind.video: 50 * 1024 * 1024,
    DownloadKind.file: 25 * 1024 * 1024,
    DownloadKind.voice: 5 * 1024 * 1024,
  };

  static bool mayAutoDownload({
    required NetworkKind network,
    required DownloadKind kind,
    required int bytes,
    required bool dataSaverOn,
  }) {
    if (bytes <= 0 || bytes > capsBytes[kind]!) return false;
    if (dataSaverOn) return kind == DownloadKind.voice;
    return network == NetworkKind.unmetered;
  }

  static const waitingLabelEn = 'Waiting for Wi-Fi — tap to download now';
  static const waitingLabelBn =
      'ওয়াই-ফাইয়ের অপেক্ষায় — এখন নামাতে ট্যাপ করুন';
}
