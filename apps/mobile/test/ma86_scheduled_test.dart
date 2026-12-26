// MA86 — scheduled messages honesty/Bangla audit.
//
// Pins: state labels render EN/BN at display time (English
// byte-identical to scheduledStateLabel) and never claim
// sent/delivered before server dispatch; local-preview and
// offline-queued states say so in both languages; unknown
// server statuses / error codes are generic, raw values never
// echoed; time-zone label names Dhaka only when the device
// zone is Dhaka, with Bengali digits; cancel/reschedule are
// offered only in states where they mean something, unknown
// ids fail honestly, rescheduling at the pending cap works;
// offline intents are visible/cancellable and retry on
// refresh; generation guards stop purge-crossing work from
// resurrecting intents; 360x720 large-text targets >=48dp
// with semantics.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m03/components/design.dart' show orbitTheme;
import 'package:orbit/m04/scheduled.dart';
import 'package:orbit/network_ui.dart';
import 'package:orbit_network_contract/client.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SERVER-SENTINEL-86';

Widget _app(
  Widget child, {
  AppLanguage language = AppLanguage.bangla,
  double textScale = 1,
}) => MaterialApp(
  theme: orbitTheme(Brightness.light),
  locale: language.locale,
  supportedLocales: const [Locale('en'), Locale('bn')],
  localizationsDelegates: const [
    GlobalMaterialLocalizations.delegate,
    GlobalWidgetsLocalizations.delegate,
    GlobalCupertinoLocalizations.delegate,
  ],
  builder: (context, page) => AddaStringsScope(
    language: language,
    child: MediaQuery(
      data: MediaQuery.of(
        context,
      ).copyWith(textScaler: TextScaler.linear(textScale)),
      child: page!,
    ),
  ),
  home: child,
);

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

/// Transport whose per-op behaviour the test controls.
class _Fake {
  final ops = <String>[];
  final Map<String, Future<Json> Function()> handlers;
  _Fake(this.handlers);
  Future<Json> call(String access, Json request) {
    final op = request['op'] as String;
    ops.add(op);
    final handler = handlers[op];
    if (handler == null) {
      return Future.value({'version': 1, 'result': <String, dynamic>{}});
    }
    return handler();
  }
}

Json _ok([Object? result]) => {
  'version': 1,
  'result': result ?? <String, dynamic>{},
};
Json _err(String code) => {
  'version': 1,
  'error': {'code': code},
};

NetworkUiController _serverUi(_Fake fake, {DateTime Function()? clock}) =>
    NetworkUiController(
      client: NetworkClient('synthetic', fake.call),
      room: 'r1',
      me: 'me',
      clock: clock,
    );

