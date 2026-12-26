// MA61 — Bangla error/empty polish.
//
// Pins: common error codes render Bangla at display time from the
// retained code (MA53 #10 partial), English copy is unchanged,
// empty states carry Bangla title+hint with a real ≥48dp action
// (button semantics) at 360x720, bn locale, large text.
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/chrome_l10n.dart';
import 'package:orbit/core/l10n.dart';
import 'package:orbit/m02/composer.dart';
import 'package:orbit/m03/auth/auth.dart';
import 'package:orbit/m03/components/design.dart';
import 'package:orbit/m03/inbox/inbox.dart';
import 'package:orbit/m04/advanced_chat.dart';
import 'package:orbit/m04/connected_conversation.dart';
import 'package:orbit/m04/connected_panel.dart';
import 'package:orbit/m04/inbox.dart';
import 'package:orbit/m04/message_lifecycle.dart';
import 'package:orbit/m04/spaces.dart';
import 'package:orbit/network_ui.dart';
import 'package:orbit_network_contract/client.dart';

final _bengali = RegExp(r'[\u0980-\u09FF]');

Widget _app(Widget child, {AppLanguage language = AppLanguage.bangla}) =>
    MaterialApp(
      locale: language.locale,
      supportedLocales: const [Locale('en'), Locale('bn')],
      localizationsDelegates: const [
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      builder: (context, page) => MediaQuery(
        data: MediaQuery.of(
          context,
        ).copyWith(textScaler: const TextScaler.linear(2)),
        child: page!,
      ),
      home: AddaStringsScope(
        language: language,
        child: Scaffold(body: SafeArea(child: child)),
      ),
    );

void _phone(WidgetTester tester) {
  tester.view.physicalSize = const Size(360, 720);
  tester.view.devicePixelRatio = 1;
  addTearDown(tester.view.resetPhysicalSize);
  addTearDown(tester.view.resetDevicePixelRatio);
}

void main() {
  group('MA61 error-code copy (display time)', () {
    test('common codes have Bangla; English unchanged', () {
      const en = {
        'unavailable':
            'This feature is not available right now (it may be switched '
            'off on the server). Nothing was sent.',
        'offline':
            'You are offline. Queued messages are not delivered '
            'yet; they will retry when you reconnect.',
        'sign_in': 'Your session has ended. Sign in again to continue.',
        'busy': 'Busy right now. Please try again in a moment.',
        'queue_full': 'Queue full. Sync or discard an older draft.',
        'invite_unavailable': 'This invite is expired, used or unavailable.',
        'invalid_code': 'Invalid or expired code. Generate a new one.',
        'roster_changed':
            'The group changed before this finished. Check members and try again.',
        'room_full': 'This group is full.',
        'rate_limited': 'Too many changes just now. Wait and try again.',
        'version_conflict':
            'This changed on another device. The latest version was reloaded.',
      };
      for (final e in en.entries) {
        expect(errorCodeMessage(e.key), e.value, reason: e.key);
        expect(
          errorCodeMessage(e.key, bangla: true),
          contains(_bengali),
          reason: e.key,
        );
        expect(
          errorCodeMessage(e.key, bangla: true),
          isNot(e.value),
          reason: e.key,
        );
      }
      for (final code in [
        'network_unavailable',
        'session_changed',
        'permission_denied',
        'cursor_reset',
        'sync_gap',
        'bad_response',
        'storage_error',
        'confirm_failed',
        'link_failed',
        'phone_disconnected',
      ]) {
        expect(
          errorCodeMessage(code, bangla: true),
          contains(_bengali),
          reason: code,
        );
      }
      expect(retryLabel(), 'Retry');
      expect(retryLabel(bangla: true), 'আবার চেষ্টা করুন');
      expect(offlineMessage(), contains('Offline —'));
      expect(offlineMessage(bangla: true), contains('অফলাইন'));
    });

    test('unknown code: generic only (MA62), both languages', () {
      expect(
        errorCodeMessage('weird_code'),
        'Something went wrong. Your text is kept here.',
      );
      expect(
        errorCodeMessage('weird_code', bangla: true),
        isNot(contains('weird_code')),
      );
      // Unbounded/hostile code text is never interpolated.
      const hostile = 'x y; DROP TABLE--\nsecret';
      expect(errorCodeMessage(hostile), isNot(contains('DROP')));
      expect(errorCodeMessage(hostile, bangla: true), isNot(contains('DROP')));
      expect(errorCodeMessage(null), contains('Something went wrong.'));
      expect(errorCodeMessage(null, bangla: true), contains(_bengali));
    });

    test('sending paused + send failure: en exact, bn honest', () {
      expect(
        sendingPausedMessage(),
        'Sending paused — your message is kept and will retry. '
        'It has not been delivered.',
      );
      expect(sendingPausedMessage(bangla: true), contains('পাঠানো থামানো'));
      expect(sendFailureMessage('unavailable'), sendingPausedMessage());
      expect(
        sendFailureMessage('unavailable', bangla: true),
        sendingPausedMessage(bangla: true),
      );
      expect(
        sendFailureMessage(null),
        'Send failed — tap Retry on the message.',
      );
      expect(
        sendFailureMessage('busy'),
        'Send failed — your text is kept; tap Retry on the message.',
      );
      expect(sendFailureMessage('busy', bangla: true), isNot(contains('busy')));
      expect(sendFailureMessage(null, bangla: true), contains(_bengali));
    });

    test('group authz + auth display: en unchanged, bn at display', () {
      expect(
        groupAuthzMessage('unavailable'),
        'You do not have permission for that in this group.',
      );
      expect(
        groupAuthzMessage('unavailable', bangla: true),
        contains('অনুমতি'),
      );
      expect(groupAuthzMessage(null, bangla: true), contains(_bengali));
      const r = AuthResult.fail(AuthError.networkUnavailable);
      expect(r.displayFor(), r.display);
      expect(r.display, 'Network unavailable. Check your connection.');
      expect(r.displayFor(bangla: true), contains('নেটওয়ার্ক'));
      // MA77: raw server message never echoed; generic at display.
      const withMessage = AuthResult.fail(AuthError.unknown, 'server says');
      expect(withMessage.displayFor(bangla: true), isNot(contains('server')));
      expect(withMessage.displayFor(bangla: true), contains(_bengali));
    });

    test(
      'network controller retains code; language switch re-renders',
      () async {
        Future<Map<String, dynamic>> transport(
          String access,
          Map<String, dynamic> request,
        ) async => {
          'version': 1,
          'error': {'code': 'unavailable'},
        };
        final ui = NetworkUiController(
          client: NetworkClient('synthetic', transport),
          room: 'r1',
          me: 'me',
        );
        addTearDown(ui.dispose);
        await ui.inviteCall('nila');
        expect(ui.errorCode, 'unavailable');
        expect(ui.displayError(), contains('not available right now'));
        // Same retained code, rendered later in Bangla.
        expect(ui.displayError(bangla: true), contains('পাওয়া যাচ্ছে না'));
        // MA77: plain assignment discards raw text -> unknown generic.
        ui.error = 'plain';
        expect(ui.errorCode, 'unknown');
        expect(ui.displayError(bangla: true), isNot(contains('plain')));
        expect(ui.displayError(bangla: true), contains(_bengali));
        ui.clearError();
        expect(ui.displayError(bangla: true), isNull);
      },
    );
  });

  group('MA61 empty-state copy', () {
    test('every kind: Bangla title+hint, English titles unchanged', () {
      for (final kind in EmptyKind.values) {
        final bn = emptyStateCopy(kind, bangla: true);
        expect(bn.title, contains(_bengali), reason: '$kind title');
        expect(bn.hint, contains(_bengali), reason: '$kind hint');
        if (bn.action != null) {
          expect(bn.action, contains(_bengali), reason: '$kind action');
        }
      }
      expect(emptyStateCopy(EmptyKind.inbox).title, 'No chats here');
      expect(emptyStateCopy(EmptyKind.search).title, 'No results');
      expect(emptyStateCopy(EmptyKind.spaces).title, 'No spaces yet');
      expect(emptyStateCopy(EmptyKind.moments).title, 'Save a moment');
      expect(emptyStateCopy(EmptyKind.saved).title, 'No saved messages');
      expect(
        emptyStateCopy(EmptyKind.connectedRooms).title,
        'No connected rooms loaded yet.',
      );
      expect(emptyStateCopy(EmptyKind.noMessages).title, 'No messages yet');
      // Action exists where the surface has a real one.
      for (final kind in [
        EmptyKind.inbox,
        EmptyKind.search,
        EmptyKind.spaces,
        EmptyKind.moments,
        EmptyKind.saved,
        EmptyKind.meetups,
        EmptyKind.polls,
        EmptyKind.connectedRooms,
      ]) {
        expect(emptyStateCopy(kind).action, isNotNull, reason: '$kind');
      }
    });
  });

  group('MA61 widgets 360x720 bn large text', () {
    testWidgets('AddaStatePanel spaces empty: bn + ≥48dp action', (
      tester,
    ) async {
      _phone(tester);
      var taps = 0;
      await tester.pumpWidget(
        _app(
          Builder(
            builder: (context) {
              final copy = emptyStateCopy(
                EmptyKind.spaces,
                bangla: context.appLanguage.usesBanglaChrome,
              );
              return AddaStatePanel(
                icon: Icons.grid_view_rounded,
                title: copy.title,
                body: copy.hint,
                actionLabel: copy.action,
                onAction: () => taps++,
              );
            },
          ),
        ),
      );
      expect(find.text('এখনো কোনো স্পেস নেই'), findsOneWidget);
      expect(find.textContaining('স্পেসে বন্ধু'), findsOneWidget);
      final button = find.widgetWithText(FilledButton, 'নতুন স্পেস');
      expect(button, findsOneWidget);
      expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      expect(tester.getSize(button).width, greaterThanOrEqualTo(48));
      final semantics = tester.getSemantics(button);
      expect(semantics.label, contains('নতুন স্পেস'));
      // MA74: preview-labelled hint is longer; at 2x the
      // action sits below the fold in the scrolling panel.
      await tester.ensureVisible(button);
      await tester.pump();
      await tester.tap(button);
      expect(taps, 1);
      expect(tester.takeException(), isNull);
    });

    testWidgets('OrbitEmptyState search empty: bn + ≥48dp clear action', (
      tester,
    ) async {
      _phone(tester);
      var cleared = false;
      await tester.pumpWidget(
        _app(
          SingleChildScrollView(
            child: Builder(
              builder: (context) {
                final copy = emptyStateCopy(
                  EmptyKind.search,
                  bangla: context.appLanguage.usesBanglaChrome,
                );
                return OrbitEmptyState(
                  scene: OrbitScene.empty,
                  title: copy.title,
                  hint: copy.hint,
                  actionLabel: copy.action,
                  onAction: () => cleared = true,
                );
              },
            ),
          ),
        ),
      );
      expect(find.text('কোনো ফলাফল নেই'), findsOneWidget);
      final button = find.widgetWithText(FilledButton, 'খোঁজা মুছুন');
      expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      await tester.ensureVisible(button);
      await tester.tap(button);
      expect(cleared, isTrue);
      expect(tester.takeException(), isNull);
    });

    testWidgets('offline banner + send error: bn retry ≥48dp', (tester) async {
      _phone(tester);
      var retries = 0;
      // Each surface pumped separately: at 2x text a lazy list
      // would not build below-fold banners at 360x720.
      await tester.pumpWidget(
        _app(
          ListView(
            children: [
              InboxStateBanner(
                state: InboxLoadState.offline,
                connected: true,
                onRetry: () => retries++,
              ),
            ],
          ),
        ),
      );
      expect(
        find.textContaining('অফলাইন — এই ফোনে থাকা চ্যাট'),
        findsOneWidget,
      );
      var retry = find.ancestor(
        of: find.text('আবার চেষ্টা করুন'),
        matching: find.bySubtype<TextButton>(),
      );
      await tester.scrollUntilVisible(
        retry,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(retry, findsOneWidget);
      expect(tester.getSize(retry).height, greaterThanOrEqualTo(48));
      await tester.ensureVisible(retry);
      await tester.tap(retry);
      expect(retries, 1);
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(
        _app(ListView(children: const [ConnectionBanner(offline: true)])),
      );
      expect(find.textContaining('আপনি অফলাইন'), findsOneWidget);
      expect(tester.takeException(), isNull);

      await tester.pumpWidget(
        _app(
          ListView(
            children: [
              SendErrorBar(
                message: sendFailureMessage('queue_full', bangla: true),
                onRetry: () => retries++,
              ),
            ],
          ),
        ),
      );
      // MA62 generic, no raw code.
      expect(
        find.textContaining('পাঠানো যায়নি — আপনার লেখা রাখা আছে'),
        findsOneWidget,
      );
      retry = find.ancestor(
        of: find.text('আবার চেষ্টা করুন'),
        matching: find.bySubtype<TextButton>(),
      );
      await tester.scrollUntilVisible(
        retry,
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(retry, findsOneWidget);
      expect(tester.getSize(retry).height, greaterThanOrEqualTo(48));
      await tester.ensureVisible(retry);
      await tester.tap(retry);
      expect(retries, 2);
      expect(tester.takeException(), isNull);
    });

    testWidgets('language switch re-renders retained error code', (
      tester,
    ) async {
      _phone(tester);
      var language = AppLanguage.english;
      late StateSetter setOuter;
      await tester.pumpWidget(
        StatefulBuilder(
          builder: (context, setState) {
            setOuter = setState;
            return _app(
              Builder(
                builder: (context) =>
                    Text(localizedErrorCode(context, 'invite_unavailable')),
              ),
              language: language,
            );
          },
        ),
      );
      expect(
        find.text('This invite is expired, used or unavailable.'),
        findsOneWidget,
      );
      setOuter(() => language = AppLanguage.bangla);
      await tester.pump();
      expect(find.textContaining('আমন্ত্রণটির মেয়াদ শেষ'), findsOneWidget);
    });

    testWidgets('SpacesHome empties: bn meetups/spaces/polls + actions', (
      tester,
    ) async {
      _phone(tester);
      final c = SpacesController(me: 'me', names: const {'me': 'Me'});
      addTearDown(c.dispose);
      await tester.pumpWidget(
        _app(ListView(children: [SpacesHome(controller: c)])),
      );
      expect(find.text('আসন্ন কোনো মিটআপ নেই'), findsOneWidget);
      expect(find.text('এখনো কোনো স্পেস নেই'), findsOneWidget);
      // Polls empty is below the fold at large text; scroll to it.
      await tester.scrollUntilVisible(
        find.text('এখনো কোনো পোল নেই।'),
        200,
        scrollable: find.byType(Scrollable).first,
      );
      expect(find.text('এখনো কোনো পোল নেই।'), findsOneWidget);
      for (final label in ['নতুন মিটআপ', 'নতুন স্পেস', 'নতুন পোল']) {
        final button = find.widgetWithText(FilledButton, label);
        expect(button, findsWidgets, reason: label);
      }
      expect(tester.takeException(), isNull);
    });

    // MA74: truly empty (no filter active) offers Go back,
    // not a no-op "Clear filters"; clear-filters is pinned in
    // ma74_moments_spaces_empty_test.dart where a filter is on.
    testWidgets('SavedMoments empty: bn title/hint + go-back ≥48dp', (
      tester,
    ) async {
      _phone(tester);
      final c = SavedMomentsController();
      await tester.pumpWidget(_app(SavedMomentsScreen(controller: c)));
      expect(find.text('কোনো সংরক্ষিত বার্তা নেই'), findsOneWidget);
      expect(find.textContaining('হার্ট বা স্টার'), findsOneWidget);
      final button = find.widgetWithText(FilledButton, 'ফিরে যান');
      expect(button, findsOneWidget);
      expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      expect(tester.takeException(), isNull);
    });

    testWidgets('ConnectedInboxPanel empty: bn title/hint + retry ≥48dp', (
      tester,
    ) async {
      _phone(tester);
      final mc = previewConnectedController();
      final inboxState = InboxController();
      addTearDown(mc.dispose);
      addTearDown(inboxState.dispose);
      await tester.pumpWidget(
        _app(
          ListView(
            children: [
              ConnectedInboxPanel(controller: mc, inboxState: inboxState),
            ],
          ),
        ),
      );
      expect(find.text('এখনো কোনো সংযুক্ত রুম লোড হয়নি।'), findsOneWidget);
      expect(find.textContaining('সিন্থেটিক রুম সিঙ্ক'), findsOneWidget);
      final button = find.widgetWithText(FilledButton, 'আবার চেষ্টা করুন');
      expect(button, findsOneWidget);
      expect(tester.getSize(button).height, greaterThanOrEqualTo(48));
      expect(tester.takeException(), isNull);
    });
  });
}
