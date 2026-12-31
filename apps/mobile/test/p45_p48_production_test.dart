import 'package:orbit/core/production_p45.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final t0 = DateTime.utc(2026, 12, 29, 12);

  test('P45 role policy protects owner and limits grants', () {
    expect(
      GroupRolePolicy.canRemove(
        actor: GroupRole.admin,
        target: GroupRole.owner,
        isSelf: false,
      ),
      isFalse,
    );
    expect(
      GroupRolePolicy.canRemove(
        actor: GroupRole.admin,
        target: GroupRole.member,
        isSelf: false,
      ),
      isTrue,
    );
    expect(
      GroupRolePolicy.canGrant(
        actor: GroupRole.admin,
        granted: GroupRole.admin,
      ),
      isFalse,
    );
    expect(
      GroupRolePolicy.canGrant(
        actor: GroupRole.owner,
        granted: GroupRole.admin,
      ),
      isTrue,
    );
    expect(GroupRolePolicy.canModerate(GroupRole.member), isFalse);
  });

  test('P46 invite expiry, exhaustion and revoke refuse', () {
    final exp = t0.add(const Duration(days: 7));
    expect(
      InvitePolicy.validSpec(createdAt: t0, expiresAt: exp, maxUses: 5),
      isTrue,
    );
    expect(
      InvitePolicy.validSpec(
        createdAt: t0,
        expiresAt: t0.add(const Duration(days: 31)),
        maxUses: 5,
      ),
      isFalse,
    );
    expect(
      InvitePolicy.canRedeem(
        expiresAt: exp,
        maxUses: 5,
        usedCount: 5,
        now: t0,
        revoked: false,
      ),
      isFalse,
    );
    expect(
      InvitePolicy.canRedeem(
        expiresAt: exp,
        maxUses: 5,
        usedCount: 0,
        now: exp,
        revoked: false,
      ),
      isFalse,
    );
    expect(
      InvitePolicy.canRedeem(
        expiresAt: exp,
        maxUses: 5,
        usedCount: 0,
        now: t0,
        revoked: true,
      ),
      isFalse,
    );
  });

  test('P47 backup manifest shape validation', () {
    final good = [(name: 'a.db', sha256Hex: 'a' * 64, bytes: 10)];
    expect(BackupManifestValidator.valid(version: 1, entries: good), isTrue);
    expect(
      BackupManifestValidator.valid(
        version: 1,
        entries: [(name: '../evil', sha256Hex: 'a' * 64, bytes: 1)],
      ),
      isFalse,
    );
    expect(
      BackupManifestValidator.valid(
        version: 1,
        entries: [(name: 'a.db', sha256Hex: 'XYZ', bytes: 1)],
      ),
      isFalse,
    );
    expect(BackupManifestValidator.valid(version: 2, entries: good), isFalse);
  });

  test('P48 data saver blocks metered auto-download', () {
    expect(
      DataSaverPolicy.mayAutoDownload(
        network: NetworkKind.metered,
        kind: DownloadKind.photo,
        bytes: 1000,
        dataSaverOn: false,
      ),
      isFalse,
    );
    expect(
      DataSaverPolicy.mayAutoDownload(
        network: NetworkKind.unmetered,
        kind: DownloadKind.photo,
        bytes: 1000,
        dataSaverOn: false,
      ),
      isTrue,
    );
    expect(
      DataSaverPolicy.mayAutoDownload(
        network: NetworkKind.unmetered,
        kind: DownloadKind.video,
        bytes: 999 * 1024 * 1024,
        dataSaverOn: false,
      ),
      isFalse,
    );
    expect(
      DataSaverPolicy.mayAutoDownload(
        network: NetworkKind.metered,
        kind: DownloadKind.voice,
        bytes: 1000,
        dataSaverOn: true,
      ),
      isTrue,
    );
  });
}