void main() {
  final now = DateTime.utc(2026, 12, 26, 6); // 12:00 Dhaka

  group('MA86 state labels EN/BN display-time', () {
    test('English byte-identical, Bangla honest for every state', () {
      for (final state in ScheduledState.values) {
        expect(
          scheduledStateLabelFor(state.name),
          scheduledStateLabel(state),
          reason: state.name,
        );
        final bn = scheduledStateLabelFor(state.name, bangla: true);
        expect(bn, contains(_bengali), reason: state.name);
        expect(bn, isNot(contains('delivered')), reason: state.name);
      }
      // Not-sent-until-server / local preview boundaries.
      expect(
        scheduledStateLabel(ScheduledState.pending),
        contains('not sent yet'),
      );
      expect(
        scheduledStateLabelFor('pending', bangla: true),
        contains('এখনো পাঠানো হয়নি'),
      );
      expect(
        scheduledStateLabelFor('localPreviewPending', bangla: true),
        contains('শুধু এই ফোনে'),
      );
      expect(
        scheduledStateLabelFor('queuedOffline', bangla: true),
        contains('সার্ভারে নির্ধারিত হয়নি'),
      );
      expect(
        scheduledStateLabelFor('dispatchedConfirmed', bangla: true),
        contains('পৌঁছানো নিশ্চিত নয়'),
      );
    });

    test('unknown state name / error code never echoed raw', () {
      for (final bangla in [false, true]) {
        final label = scheduledStateLabelFor(_sentinel, bangla: bangla);
        expect(label, isNot(contains(_sentinel)));
        expect(label, scheduledStateLabelFor('unknown', bangla: bangla));
        final err = errorCodeMessage(_sentinel, bangla: bangla);
        expect(err, isNot(contains(_sentinel)));
      }
      expect(
        errorCodeMessage('schedule_not_found'),
        'That scheduled message is no longer here. Nothing was changed.',
      );
      expect(
        errorCodeMessage('schedule_not_found', bangla: true),
        contains(_bengali),
      );
    });

    test('derive: no substring terminal claims, unknown stays unknown', () {
      ScheduledState derive(String status, {bool local = false}) =>
          deriveScheduledState(
            status: status,
            sendAt: now.add(const Duration(hours: 1)),
            now: now,
            localPreview: local,
          );
      expect(derive('pending'), ScheduledState.pending);
      expect(
        derive('pending (local preview)', local: true),
        ScheduledState.localPreviewPending,
      );
      expect(derive('cancelled_by_user'), ScheduledState.cancelled);
      expect(derive('expired'), ScheduledState.failed);
      // Previously: substring matches claimed terminal states.
      expect(derive('cancellation_pending'), ScheduledState.unknown);
      expect(derive('failed_to_cancel'), ScheduledState.unknown);
      expect(derive('not_cancelled'), ScheduledState.unknown);
      expect(derive(_sentinel.toLowerCase()), ScheduledState.unknown);
      expect(
        scheduledStateLabel(derive('weird')),
        contains('not confirmed sent'),
      );
    });
  });

  group('MA86 time-zone / Dhaka label', () {
    test('Dhaka named only for a Dhaka zone; BN digits', () {
      expect(
        scheduledTimeZoneLabel(
          offset: const Duration(hours: 6),
          zoneName: 'Asia/Dhaka',
        ),
        'Times shown in Asia/Dhaka (UTC+06:00)',
      );
      final bn = scheduledTimeZoneLabel(
        offset: const Duration(hours: 6),
        zoneName: 'Asia/Dhaka',
        bangla: true,
      );
      expect(bn, contains('এশিয়া/ঢাকা'));
      expect(bn, contains('UTC+০৬:০০'));
      expect(bn, isNot(contains(RegExp(r'[0-9]'))));
      // Bare +06:00 elsewhere is not claimed as Dhaka.
      final other = scheduledTimeZoneLabel(
        offset: const Duration(hours: 6),
        zoneName: 'Asia/Almaty',
      );
      expect(other, contains("this phone's time zone"));
      expect(other, isNot(contains('Dhaka')));
      // Negative offset with minutes, BN digits.
      final ny = scheduledTimeZoneLabel(
        offset: const Duration(hours: -5, minutes: -30),
        zoneName: 'Custom/Zone',
        bangla: true,
      );
      expect(ny, contains('UTC-০৫:৩০'));
      // Malformed zone name is never echoed.
      final bad = scheduledTimeZoneLabel(
        offset: Duration.zero,
        zoneName: _sentinel * 3,
      );
      expect(bad, isNot(contains(_sentinel)));
    });
  });

  group('MA86 controller cancel/reschedule honesty', () {
    test('local unknown ids fail with schedule_not_found', () async {
      final c = NetworkUiController(clock: () => now);
      addTearDown(c.dispose);
      expect(await c.cancelScheduledJob('nope'), isFalse);
      expect(c.errorCode, 'schedule_not_found');
      expect(
        await c.rescheduleJob('nope', now.add(const Duration(hours: 1))),
        isFalse,
      );
      expect(c.errorCode, 'schedule_not_found');
      expect(await c.editScheduledJob('nope', text: 'x'), isFalse);
      expect(c.errorCode, 'schedule_not_found');
      expect(c.cancelScheduledIntent('nope'), isFalse);
      expect(
        c.rescheduleScheduledIntent('nope', now.add(const Duration(hours: 1))),
        isFalse,
      );
      c.configure(bangla: true);
      expect(c.error, contains(_bengali));
      expect(c.error, isNot(contains('schedule_not_found')));
    });

    test('reschedule at the pending cap still works (adds nothing)', () async {
      final c = NetworkUiController(clock: () => now);
      addTearDown(c.dispose);
      for (var i = 0; i < maxPendingScheduled; i++) {
        c.scheduledJobs = [
          ...c.scheduledJobs,
          ScheduledJob(
            id: 'j$i',
            room: 'r',
            sendAt: now.add(const Duration(days: 1)),
            status: 'pending (local preview)',
            text: 'x',
          ),
        ];
      }
      final later = now.add(const Duration(days: 2));
      expect(await c.rescheduleJob('j0', later), isTrue);
      expect(c.scheduledJobs.firstWhere((j) => j.id == 'j0').sendAt, later);
      // Scheduling a new one at cap is still refused.
      expect(
        await c.scheduleMessage(
          room: 'r',
          text: 'x',
          sendAt: now.add(const Duration(hours: 1)),
        ),
        isFalse,
      );
      expect(c.errorCode, 'scheduled_limit:$maxPendingScheduled');
    });

    test('intent cancel/reschedule keep clientId', () {
      final c = NetworkUiController(clock: () => now);
      addTearDown(c.dispose);
      c.scheduledIntents = [
        ScheduledIntent(
          clientId: 'c1',
          room: 'r1',
          text: 'hi',
          sendAtUtc: now.add(const Duration(hours: 1)),
          attempts: 2,
        ),
      ];
      final later = now.add(const Duration(hours: 3));
      expect(c.rescheduleScheduledIntent('c1', later), isTrue);
      expect(c.scheduledIntents.single.clientId, 'c1');
      expect(c.scheduledIntents.single.sendAtUtc, later.toUtc());
      expect(c.scheduledIntents.single.attempts, 2);
      expect(c.cancelScheduledIntent('c1'), isTrue);
      expect(c.scheduledIntents, isEmpty);
    });
  });

  group('MA86 generation guards + retry wiring', () {
    test('refresh retries queued intents after reconnect', () async {
      final sendAt = now.add(const Duration(hours: 2));
      final fake = _Fake({
        'schedule': () async => _ok(),
        'schedule_list': () async => _ok([
          {
            'id': 'job1',
            'room': 'r1',
            'sendAt': sendAt.toIso8601String(),
            'status': 'pending',
          },
        ]),
      });
      final c = _serverUi(fake, clock: () => now);
      addTearDown(c.dispose);
      c.scheduledIntents = [
        ScheduledIntent(
          clientId: 'c1',
          room: 'r1',
          text: 'hi',
          sendAtUtc: sendAt,
        ),
      ];
      await c.refreshScheduled();
      expect(fake.ops, contains('schedule'));
      expect(c.scheduledIntents, isEmpty);
      expect(c.scheduledJobs.single.id, 'job1');
    });

    test('purge during schedule submit does not resurrect intent', () async {
      final gate = Completer<Json>();
      final fake = _Fake({'schedule': () => gate.future});
      final c = _serverUi(fake, clock: () => now);
      addTearDown(c.dispose);
      final future = c.scheduleMessage(
        room: 'r1',
        text: 'hi',
        sendAt: now.add(const Duration(hours: 1)),
      );
      c.clearSessionState();
      gate.complete(_err('offline'));
      expect(await future, isFalse);
      expect(c.scheduledIntents, isEmpty);
      expect(c.error, isNull);
    });

    test('purge during intent retry does not resurrect intents', () async {
      final gate = Completer<Json>();
      final fake = _Fake({'schedule': () => gate.future});
      final c = _serverUi(fake, clock: () => now);
      addTearDown(c.dispose);
      c.scheduledIntents = [
        ScheduledIntent(
          clientId: 'c1',
          room: 'r1',
          text: 'hi',
          sendAtUtc: now.add(const Duration(hours: 1)),
        ),
      ];
      final future = c.retryScheduledIntents();
      c.clearSessionState();
      gate.complete(_ok());
      await future;
      expect(c.scheduledIntents, isEmpty);
      expect(c.scheduledJobs, isEmpty);
      expect(c.error, isNull);
    });

    test('purge during server cancel reports no success', () async {
      final gate = Completer<Json>();
      final fake = _Fake({'schedule_cancel': () => gate.future});
      final c = _serverUi(fake, clock: () => now);
      addTearDown(c.dispose);
      c.scheduledJobs = [
        ScheduledJob(
          id: 'j1',
          room: 'r1',
          sendAt: now.add(const Duration(hours: 1)),
          status: 'pending',
        ),
      ];
      final future = c.cancelScheduledJob('j1');
      c.clearSessionState();
      gate.complete(_ok());
      expect(await future, isFalse);
      expect(c.scheduledJobs, isEmpty);
      expect(c.error, isNull);
    });
  });

  group('MA86 scheduled list UI', () {
    NetworkUiController seeded() {
      final c = _serverUi(_Fake({}));
      final realNow = DateTime.now();
      c.scheduledIntents = [
        ScheduledIntent(
          clientId: 'c1',
          room: _sentinel,
          text: 'queued text',
          sendAtUtc: realNow.add(const Duration(hours: 1)).toUtc(),
        ),
      ];
      c.scheduledJobs = [
        ScheduledJob(
          id: 'pending1',
          room: _sentinel,
          sendAt: realNow.add(const Duration(hours: 2)),
          status: 'pending',
        ),
        ScheduledJob(
          id: 'due1',
          room: 'r1',
          sendAt: realNow.subtract(const Duration(minutes: 5)),
          status: 'pending',
        ),
        ScheduledJob(
          id: 'done1',
          room: 'r1',
          sendAt: realNow.subtract(const Duration(hours: 1)),
          status: 'sent',
        ),
        ScheduledJob(
          id: 'cancelled1',
          room: 'r1',
          sendAt: realNow.add(const Duration(hours: 3)),
          status: 'cancelled',
        ),
      ];
      return c;
    }

    testWidgets('Bangla 360x720 large text: labels, targets, semantics', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = seeded();
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(ScheduledListScreen(controller: c), textScale: 2),
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      // Raw room id never shown; generic chat label instead.
      expect(find.textContaining(_sentinel), findsNothing);
      // BN state labels at display time, no English state copy.
      expect(find.textContaining('Scheduled on the server'), findsNothing);
      expect(find.textContaining('অনুযায়ী দেখানো হচ্ছে'), findsOneWidget);
      await t.scrollUntilVisible(
        find.textContaining('queued text'),
        200,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await t.pumpAndSettle();
      expect(find.textContaining('সার্ভারে নির্ধারিত হয়নি'), findsWidgets);
      expect(find.textContaining('queued text'), findsOneWidget);
      // Semantics carries the queued honesty label.
      expect(
        find.bySemanticsLabel(RegExp('সার্ভারে নির্ধারিত হয়নি')),
        findsWidgets,
      );
      final refresh0 = find.byTooltip('রিফ্রেশ করুন');
      expect(t.getSize(refresh0).width, greaterThanOrEqualTo(48));
      expect(t.getSize(refresh0).height, greaterThanOrEqualTo(48));
      // Pending-server label is below the fold at large text.
      await t.scrollUntilVisible(
        find.textContaining('সার্ভারে নির্ধারিত —'),
        200,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await t.pumpAndSettle();
      expect(find.textContaining('সার্ভারে নির্ধারিত —'), findsWidgets);
      expect(t.takeException(), isNull);
      // Visible menus are >=48dp (count is viewport-dependent
      // at this text scale; terminal gating is pinned below).
      final menus = find.byType(PopupMenuButton<String>);
      expect(menus, findsWidgets);
      for (var i = 0; i < menus.evaluate().length; i++) {
        final size = t.getSize(menus.at(i));
        expect(size.width, greaterThanOrEqualTo(48));
        expect(size.height, greaterThanOrEqualTo(48));
      }
      // Scroll the whole list at large text without overflow.
      await t.scrollUntilVisible(
        find.textContaining('বাতিল — পাঠানো হবে না'),
        200,
        scrollable: find
            .descendant(
              of: find.byType(ListView),
              matching: find.byType(Scrollable),
            )
            .first,
      );
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.textContaining('বাতিল — পাঠানো হবে না'), findsWidgets);
      handle.dispose();
    });

    testWidgets('due job menu is cancel-only; intent cancel works', (t) async {
      _phone(t);
      final c = _serverUi(_Fake({}));
      addTearDown(c.dispose);
      c.scheduledJobs = [
        ScheduledJob(
          id: 'due1',
          room: 'r1',
          sendAt: DateTime.now().subtract(const Duration(minutes: 5)),
          status: 'pending',
        ),
      ];
      await t.pumpWidget(
        _app(ScheduledListScreen(controller: c), language: AppLanguage.english),
      );
      await t.pumpAndSettle();
      expect(
        find.textContaining('awaiting server dispatch, not yet delivered'),
        findsOneWidget,
      );
      await t.tap(find.byType(PopupMenuButton<String>));
      await t.pumpAndSettle();
      expect(find.text('Cancel'), findsOneWidget);
      expect(find.text('Reschedule…'), findsNothing);
      await t.tap(find.text('Cancel'));
      await t.pumpAndSettle();

      // Offline intent can be cancelled from the list (Bangla).
      c.scheduledJobs = [];
      c.scheduledIntents = [
        ScheduledIntent(
          clientId: 'c1',
          room: 'r1',
          text: 'queued text',
          sendAtUtc: DateTime.now().add(const Duration(hours: 1)).toUtc(),
        ),
      ];
      await t.pumpWidget(_app(ScheduledListScreen(controller: c)));
      await t.pumpAndSettle();
      await t.tap(find.byType(PopupMenuButton<String>));
      await t.pumpAndSettle();
      expect(find.text('সময় বদলান…'), findsOneWidget);
      final cancelItem = find.text('বাতিল');
      expect(t.getSize(cancelItem).height, greaterThan(0));
      await t.tap(cancelItem);
      await t.pumpAndSettle();
      expect(c.scheduledIntents, isEmpty);
      expect(find.textContaining('কোনো নির্ধারিত বার্তা নেই'), findsOneWidget);
    });

    testWidgets('terminal jobs get no cancel/reschedule menu', (t) async {
      _phone(t);
      final c = _serverUi(_Fake({}));
      addTearDown(c.dispose);
      final realNow = DateTime.now();
      c.scheduledJobs = [
        ScheduledJob(
          id: 'done1',
          room: 'r1',
          sendAt: realNow.subtract(const Duration(hours: 1)),
          status: 'sent',
        ),
        ScheduledJob(
          id: 'cancelled1',
          room: 'r1',
          sendAt: realNow.add(const Duration(hours: 1)),
          status: 'cancelled',
        ),
        ScheduledJob(
          id: 'failed1',
          room: 'r1',
          sendAt: realNow.add(const Duration(hours: 2)),
          status: 'failed',
        ),
      ];
      await t.pumpWidget(
        _app(ScheduledListScreen(controller: c), language: AppLanguage.english),
      );
      await t.pumpAndSettle();
      expect(find.byType(PopupMenuButton<String>), findsNothing);
      expect(find.textContaining('not confirmed'), findsWidgets);
      expect(find.textContaining('Cancelled — will not send'), findsOneWidget);
      expect(find.textContaining('Failed — not sent'), findsOneWidget);
    });

    testWidgets('picker shows zone label and >=48dp rows (Bangla)', (t) async {
      _phone(t);
      await t.pumpWidget(
        _app(
          Builder(
            builder: (context) => Scaffold(
              body: Center(
                child: FilledButton(
                  onPressed: () => showSchedulePicker(context),
                  child: const Text('open'),
                ),
              ),
            ),
          ),
          textScale: 2,
        ),
      );
      await t.tap(find.text('open'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      final zone = find.textContaining('অনুযায়ী দেখানো হচ্ছে');
      expect(zone, findsOneWidget);
      final zoneText = t.widget<Text>(zone).data!;
      expect(zoneText, isNot(contains(RegExp(r'[0-9]'))));
      expect(find.textContaining('এনক্রিপশন নয়'), findsOneWidget);
      for (final tile in find.byType(ListTile).evaluate()) {
        expect(
          t.getSize(find.byWidget(tile.widget)).height,
          greaterThanOrEqualTo(48),
        );
      }
    });
  });
}
