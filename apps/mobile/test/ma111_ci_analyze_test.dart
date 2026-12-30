// MA111 — CI build/preview analyze-scope guard.
//
// Root cause reproduced locally: bare `flutter analyze`
// (the CI scope, which includes tool/) exited 1 with 21
// avoid_print infos in tool/budget_audit.dart, while our
// local `flutter analyze lib test` stayed clean. The file
// arrived with the MA50–110 union, so combined CI failed
// where the earlier base was green.
//
// These guards keep the whole-tree analyze surface honest:
// CLI tools under tool/ may print only with an explicit
// file-level ignore, and lib/ must never gain a blanket
// avoid_print ignore to silence the same lint.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

Iterable<File> dartFiles(String dir) => Directory(dir)
    .listSync(recursive: true)
    .whereType<File>()
    .where((f) => f.path.endsWith('.dart'));

bool printsIn(String source) =>
    RegExp(r'(^|\s)print\s*\(', multiLine: true).hasMatch(source);

void main() {
  group('MA111 CI analyze scope', () {
    test('tool/ dart files that print carry ignore_for_file', () {
      final offenders = <String>[];
      for (final file in dartFiles('tool')) {
        final source = file.readAsStringSync();
        if (printsIn(source) &&
            !source.contains('// ignore_for_file: avoid_print')) {
          offenders.add(file.path);
        }
      }
      expect(
        offenders,
        isEmpty,
        reason:
            'bare flutter analyze (CI) fails on avoid_print '
            'infos under tool/; add a file-level ignore with a '
            'CLI-output justification or stop printing',
      );
    });

    test('budget_audit keeps its CLI ignore and stays pure dart', () {
      final source = File('tool/budget_audit.dart').readAsStringSync();
      expect(source, contains('// ignore_for_file: avoid_print'));
      expect(source, contains("import 'dart:io';"));
      expect(source, isNot(contains('package:flutter')));
    });

    test('lib/ has no blanket avoid_print ignore', () {
      final offenders = <String>[];
      for (final file in dartFiles('lib')) {
        if (file.readAsStringSync().contains('ignore_for_file: avoid_print')) {
          offenders.add(file.path);
        }
      }
      expect(
        offenders,
        isEmpty,
        reason:
            'production code must not silence avoid_print '
            'file-wide; use a scoped ignore with justification',
      );
    });

    test('prepare.sh pilot contract cmp target exists locally', () {
      // Candidate-1 coupling from the MA111 audit: prepare.sh
      // cmps the contracts pilot against the bundled asset.
      // Both must exist and match in this tree; a REV-side
      // contracts edit must land with the asset updated too.
      final contract = File('../../packages/contracts/pilot.json');
      final asset = File('assets/pilot.json');
      expect(contract.existsSync(), isTrue);
      expect(asset.existsSync(), isTrue);
      expect(asset.readAsBytesSync(), contract.readAsBytesSync());
    });
  });
}
