import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/m04/attachments.dart';

/// MA65 — privacy copy audit guard.
///
/// Scans every string literal in `lib/` (adjacent literals joined,
/// so a negation split across lines still counts) for claims this
/// build cannot make: E2EE/encryption active, push/message
/// delivery, account deletion, data export, call media flowing,
/// media uploaded, verified identity — in English and Bangla.
/// MA109 extends the claim families to bare verified, backup,
/// sync and upload-in-progress/complete claims (EN/BN).
///
/// A claim is allowed only when its own clause carries a negation
/// or qualifier (not / no / never / synthetic / preview / pending
/// / নয় / না / নেই …), or when the exact string is allowlisted
/// below with the gate that makes it unreachable in this build.
/// See PRIVACY_COPY_AUDIT_MA65.md for the claim -> status matrix.

class _Claim {
  const _Claim(this.name, this.pattern);
  final String name;
  final RegExp pattern;
}

final _claims = <_Claim>[
  _Claim(
    'E2EE',
    RegExp(
      r'end-to-end encrypt|\be2ee\b|এন্ড-টু-এন্ড|এনক্রিপ্ট করা হয়েছে|এনক্রিপ্টেড',
      caseSensitive: false,
    ),
  ),
  _Claim('encrypted', RegExp(r'\bencrypted\b', caseSensitive: false)),
  _Claim(
    'encryption active',
    RegExp(
      r'encryption is (active|enabled|on)\b|encrypts your|'
      r'এনক্রিপশন (সক্রিয়|চালু)',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'push delivered',
    RegExp(
      r'push[^.]{0,40}\bdelivered\b|notifications? (will be|are|is) delivered|'
      r'push delivery is active|পুশ ডেলিভারি সক্রিয়|পুশ পৌঁছেছে',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'delivered',
    RegExp(
      r'\bdelivered\b|delivery (is )?confirmed|পৌঁছেছে|পৌঁছে গেছে|'
      r'ডেলিভারি হয়েছে',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'account deleted',
    RegExp(
      r'account[^.]{0,30}\b(deleted|erased)\b|deleted your account|'
      r'account deletion is (available|complete)|'
      r'অ্যাকাউন্ট মুছে ফেলা হয়েছে|অ্যাকাউন্ট মোছা হয়েছে',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'data export',
    RegExp(
      r'export(ed)? your (data|messages)|your data (has been|was) exported|'
      r'download your data|server export is available|'
      r'ডেটা রপ্তানি করা হয়েছে|আপনার ডেটা রপ্তানি',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'call media',
    RegExp(
      r'media is flowing|(audio|video)[^.]{0,20}is flowing|'
      r'(voice|video) call is (connected|live)|encrypted call|'
      r'call encryption is active|মিডিয়া যাচ্ছে|অডিও/ভিডিও যাচ্ছে',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'uploaded',
    RegExp(
      r'\buploaded\b|\buploading\b|upload (is )?(complete|completed|active)|'
      r'আপলোড করা হয়েছে|আপলোড হয়েছে|আপলোড হচ্ছে|আপলোড সম্পন্ন',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'verified identity',
    RegExp(
      r'identity (is )?verified|verified identity is (active|enabled)|'
      r'signed in \(verified|যাচাই করা পরিচয় সক্রিয়',
      caseSensitive: false,
    ),
  ),
  // MA109: bare verified claims. A gated/preview/not-configured
  // qualifier must sit in the same clause; exact gated labels
  // are allowlisted below with their gate.
  _Claim(
    'verified',
    RegExp(
      r'\bverified\b|যাচাইকৃত|যাচাই করা হয়েছে|যাচাই করা অ্যাকাউন্ট',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'backup',
    RegExp(
      r'backed up|backup (is )?(active|enabled|on|complete|completed)|'
      r'backup complete|ব্যাকআপ করা হয়েছে|ব্যাকআপ সক্রিয়|'
      r'ব্যাকআপ চালু|ব্যাকআপ সম্পন্ন',
      caseSensitive: false,
    ),
  ),
  _Claim(
    'sync',
    RegExp(
      r'\b(re)?synced\b|sync (is )?(active|enabled|on|complete|completed)|'
      r'everything is in sync|background sync|'
      r'সিঙ্ক করা হয়েছে|সিঙ্ক হয়েছে|সিঙ্ক সক্রিয়|সিঙ্ক চালু|'
      r'ব্যাকগ্রাউন্ড সিঙ্ক',
      caseSensitive: false,
    ),
  ),
];

/// Exact MA65 regressions: copy removed by the audit must not
/// creep back in any clause, negated or not.
const _bannedSubstrings = <String>[
  'private conversations',
  'code sent to',
  'agree to the terms',
  'safe to share',
  'recovery is a reviewed ceremony',
  'place in the call is kept',
  'switched to audio-only to keep',
];

/// Negation / qualifier markers. The marker must be in the same
/// clause as the claim (clauses split on `.` `;` and ` — `).
final _negation = RegExp(
  r"\b(not|no|never|nothing|none|without|cannot|unencrypted|"
  r"unavailable|pending|preview|synthetic|prototype|gated|"
  r"disabled|off|until|arrive|arrives|reserved|lab|only|invalid)\b|n't|"
  r'নয়|না|নেই|এখনো|কৃত্রিম|প্রিভিউ|শুধু সিগন্যালিং|ছাড়া|বিহীন|'
  r'হয়নি|বন্ধ|আসবে|কনফিগার হলে|কাল্পনিক|সিন্থেটিক|ল্যাব',
  caseSensitive: false,
);

/// Exact strings allowed despite matching a claim, keyed by
/// `path suffix :: string`. Each is gated/reserved so it cannot
/// render as a live claim in this build; removing the gate means
/// removing the entry and re-auditing (PRIVACY_COPY_AUDIT_MA65.md).
const _allowlist = <String, String>{
  'core/mls.dart :: End-to-end encrypted':
      'Badge only for EncryptionIndicator.established (reviewed '
      'engine + gate on + group established); unreachable now.',
  'core/mls.dart :: Encrypted group members':
      'Panel title only when MLS gate effective and group exists.',
  'm04/attachments.dart :: Encrypted (reviewed)':
      'Reserved enum label; no code path sets reviewedEncrypted '
      '(fromJson forces synthetic since MA65).',
  'm04/message_lifecycle.dart :: Delivered':
      'State label; no producer — contract has no delivered signal.',
  'm04/message_lifecycle.dart :: Delivered to recipient device.':
      'Semantics for the same unreachable delivered state.',
  'core/l10n.dart :: Delivered':
      'String-table label for the unreachable delivered state.',
  'core/l10n.dart :: পৌঁছেছে':
      'Bangla string-table label for the unreachable delivered state.',
  'core/l10n.dart :: delivered':
      'String-table map key (both tables), not rendered copy.',
  'core/release.dart :: reviewed E2EE (MLS)':
      'Release-gate name; its status is blocked in the same entry.',
  'core/release.dart :: verified identity / IdP':
      'Release-gate name; its status is blocked in the same entry.',
  'm04/account.dart :: Verified provider sign-in':
      'IdentityKind.verifiedProvider label only; default identity '
      'is mockPreview and no provider is configured in this build.',
  'm04/account.dart :: যাচাইকৃত প্রদানকারী সাইন ইন':
      'Bangla form of the gated verifiedProvider label above.',
  'm04/account.dart :: Verified provider':
      'UnconfiguredVerifiedProvider.providerName identifier used '
      'to select the not-configured tile; not a live claim.',
  'core/mls.dart :: এন্ড-টু-এন্ড এনক্রিপ্ট করা':
      'Bangla form of the established-only MLS badge above.',
  'm03/auth/auth.dart :: Verified provider — not configured in this build':
      'Disabled auth button; not-configured qualifier is in the '
      'same rendered label after the dash.',
  'm03/auth/auth.dart :: যাচাইকৃত প্রদানকারী — এই বিল্ডে কনফিগার করা নেই':
      'Bangla form of the disabled not-configured auth button.',
  'core/idp_prep.dart :: Verified sign-in (Zitadel) — not configured yet':
      'Gated IdP prep label; not-configured qualifier is in the '
      'same rendered label after the dash.',
  'core/idp_prep.dart :: যাচাইকৃত সাইন ইন (Zitadel) — এখনো চালু নয়':
      'Bangla form of the gated not-configured IdP prep label.',
};

/// Claim names violated by one logical string in [path].
List<String> violationsFor(String path, String logical) {
  final lower = logical.toLowerCase();
  final out = <String>[
    for (final banned in _bannedSubstrings)
      if (lower.contains(banned)) 'banned copy "$banned"',
  ];
  for (final claim in _claims) {
    for (final clause in logical.split(RegExp(r'[.;]|\s—\s'))) {
      if (!claim.pattern.hasMatch(clause)) continue;
      if (_negation.hasMatch(clause)) continue;
      final key = _allowlist.keys.where(
        (k) =>
            path.endsWith(k.split(' :: ').first) &&
            k.split(' :: ').last == logical.trim(),
      );
      if (key.isNotEmpty) continue;
      out.add('${claim.name} in "$logical"');
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// String-literal extraction (comments skipped, adjacent literals
// joined, interpolation placeholders kept, nested literals emitted)
// ---------------------------------------------------------------------------

class _Literal {
  const _Literal(this.text, this.end, this.nested);
  final String text;
  final int end;
  final List<String> nested;
}

bool _isQuote(String s, int i) => i < s.length && (s[i] == "'" || s[i] == '"');

_Literal? _parseLiteral(String s, int start) {
  var i = start;
  var raw = false;
  if (i < s.length && s[i] == 'r' && _isQuote(s, i + 1)) {
    raw = true;
    i++;
  }
  if (!_isQuote(s, i)) return null;
  final quote = s[i];
  final triple = s.startsWith(quote * 3, i);
  i += triple ? 3 : 1;
  final buf = StringBuffer();
  final nested = <String>[];
  while (i < s.length) {
    if (triple ? s.startsWith(quote * 3, i) : s[i] == quote) {
      return _Literal(buf.toString(), i + (triple ? 3 : 1), nested);
    }
    final c = s[i];
    if (!raw && c == r'\' && i + 1 < s.length) {
      buf.write(s[i + 1]);
      i += 2;
      continue;
    }
    if (!raw && c == r'$' && i + 1 < s.length && s[i + 1] == '{') {
      // Interpolation: skip balanced braces, collecting any
      // nested string literals as their own logical strings.
      var depth = 0;
      i++;
      while (i < s.length) {
        if (s[i] == '{') depth++;
        if (s[i] == '}') {
          depth--;
          if (depth == 0) {
            i++;
            break;
          }
        }
        final inner = _parseLiteral(s, i);
        if (inner != null) {
          nested.add(inner.text);
          nested.addAll(inner.nested);
          i = inner.end;
          continue;
        }
        i++;
      }
      buf.write(' ');
      continue;
    }
    if (!triple && c == '\n') return null; // unterminated; bail
    buf.write(c);
    i++;
  }
  return null;
}

int _skipSpaceAndComments(String s, int i) {
  while (i < s.length) {
    if (s[i].trim().isEmpty) {
      i++;
    } else if (s.startsWith('//', i)) {
      final nl = s.indexOf('\n', i);
      i = nl < 0 ? s.length : nl + 1;
    } else if (s.startsWith('/*', i)) {
      var depth = 1;
      i += 2;
      while (i < s.length && depth > 0) {
        if (s.startsWith('/*', i)) depth++;
        if (s.startsWith('*/', i)) depth--;
        i++;
      }
    } else {
      break;
    }
  }
  return i;
}

/// All logical strings in [source] with 1-based start lines.
List<({int line, String text})> logicalStrings(String source) {
  final out = <({int line, String text})>[];
  var i = 0;
  int lineAt(int index) =>
      '\n'.allMatches(source.substring(0, index)).length + 1;
  while (i < source.length) {
    final skipped = _skipSpaceAndComments(source, i);
    if (skipped != i) {
      // Comments/whitespace consumed; a literal may follow.
      i = skipped;
      continue;
    }
    final first = _parseLiteral(source, i);
    if (first == null) {
      i++;
      continue;
    }
    final line = lineAt(i);
    var text = first.text;
    final nested = [...first.nested];
    var end = first.end;
    // Join adjacent literals ('a' 'b' across lines).
    while (true) {
      final next = _skipSpaceAndComments(source, end);
      final joined = _parseLiteral(source, next);
      if (joined == null) break;
      text += joined.text;
      nested.addAll(joined.nested);
      end = joined.end;
    }
    out.add((line: line, text: text));
    for (final n in nested) {
      out.add((line: line, text: n));
    }
    i = end;
  }
  return out;
}

void main() {
  group('MA65 matcher self-check', () {
    test('flags unnegated EN and BN claims', () {
      expect(violationsFor('lib/x.dart', 'End-to-end encrypted'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Push will be delivered'), isNotEmpty);
      expect(
        violationsFor('lib/x.dart', 'Your account was deleted'),
        isNotEmpty,
      );
      expect(violationsFor('lib/x.dart', 'Export your data'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Media is flowing'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'File uploaded'), isNotEmpty);
      expect(
        violationsFor('lib/x.dart', 'বার্তা এনক্রিপ্ট করা হয়েছে'),
        isNotEmpty,
      );
      expect(violationsFor('lib/x.dart', 'পুশ ডেলিভারি সক্রিয়'), isNotEmpty);
      // MA109 claim families.
      expect(violationsFor('lib/x.dart', 'Verified account'), isNotEmpty);
      expect(
        violationsFor('lib/x.dart', 'Your chats are backed up'),
        isNotEmpty,
      );
      expect(violationsFor('lib/x.dart', 'Backup is active'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'All chats synced'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Background sync is on'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Uploading photo'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Upload complete'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Delivery confirmed'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'Encryption is on'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'যাচাইকৃত অ্যাকাউন্ট'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'ব্যাকআপ করা হয়েছে'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'সব সিঙ্ক হয়েছে'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'ছবি আপলোড হচ্ছে'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'বার্তা পৌঁছে গেছে'), isNotEmpty);
      expect(violationsFor('lib/x.dart', 'এনক্রিপশন চালু'), isNotEmpty);
    });

    test('passes negated / qualified copy in the same clause', () {
      expect(
        violationsFor('lib/x.dart', 'End-to-end encryption is not active yet'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'No push will be delivered.'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'Nothing was deleted — not available yet'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'Synthetic transfer — not uploaded'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'পুশ ডেলিভারি এখনো সক্রিয় নয়'),
        isEmpty,
      );
      expect(violationsFor('lib/x.dart', 'কোনো মিডিয়া যাচ্ছে না'), isEmpty);
      // MA109 qualified forms pass in the same clause.
      expect(
        violationsFor(
          'lib/x.dart',
          'Verified sign-in is not active yet (preview)',
        ),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'Backup (preview) — not available yet'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'Offline, last synced rooms (synthetic)'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'Uploading 40% (not confirmed yet)'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'যাচাইকৃত সাইন ইন এখনো চালু নয়'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'ব্যাকআপ এখনো পাওয়া যাচ্ছে না'),
        isEmpty,
      );
      expect(
        violationsFor('lib/x.dart', 'সিঙ্ক হয়নি (কৃত্রিম/ল্যাব)'),
        isEmpty,
      );
      expect(violationsFor('lib/x.dart', 'কিছু আপলোড হয়নি'), isEmpty);
    });

    test('a negation in another clause does not excuse a claim', () {
      expect(
        violationsFor(
          'lib/x.dart',
          'End-to-end encrypted. Push delivery is not active yet.',
        ),
        isNotEmpty,
      );
    });
  });

  test('MA65 no banned privacy claims in lib strings', () {
    final files =
        Directory('lib')
            .listSync(recursive: true)
            .whereType<File>()
            .where((f) => f.path.endsWith('.dart'))
            .toList()
          ..sort((a, b) => a.path.compareTo(b.path));
    expect(files, isNotEmpty);
    final violations = <String>[];
    var scanned = 0;
    for (final file in files) {
      for (final literal in logicalStrings(file.readAsStringSync())) {
        scanned++;
        for (final v in violationsFor(file.path, literal.text)) {
          violations.add('${file.path}:${literal.line}: $v');
        }
      }
    }
    expect(scanned, greaterThan(500), reason: 'scanner must cover lib');
    expect(violations, isEmpty, reason: violations.join('\n'));
  });

  test('MA65 stored JSON cannot assert reviewed encryption', () {
    final manifest = AttachmentManifest.fromJson({
      'kind': 'photo',
      'name': 'sample.jpg',
      'mime': 'image/jpeg',
      'size': 10,
      'encryption': 'reviewedEncrypted',
    });
    expect(manifest, isNotNull);
    expect(
      manifest!.encryptionState,
      AttachmentEncryptionState.syntheticUnencrypted,
    );
    expect(manifest.encryptionState.label, contains('Not encrypted'));
  });
}
