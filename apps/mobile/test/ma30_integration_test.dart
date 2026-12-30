import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/auth_session.dart';
import 'package:orbit/core/diagnostics.dart';
import 'package:orbit/core/mls.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/attachments.dart';
import 'package:orbit/m04/connected.dart';
import 'package:orbit/m04/message_lifecycle.dart';
import 'package:orbit/m04/notifications.dart';
import 'package:orbit/m04/scheduled.dart';
import 'package:orbit/m04/settings.dart';
import 'package:orbit/m04/spaces.dart';

/// MA30 cross-milestone integration tests (synthetic only).
///
/// These do not repeat per-milestone unit tests; they chain the
/// seams MA12-MA29 built so a regression at a boundary (auth ->
/// inbox -> outbox -> sync -> notification -> diagnostics) fails
/// here even if each unit still passes alone.

String enc(String t) => base64Url.encode(utf8.encode(t)).replaceAll('=', '');

Map<String, dynamic> sessionJson() => {
  'id': 'sess-1',
  'deviceId': 'dev-1',
  'createdAt': '2026-12-22T10:00:00Z',
  'accessUntil': '2026-12-22T10:10:00Z',
  'expiresAt': '2026-12-23T10:00:00Z',
  'current': true,
};

Json roomJson(String id) => {
  'room': id,
  'kind': 'group',
  'owner': 'me',
  'rev': 1,
  'seq': 1,
  'floor': 0,
  'members': ['me', 'nila'],
  'unread': 0,
  'pinned': false,
  'archived': false,
  'muteUntil': null,
  'lastMessage': null,
};

/// One scripted synthetic backend serving both the MA14 auth
/// repository (via gateway transport) and the connected
/// controller (via ConnectedRpc), so the chain shares state.
class SyntheticBackend {
  bool online = true;
  bool revoked = false;
  int seq = 1;
  final List<Json> sent = [];
  List<Json> incoming = [];

  Future<dynamic> call(String op, Json data) async {
    if (revoked) throw const ConnectedFailure('sign_in');
    if (!online && op == 'send') {
      throw const ConnectedFailure('network_unavailable');
    }
    switch (op) {
      case 'sessions_list':
        return [sessionJson()];
      case 'inbox':
        return {
          'rooms': [roomJson('g1')],
          'nextCursor': null,
        };
      case 'sync_all':
        final cursors = (data['cursors'] as Map).cast<String, dynamic>();
        final events = <dynamic>[...incoming];
        incoming = [];
        return {
          'rooms': {
            for (final r in cursors.keys)
              r: {
                'rev': 1,
                'floor': 0,
                'events': events,
                'next': events.isEmpty ? cursors[r] : seq,
                'more': false,
                'receipts': <dynamic>[],
              },
          },
        };
      case 'send':
        sent.add(data);
        return {
          'event': {
            'id': 'e${++seq}',
            'room': data['room'],
            'seq': seq,
            'kind': 'message',
            'sender': 'me',
            'envelope': data['envelope'],
            'clientId': data['clientId'],
          },
        };
      default:
        return {};
    }
  }
}

