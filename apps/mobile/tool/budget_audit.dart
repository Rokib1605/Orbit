// MA60 entry-level budget audit — repeatable VM-only measurement.
//
// Run from apps/mobile:  dart tool/budget_audit.dart
// Pure dart:io (no Flutter import), so it also runs with a bare
// Dart SDK. It measures source/asset size and greps the budget
// surfaces named in BUDGET_AUDIT_MA60.md. It does NOT measure
// FPS, cold start, memory, battery or APK size — those need a
// device/emulator and a release build, and are listed as
// unverified in the audit doc.
//
// MA111: this is a CLI reporting tool; print is its output
// channel. Bare `flutter analyze` (CI scope, incl. tool/)
// failed on 21 avoid_print infos here while `analyze lib
// test` stayed clean — ignore for this file only, never lib.
// ignore_for_file: avoid_print
import 'dart:io';

class Stat {
  int files = 0;
  int lines = 0;
  int bytes = 0;
  void add(File f) {
    files++;
    final content = f.readAsBytesSync();
    bytes += content.length;
    lines += '\n'.allMatches(String.fromCharCodes(content)).length;
  }

  @override
  String toString() =>
      '$files files, $lines LOC, $bytes B (${(bytes / 1024).toStringAsFixed(1)} KiB)';
}

List<File> dartFiles(String dir) => Directory(dir)
    .listSync(recursive: true)
    .whereType<File>()
    .where((f) => f.path.endsWith('.dart'))
    .toList();

Stat statOf(Iterable<File> files) {
  final s = Stat();
  for (final f in files) {
    s.add(f);
  }
  return s;
}

int countInLib(RegExp pattern) {
  var n = 0;
  for (final f in dartFiles('lib')) {
    n += pattern.allMatches(f.readAsStringSync()).length;
  }
  return n;
}

void main() {
  final lib = dartFiles('lib');
  final test = dartFiles('test');
  print('lib  (dart): ${statOf(lib)}');
  print('test (dart): ${statOf(test)}');

  // Per-area lib breakdown: top-level directory, or (root).
  final areas = <String, List<File>>{};
  for (final f in lib) {
    final parts = f.path.split('/');
    final area = parts.length > 2 ? parts[1] : '(root)';
    (areas[area] ??= []).add(f);
  }
  final names = areas.keys.toList()..sort();
  for (final name in names) {
    print('  lib/$name: ${statOf(areas[name]!)}');
  }

  // Non-Dart files under lib/ are dead weight for the build
  // graph (e.g. editor backups); surface them explicitly.
  final nonDart = Directory('lib')
      .listSync(recursive: true)
      .whereType<File>()
      .where((f) => !f.path.endsWith('.dart'));
  for (final f in nonDart) {
    print('  lib non-dart: ${f.path} ${f.lengthSync()} B');
  }

  final largest = [...lib]
    ..sort((a, b) => b.lengthSync().compareTo(a.lengthSync()));
  print('largest lib files:');
  for (final f in largest.take(10)) {
    print('  ${f.lengthSync()} B  ${f.path}');
  }

  print('assets:');
  for (final f in Directory(
    'assets',
  ).listSync(recursive: true).whereType<File>()) {
    print('  ${f.lengthSync()} B  ${f.path}');
  }
  print('pubspec.yaml: ${File('pubspec.yaml').lengthSync()} B');
  print('pubspec.lock: ${File('pubspec.lock').lengthSync()} B');

  print('budget-surface greps (lib):');
  print('  Timer.periodic:      ${countInLib(RegExp(r'Timer\.periodic'))}');
  print('  BoundedLruCache:     ${countInLib(RegExp(r'BoundedLruCache'))}');
  print('  ListView.builder:    ${countInLib(RegExp(r'ListView\.builder'))}');
  print('  ListView(:           ${countInLib(RegExp(r'ListView\('))}');
  print(
    '  SingleChildScrollView: '
    '${countInLib(RegExp(r'SingleChildScrollView'))}',
  );
  print('  CustomPaint:         ${countInLib(RegExp(r'CustomPaint'))}');
  print(
    '  Image./NetworkImage: '
    '${countInLib(RegExp(r'\bImage\.|NetworkImage|AssetImage'))}',
  );
  print(
    '  AnimationController: '
    '${countInLib(RegExp(r'AnimationController'))}',
  );
  print('  RepaintBoundary:     ${countInLib(RegExp(r'RepaintBoundary'))}');
  print('  deferred imports:    ${countInLib(RegExp(r'\bdeferred\b'))}');
}
