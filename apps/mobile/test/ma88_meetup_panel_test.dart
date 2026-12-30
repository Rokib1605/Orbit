// MA88 — BackendMeetupPanel localization (MA85 gap).
//
// Pins: the flag-off panel (the shipped state, b05 off) is
// Bangla chrome at display time with English byte-identical;
// honesty preview/not-shared/location-member-only in both
// languages while off, and member-only + server-readable/not-
// encrypted (never a false "not shared") when lab-enabled;
// retained English errors map to Bangla at display time and
// unknown/raw errors are never echoed; location stays hidden
// from non-members; >=48dp targets, header/live-region
// semantics, 360x720 at 2x text with no overflow. Flags stay
// off by default — enabled cases use a fake transport only.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/core/network.dart';
import 'package:orbit/m04/meetup_backend.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');
const _sentinel = 'RAW-SERVER-SENTINEL-88';
final _now = DateTime.utc(2026, 12, 26, 10);
final _start = DateTime.utc(2026, 12, 27, 10); // 4:00 PM Dhaka

void _phone(WidgetTester t) {
  t.view.physicalSize = const Size(360, 720);
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.resetPhysicalSize);
  addTearDown(t.view.resetDevicePixelRatio);
}

Widget _app(Widget child, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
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
          ).copyWith(textScaler: const TextScaler.linear(2)),
          child: page!,
        ),
      ),
      home: Scaffold(
        body: SafeArea(child: ListView(children: [child])),
      ),
    );

void _expect48(WidgetTester t, Finder f, String reason) {
  expect(f, findsWidgets, reason: reason);
  for (final e in f.evaluate()) {
    final size = t.getSize(find.byWidget(e.widget));
    expect(size.height, greaterThanOrEqualTo(48), reason: reason);
    expect(size.width, greaterThanOrEqualTo(48), reason: reason);
  }
}

bool _isLiveRegion(WidgetTester t, Finder finder) =>
    t.getSemantics(finder).getSemanticsData().flagsCollection.isLiveRegion;

Map<String, dynamic> _meetupJson({
  String createdBy = 'me',
  bool? myRsvp = true,
  String? location = 'Hatirjheel gate 2',
}) => {
  'id': 'm1',
  'room': 'room-1',
  'title': 'Adda picnic',
  'location': location,
  'startsAt': _start.toIso8601String(),
  'createdBy': createdBy,
  'cancelledAt': null,
  'going': 3,
  'myRsvp': myRsvp,
};

MeetupBackendController _enabled(
  Future<dynamic> Function(String, Map<String, dynamic>) transport,
) => MeetupBackendController(
  me: 'me',
  flags: const MeetupBackendFlags(backendMeetups: true),
  repository: BackendMeetupRepository(
    AddaRpcGateway(transport, sleep: (_) async {}),
    clock: () => _now,
    flags: const MeetupBackendFlags(backendMeetups: true),
  ),
  clock: () => _now,
);