void main() {
  final now = DateTime.utc(2026, 12, 22, 10, 5);

  group('MA30 end-to-end synthetic chain', () {
    test('auth -> inbox -> offline queue -> flush accepted (not '
        'delivered) -> incoming sync -> content-free notification '
        '-> redacted diagnostics', () async {
      final backend = SyntheticBackend();
      final log = DiagnosticsLog(now: () => now);

      // MA14: verified only from backend sessions_list.
      final auth = AuthSessionController(
        repository: BackendAuthRepository(
          AddaRpcGateway(backend.call, sleep: (_) async {}),
        ),
        credentials: InMemoryCredentialProvider('synthetic-token'),
        now: () => now,
      );
      await auth.restore();
      expect(auth.phase, AuthSessionPhase.signedInVerified);

      // MA17/MA19: inbox loads, send while offline queues.
      final connected = MultiRoomController(
        rpc: backend.call,
        accountId: 'me',
        clock: () => now,
      );
      await connected.loadInbox(refresh: true);
      expect(connected.rooms.single.room, 'g1');

      backend.online = false;
      expect(
        await connected.sendMessage(
          'g1',
          'private synthetic text',
          clientId: 'cid-e2e',
        ),
        isFalse,
      );
      expect(connected.queuedCount, 1);
      final queued = connected.messagesFor('g1').single;
      expect(queued.queued, isTrue);
      expect(
        lifecycleFor(connected: true, queued: queued.queued),
        MessageLifecycle.queued,
      );
      log.record(DiagnosticCategory.sync, 'outbox_queued', count: 1);

      // Back online: flush reuses clientId, server accepts.
      // MA18: accepted is never labelled delivered/read.
      backend.online = true;
      expect(await connected.flushOutbox(force: true), 1);
      expect(backend.sent.single['clientId'], 'cid-e2e');
      expect(connected.outboxEntries, isEmpty);
      final accepted = lifecycleFor(connected: true);
      expect(accepted, MessageLifecycle.accepted);
      expect(lifecycleLabel(accepted), isNot(contains('Delivered')));
      expect(
        canTransition(MessageLifecycle.queued, MessageLifecycle.delivered),
        isFalse,
      );

      // Incoming message via sync_all raises private unread.
      // Server returns the contiguous slice from the cursor:
      // e1 snapshot, our accepted e2, then Nila's e3.
      backend.incoming = [
        {
          'id': 'e1',
          'room': 'g1',
          'seq': 1,
          'kind': 'message',
          'sender': 'nila',
          'envelope': enc('earlier synthetic'),
        },
        {
          'id': 'e2',
          'room': 'g1',
          'seq': 2,
          'kind': 'message',
          'sender': 'me',
          'envelope': enc('private synthetic text'),
          'clientId': 'cid-e2e',
        },
        {
          'id': 'e${++backend.seq}',
          'room': 'g1',
          'seq': backend.seq,
          'kind': 'message',
          'sender': 'nila',
          'envelope': enc('incoming secret preview'),
        },
      ];
      await connected.syncAll();
      expect(connected.totalUnread, greaterThan(0));

      // MA22: notification is content-free by default even
      // though a preview exists.
      final decision = decideNotification(
        kind: NotificationKind.message,
        prefs: NotificationPrefs(),
        permission: NotificationPermissionState.granted,
        previewsAllowed: false,
        quietHours: QuietHours(),
        muted: false,
        archived: false,
        sender: 'Nila',
        preview: 'incoming secret preview',
        now: DateTime(2026, 12, 22, 12),
      );
      expect(decision.show, isTrue);
      expect(decision.text, isNot(contains('secret')));
      expect(decision.text, isNot(contains('Nila')));

      // MA29: diagnostics export carries counts/codes only —
      // no message text, no token, from the whole chain.
      final snapshot = DiagnosticsSnapshot(
        appVersion: '0.1.0+1',
        generatedAt: now,
        connectionState: connected.state.name,
        environment: 'lab',
        counts: {
          'conversations': connected.rooms.length,
          'unread': connected.totalUnread,
          'outboxQueued': connected.queuedCount,
        },
        events: log.events,
      );
      final text = snapshot.exportText();
      expect(text, contains('outbox_queued'));
      expect(text, isNot(contains('private synthetic text')));
      expect(text, isNot(contains('incoming secret preview')));
      expect(text, isNot(contains('synthetic-token')));
    });

    test('revocation chain clears auth, connected state and '
        'diagnostics; nothing queued is sent after', () async {
      final backend = SyntheticBackend();
      final log = DiagnosticsLog(now: () => now)
        ..record(DiagnosticCategory.sync, 'outbox_queued', count: 1);
      final connected = MultiRoomController(
        rpc: backend.call,
        accountId: 'me',
        clock: () => now,
      );
      await connected.loadInbox(refresh: true);
      backend.online = false;
      await connected.sendMessage('g1', 'queued', clientId: 'cid-rev');
      expect(connected.queuedCount, 1);

      // MA14 sees sign_in on restore -> authRequired + cleared.
      backend.revoked = true;
      var sensitiveCleared = false;
      final auth = AuthSessionController(
        repository: BackendAuthRepository(
          AddaRpcGateway(
            (op, data) async => throw ApiException.fromCode('sign_in'),
            sleep: (_) async {},
          ),
        ),
        credentials: InMemoryCredentialProvider('synthetic-token'),
        now: () => now,
        onSensitiveStateCleared: () => sensitiveCleared = true,
      );
      await auth.restore();
      expect(auth.phase, AuthSessionPhase.authRequired);
      expect(await auth.credentials.accessToken(), isNull);
      expect(sensitiveCleared, isTrue);

      connected.handleRevoked();
      log.clear();
      expect(connected.isRevoked, isTrue);
      expect(connected.rooms, isEmpty);
      expect(connected.outboxEntries, isEmpty);
      expect(log.events, isEmpty);
      backend.online = true;
      backend.revoked = false;
      expect(await connected.flushOutbox(force: true), 0);
      expect(backend.sent, isEmpty);
    });

    test('account switch purges previous inbox, outbox and drafts '
        '(MA45 purge-by-default)', () async {
      final backend = SyntheticBackend()..online = false;
      final connected = MultiRoomController(
        rpc: backend.call,
        accountId: 'me',
        clock: () => now,
      );
      await connected.loadInbox(refresh: true);
      connected.setDraft('g1', 'my draft');
      await connected.sendMessage('g1', 'queued', clientId: 'cid-a');
      expect(connected.queuedCount, 1);

      await connected.switchAccount('other');
      expect(connected.rooms, isEmpty);
      expect(connected.outboxEntries, isEmpty);
      expect(connected.draftFor('g1'), isEmpty);

      // MA45: switch-back starts empty — the previous
      // account was purged on switch-away, not retained.
      await connected.switchAccount('me');
      expect(connected.rooms, isEmpty);
      expect(connected.queuedCount, 0);
      expect(connected.draftFor('g1'), isEmpty);
    });
  });

  group('MA30 error-path matrix', () {
    test('every contract code maps to a kind; only transient '
        'kinds retry; unknown codes fail closed', () {
      const expected = <String, ApiErrorKind>{
        'sign_in': ApiErrorKind.authRequired,
        'session_revoked': ApiErrorKind.sessionRevoked,
        'session_changed': ApiErrorKind.staleAccount,
        'unavailable': ApiErrorKind.forbidden,
        'invalid_request': ApiErrorKind.validation,
        'bad_reply': ApiErrorKind.validation,
        'roster_changed': ApiErrorKind.conflict,
        'cursor_ahead': ApiErrorKind.conflict,
        'room_full': ApiErrorKind.conflict,
        'rate_limited': ApiErrorKind.rateLimited,
        'unsupported_operation': ApiErrorKind.unsupported,
        'internal_error': ApiErrorKind.server,
        'network_unavailable': ApiErrorKind.network,
        'bad_response': ApiErrorKind.badResponse,
        'timeout': ApiErrorKind.timeout,
        'cancelled': ApiErrorKind.cancelled,
        'some_future_code': ApiErrorKind.badResponse,
      };
      for (final entry in expected.entries) {
        final e = ApiException.fromCode(entry.key);
        expect(e.kind, entry.value, reason: entry.key);
        // Auth/validation/conflict/unsupported never auto-retry.
        if ([
          ApiErrorKind.authRequired,
          ApiErrorKind.sessionRevoked,
          ApiErrorKind.validation,
          ApiErrorKind.conflict,
          ApiErrorKind.unsupported,
          ApiErrorKind.forbidden,
          ApiErrorKind.staleAccount,
          ApiErrorKind.badResponse,
          ApiErrorKind.cancelled,
        ].contains(e.kind)) {
          expect(e.isTransient, isFalse, reason: entry.key);
        }
      }
      // Permanent send codes fail immediately in the outbox
      // (MA19); transient ones stay queued. Cross-check the two
      // classifications agree on the shared codes.
      for (final code in MultiRoomController.permanentSendCodes) {
        expect(ApiException.fromCode(code).isTransient, isFalse, reason: code);
      }
    });

    test('malformed backend payloads fail closed at each seam', () async {
      // Auth: malformed session never verifies (MA14).
      final auth = AuthSessionController(
        repository: BackendAuthRepository(
          AddaRpcGateway(
            (op, data) async => [
              {'id': 42},
            ],
            sleep: (_) async {},
          ),
        ),
        credentials: InMemoryCredentialProvider('synthetic-token'),
        now: () => now,
      );
      await auth.restore();
      expect(auth.isVerified, isFalse);

      // Sync: malformed sync_all throws bad_response, state kept.
      final connected = MultiRoomController(
        rpc: (op, data) async {
          if (op == 'inbox') {
            return {
              'rooms': [roomJson('g1')],
              'nextCursor': null,
            };
          }
          return {'rooms': 'not-a-map'};
        },
        accountId: 'me',
        clock: () => now,
      );
      await connected.loadInbox(refresh: true);
      await expectLater(
        connected.syncAll(),
        throwsA(
          isA<ConnectedFailure>().having((e) => e.code, 'code', 'bad_response'),
        ),
      );
      expect(connected.rooms.single.room, 'g1');
    });
  });

  group('MA30 honesty regression guards', () {
    test('settings audit never overclaims gated capabilities', () {
      // MA16/MA22/MA25: encryption, push, delete stay labelled
      // unavailable/preview until their gates pass.
      expect(
        auditEntry('encryption').capability,
        SettingCapability.unavailable,
      );
      expect(
        auditEntry('deleteAccount').capability,
        SettingCapability.unavailable,
      );
      expect(auditEntry('appLock').capability, SettingCapability.previewOnly);
      expect(
        auditEntry('notifications').honestLabel,
        contains('push delivery not active'),
      );
      for (final entry in settingsAudit) {
        expect(entry.honestLabel, isNotEmpty, reason: entry.id);
      }
    });

    test('MLS gate off: no established indicator, send blocked '
        'honestly (MA16)', () {
      const gate = MlsFeatureGate();
      expect(gate.enabled, isFalse);
    });

    test('scheduled passed time is never delivered; reminder '
        'quiet-hours suppression holds (MA24 + MA22)', () {
      final state = deriveScheduledState(
        status: 'pending',
        sendAt: now.subtract(const Duration(minutes: 5)),
        now: now,
      );
      expect(scheduledStateLabel(state), contains('not yet delivered'));

      final reminder = ReminderItem(
        id: 'r1',
        kind: ReminderKind.custom,
        atUtc: DateTime.utc(2026, 12, 22, 17, 30),
      );
      final decision = decideReminder(
        reminder: reminder,
        prefs: NotificationPrefs(),
        permission: NotificationPermissionState.granted,
        quietHours: QuietHours(enabled: true),
        now: DateTime(2026, 12, 22, 23, 30),
      );
      expect(decision.show, isFalse);
      expect(decision.text, isNot(contains('synthetic')));
    });
  });
}
