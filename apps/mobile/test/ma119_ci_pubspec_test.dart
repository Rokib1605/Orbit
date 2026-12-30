import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

// MA119: CI build/preview failed with ~214 analyze issues because
// pubspec.yaml/pubspec.lock were not in the MA50-118 union: codex
// pubspec lacked flutter_localizations while lib/test import it.
void main() {
  test('pubspec declares flutter_localizations from sdk', () {
    final pubspec = File('pubspec.yaml').readAsStringSync();
    expect(pubspec, contains('flutter_localizations:'));
    expect(pubspec, contains('sdk: flutter'));
  });

  test('pubspec.lock resolves flutter_localizations and intl', () {
    final lock = File('pubspec.lock').readAsStringSync();
    expect(lock, contains('flutter_localizations:'));
    expect(lock, contains('intl:'));
  });
}
