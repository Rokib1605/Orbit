import 'client.dart';

Never _bad() => throw const NetworkFailure('bad_response');

final _uuid = RegExp(r'^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$');

String _id(Object? value) =>
    value is String && _uuid.hasMatch(value) ? value : _bad();

DateTime _time(Object? value) {
  if (value is! String) _bad();
  final parsed = DateTime.tryParse(value);
  if (parsed == null || !parsed.isUtc || parsed.toIso8601String() != value) {
    _bad();
  }
  return parsed;
}

DateTime? _optionalTime(Object? value) => value == null ? null : _time(value);

String? _text(Object? value) => value is String? ? value : _bad();

/// A server-issued session descriptor. Credentials never enter this model.
final class AccountSession {
  final String id;
  final String deviceId;
  final DateTime createdAt;
  final DateTime accessUntil;
  final DateTime expiresAt;
  final bool current;

  AccountSession._(Json row)
    : id = _id(row['id']),
      deviceId = _id(row['deviceId']),
      createdAt = _time(row['createdAt']),
      accessUntil = _time(row['accessUntil']),
      expiresAt = _time(row['expiresAt']),
      current = row['current'] == true {
    if (accessUntil.isAfter(expiresAt) || !expiresAt.isAfter(createdAt)) {
      _bad();
    }
  }
}

final class AccountDevice {
  final String id;
  final String? label;
  final bool current;
  final DateTime createdAt;
  final DateTime? revokedAt;
  final DateTime? lastSeenAt;
  final String? keyThumbprint;

  AccountDevice._(Json row)
    : id = _id(row['id']),
      label = _text(row['label']),
      current = row['current'] == true,
      createdAt = _time(row['createdAt']),
      revokedAt = _optionalTime(row['revokedAt']),
      lastSeenAt = _optionalTime(row['lastSeenAt']),
      keyThumbprint = _text(row['keyThumbprint']) {
    if (current && revokedAt != null) _bad();
  }
}

List<T> _snapshot<T>(Object? value, T Function(Json) parse) {
  if (value is! List) _bad();
  final ids = <String>{};
  final rows = <T>[];
  var current = 0;
  for (final item in value) {
    if (item is! Json || item['current'] is! bool) _bad();
    if (!ids.add(_id(item['id']))) _bad();
    if (item['current'] == true) current++;
    rows.add(parse(item));
  }
  if (current != 1) _bad();
  return List<T>.unmodifiable(rows);
}

/// Import this extension alongside client.dart. Account identity always
/// comes from the transport credential, never from caller-supplied IDs.
extension SessionManagement on NetworkClient {
  Future<List<AccountSession>> listSessions() async =>
      _snapshot(await call('sessions_list'), AccountSession._);

  Future<List<AccountDevice>> listDevices() async =>
      _snapshot(await call('devices'), AccountDevice._);

  /// Select a different active device. Server-side checks remain authoritative.
  Future<DateTime> revokeOtherDevice(AccountDevice device) async {
    if (device.current || device.revokedAt != null) {
      throw const NetworkFailure('invalid_request');
    }
    final result = await call('device_revoke', {'id': device.id});
    if (result is! Json || result['id'] != device.id) _bad();
    return _time(result['revokedAt']);
  }

  /// Close this client even if confirmation is lost. Only a successful return
  /// confirms global logout. The caller must also erase persisted credentials.
  Future<int> logoutAll() async {
    try {
      final result = await call('logout_all');
      if (result is! Json) _bad();
      final ended = result['ended'];
      if (ended is! int || ended < 1) _bad();
      return ended;
    } finally {
      close();
    }
  }
}