void main() {
  group('MA88 labels EN/BN display-time', () {
    test('status EN byte-identical, BN real for every state', () {
      final c = MeetupBackendController(me: 'me');
      addTearDown(c.dispose);
      // Flag-off default: no repository, disabled, not enabled.
      expect(c.enabled, isFalse);
      expect(c.state, MeetupBackendState.disabled);
      expect(c.statusLabel, syntheticMeetupBackendLabel);
      expect(meetupBackendStatusLabel('disabled'), syntheticMeetupBackendLabel);
      expect(
        meetupBackendStatusLabel('unavailable'),
        meetupBackendUnavailableLabel,
      );
      expect(meetupBackendStatusLabel('loading'), 'Loading backend meetups…');
      expect(
        meetupBackendStatusLabel('ready'),
        'Backend meetups (lab/synthetic server)',
      );
      expect(
        meetupBackendStatusLabel('error'),
        'Backend meetups failed — nothing was changed on the server',
      );
      for (final state in MeetupBackendState.values) {
        final bn = meetupBackendStatusLabel(state.name, bangla: true);
        expect(bn, contains(_bengali), reason: state.name);
        expect(bn, isNot(contains('Backend')), reason: state.name);
      }
      expect(
        meetupBackendStatusLabel('disabled', bangla: true),
        contains('সিঙ্ক বন্ধ'),
      );
      expect(
        meetupBackendStatusLabel('unavailable', bangla: true),
        contains('কিছু পাঠানো'),
      );
      // Unknown state: generic failure, raw value never echoed.
      for (final bangla in [false, true]) {
        final label = meetupBackendStatusLabel(_sentinel, bangla: bangla);
        expect(label, isNot(contains(_sentinel)));
        expect(label, meetupBackendStatusLabel('error', bangla: bangla));
      }
      // Controller getter follows the same display-time pick.
      expect(c.statusLabelFor(bangla: true), contains('সিঙ্ক বন্ধ'));
      expect(c.statusLabelFor(), syntheticMeetupBackendLabel);
    });

    test('honesty: preview/not-shared/member-only off, honest on', () {
      final offEn = meetupBackendHonestyLabel(enabled: false);
      expect(offEn, contains('Preview only'));
      expect(offEn, contains('not shared'));
      expect(offEn, contains('group members only'));
      final offBn = meetupBackendHonestyLabel(bangla: true, enabled: false);
      expect(offBn, contains('শুধু প্রিভিউ'));
      expect(offBn, contains('শেয়ার হয় না'));
      expect(offBn, contains('শুধু গ্রুপের সদস্যদের'));
      // Lab-enabled meetups are on the synthetic server: the
      // line must not claim "not shared"; member-only location
      // and server-readable/not-encrypted stay.
      final onEn = meetupBackendHonestyLabel(enabled: true);
      expect(onEn, contains('group members only'));
      expect(onEn, contains('not encrypted'));
      expect(onEn, isNot(contains('not shared')));
      final onBn = meetupBackendHonestyLabel(bangla: true, enabled: true);
      expect(onBn, contains('শুধু গ্রুপের সদস্যদের'));
      expect(onBn, contains('এনক্রিপ্ট করা নয়'));
      expect(onBn, isNot(contains('শেয়ার হয় না')));
    });

    test('errors: known EN identical/BN mapped, unknown generic', () {
      const known = [
        syntheticMeetupBackendLabel,
        meetupBackendUnavailableLabel,
        'Backend meetups failed — nothing was changed',
        'Missing room',
        'Missing meetup id',
        'Invalid meetup clientId',
        'Meetup start must be in the future',
        'Meetup start must be within one year',
        'Meetup title must not contain control characters',
        'Meetup title must be at most 120 characters',
        'Meetup location must not contain control characters',
        'Meetup location must be at most 200 characters',
        'Malformed meetup entry',
        'Malformed meetup create response — not treating it as created',
        'Malformed meetup list response',
        'Malformed meetup RSVP response',
        'Malformed meetup cancel response',
      ];
      for (final e in known) {
        expect(meetupBackendErrorLabel(e), e, reason: e);
        final bn = meetupBackendErrorLabel(e, bangla: true);
        expect(bn, contains(_bengali), reason: e);
        expect(bn, isNot(contains('Meetup')), reason: e);
        expect(bn, isNot(contains('Malformed')), reason: e);
      }
      expect(
        meetupBackendErrorLabel(
          'Meetup title must be at most 120 characters',
          bangla: true,
        ),
        contains('১২০'),
      );
      for (final bangla in [false, true]) {
        for (final raw in [_sentinel, null, '']) {
          final label = meetupBackendErrorLabel(raw, bangla: bangla);
          expect(label, isNot(contains(_sentinel)));
          expect(
            label,
            meetupBackendErrorLabel(
              'Backend meetups failed — nothing was changed',
              bangla: bangla,
            ),
          );
        }
      }
    });
  });

  group('MA88 flag-off panel 360x720 2x', () {
    testWidgets('bn: header/status/honesty BN, no actions, semantics', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = MeetupBackendController(me: 'me');
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(BackendMeetupPanel(controller: c, roomId: 'room-1')),
      );

      expect(
        t.getSemantics(find.text('ব্যাকএন্ড মিটআপ')),
        matchesSemantics(isHeader: true, label: 'ব্যাকএন্ড মিটআপ'),
      );
      expect(find.textContaining('সিঙ্ক বন্ধ'), findsOneWidget);
      expect(find.textContaining('শুধু প্রিভিউ'), findsOneWidget);
      expect(find.textContaining('শেয়ার হয় না'), findsOneWidget);
      expect(find.textContaining('শুধু গ্রুপের সদস্যদের'), findsOneWidget);
      expect(_isLiveRegion(t, find.byKey(const Key('a-ui-01-status'))), isTrue);
      // No English chrome, no fake actions while the flag is off.
      expect(find.text('Backend meetups'), findsNothing);
      expect(find.text(syntheticMeetupBackendLabel), findsNothing);
      expect(find.byKey(const Key('a-ui-01-refresh')), findsNothing);
      expect(find.byType(OutlinedButton), findsNothing);
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('en: synthetic label + preview honesty unchanged', (t) async {
      _phone(t);
      final c = MeetupBackendController(me: 'me');
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(
          BackendMeetupPanel(controller: c, roomId: 'room-1'),
          language: AppLanguage.english,
        ),
      );
      expect(find.text('Backend meetups'), findsOneWidget);
      expect(find.text(syntheticMeetupBackendLabel), findsOneWidget);
      expect(find.textContaining('Preview only'), findsOneWidget);
      expect(find.textContaining('not shared'), findsOneWidget);
      expect(find.textContaining('group members only'), findsOneWidget);
      expect(find.byType(OutlinedButton), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('language switch re-renders status + retained error', (
      t,
    ) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final c = MeetupBackendController(me: 'me')
        ..error = 'Meetup start must be in the future';
      addTearDown(c.dispose);
      await t.pumpWidget(
        _app(BackendMeetupPanel(controller: c, roomId: 'room-1')),
      );
      expect(find.text('মিটআপের সময় ভবিষ্যতে হতে হবে'), findsOneWidget);
      expect(find.text('Meetup start must be in the future'), findsNothing);
      expect(_isLiveRegion(t, find.byKey(const Key('a-ui-01-error'))), isTrue);

      // Same controller, English chrome: display-time pick flips.
      await t.pumpWidget(
        _app(
          BackendMeetupPanel(controller: c, roomId: 'room-1'),
          language: AppLanguage.english,
        ),
      );
      expect(find.text('Meetup start must be in the future'), findsOneWidget);
      expect(find.text(syntheticMeetupBackendLabel), findsOneWidget);

      // Unknown retained error is generic, never echoed raw.
      c.error = _sentinel;
      await t.pumpWidget(
        _app(BackendMeetupPanel(controller: c, roomId: 'room-1')),
      );
      expect(find.textContaining(_sentinel), findsNothing);
      expect(find.textContaining('কিছু বদলানো হয়নি'), findsWidgets);
      expect(t.takeException(), isNull);
      handle.dispose();
    });
  });

  group('MA88 lab-enabled panel 360x720 2x (fake transport)', () {
    testWidgets('bn member: row BN, place shown, 48dp actions work', (t) async {
      _phone(t);
      final handle = t.ensureSemantics();
      final ops = <String>[];
      final c = _enabled((op, data) async {
        ops.add(op);
        return switch (op) {
          'meetup_list' => [_meetupJson()],
          'meetup_rsvp' => {'id': 'm1', 'going': true},
          _ => null,
        };
      });
      addTearDown(c.dispose);
      expect(await c.refresh('room-1'), isTrue);
      await t.pumpWidget(
        _app(
          BackendMeetupPanel(
            controller: c,
            roomId: 'room-1',
            viewerIsMember: true,
          ),
        ),
      );

      expect(find.textContaining('ল্যাব/কৃত্রিম সার্ভার'), findsOneWidget);
      expect(find.textContaining('এনক্রিপ্ট করা নয়'), findsOneWidget);
      expect(find.textContaining('শেয়ার হয় না'), findsNothing);
      // User title as written; chrome around it Bangla. (Below
      // the fold at 2x, so check the header flag directly.)
      expect(
        t.getSemantics(find.text('Adda picnic')).flagsCollection.isHeader,
        isTrue,
      );
      expect(find.text('২৭ ডিসে · ৪:০০ অপরাহ্ণ (ঢাকা)'), findsOneWidget);
      expect(find.text('৩ জন যাচ্ছেন'), findsOneWidget);
      expect(find.text('আপনার উত্তর: যাচ্ছি'), findsOneWidget);
      expect(find.text('জায়গা: Hatirjheel gate 2'), findsOneWidget);
      expect(find.text('Going'), findsNothing);
      expect(find.textContaining('Place:'), findsNothing);
      expect(find.textContaining('going'), findsNothing);

      await t.scrollUntilVisible(
        find.text('বাতিল করুন'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await t.pump();
      _expect48(
        t,
        find.widgetWithText(OutlinedButton, 'ব্যাকএন্ড মিটআপ লোড করুন'),
        'refresh',
      );
      _expect48(t, find.widgetWithText(OutlinedButton, 'যাচ্ছি'), 'going');
      _expect48(
        t,
        find.widgetWithText(OutlinedButton, 'যাচ্ছি না'),
        'not going',
      );
      _expect48(t, find.widgetWithText(OutlinedButton, 'বাতিল করুন'), 'cancel');
      // RSVP still goes through the controller/server only.
      await t.ensureVisible(find.widgetWithText(OutlinedButton, 'যাচ্ছি'));
      await t.tap(find.widgetWithText(OutlinedButton, 'যাচ্ছি'));
      await t.pump();
      await t.pump(const Duration(milliseconds: 50));
      expect(ops, contains('meetup_rsvp'));
      expect(t.takeException(), isNull);
      handle.dispose();
    });

    testWidgets('bn non-member: place hidden, member-only honesty', (t) async {
      _phone(t);
      final c = _enabled((op, data) async => [_meetupJson()]);
      addTearDown(c.dispose);
      expect(await c.refresh('room-1'), isTrue);
      await t.pumpWidget(
        _app(
          BackendMeetupPanel(
            controller: c,
            roomId: 'room-1',
            viewerIsMember: false,
          ),
        ),
      );
      expect(find.textContaining('Hatirjheel gate 2'), findsNothing);
      expect(find.textContaining('জায়গা:'), findsNothing);
      expect(find.textContaining('শুধু গ্রুপের সদস্যদের'), findsOneWidget);
      expect(t.takeException(), isNull);
    });

    testWidgets('bn ready-empty + unavailable states localized', (t) async {
      _phone(t);
      final empty = _enabled((op, data) async => <dynamic>[]);
      addTearDown(empty.dispose);
      expect(await empty.refresh('room-1'), isTrue);
      await t.pumpWidget(
        _app(BackendMeetupPanel(controller: empty, roomId: 'room-1')),
      );
      expect(find.text('আসন্ন কোনো ব্যাকএন্ড মিটআপ নেই।'), findsOneWidget);
      _expect48(
        t,
        find.widgetWithText(OutlinedButton, 'ব্যাকএন্ড মিটআপ লোড করুন'),
        'refresh empty',
      );
      expect(t.takeException(), isNull);

      final down = _enabled(
        (op, data) async => throw ApiException.fromCode('unavailable'),
      );
      addTearDown(down.dispose);
      expect(await down.refresh('room-1'), isFalse);
      expect(down.state, MeetupBackendState.unavailable);
      expect(down.meetups, isEmpty);
      await t.pumpWidget(
        _app(BackendMeetupPanel(controller: down, roomId: 'room-1')),
      );
      expect(find.textContaining('পাওয়া যাচ্ছে না'), findsOneWidget);
      expect(find.textContaining('কিছু পাঠানো'), findsOneWidget);
      expect(find.text(meetupBackendUnavailableLabel), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('en enabled labels unchanged', (t) async {
      _phone(t);
      final c = _enabled((op, data) async => [_meetupJson()]);
      addTearDown(c.dispose);
      expect(await c.refresh('room-1'), isTrue);
      await t.pumpWidget(
        _app(
          BackendMeetupPanel(
            controller: c,
            roomId: 'room-1',
            viewerIsMember: true,
          ),
          language: AppLanguage.english,
        ),
      );
      expect(find.text('Load backend meetups'), findsOneWidget);
      expect(find.text('27 Dec · 4:00 PM (Dhaka)'), findsOneWidget);
      expect(find.text('3 going'), findsOneWidget);
      expect(find.text('Your RSVP: Going'), findsOneWidget);
      expect(find.text('Place: Hatirjheel gate 2'), findsOneWidget);
      await t.scrollUntilVisible(
        find.text('Cancel'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      await t.pump();
      _expect48(t, find.widgetWithText(OutlinedButton, 'Going'), 'going en');
      _expect48(
        t,
        find.widgetWithText(OutlinedButton, 'Not going'),
        'not going en',
      );
      _expect48(t, find.widgetWithText(OutlinedButton, 'Cancel'), 'cancel en');
      expect(t.takeException(), isNull);
    });
  });
}
