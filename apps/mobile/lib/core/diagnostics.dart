import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show Clipboard, ClipboardData;

import 'l10n.dart';
import 'two_phone_runbook.dart';

/// MA29 — diagnostics and support (brief §22).
///
/// SAFETY BOUNDARY: diagnostics contain only structured codes,
/// counts, states and MA13 correlation ids. They NEVER contain
/// tokens, keys, plaintext messages, exact location, push tokens
/// or account identifiers. The event API accepts no free text at
/// all; codes/correlation ids are allowlist-validated, and the
/// final export passes through [redactText] as defence in depth.
/// Nothing is sent anywhere automatically: export is
/// user-initiated, previewed verbatim, and copied by the user.
/// There is no crash-reporting backend in this build.

enum DiagnosticCategory {
  network,
  sync,
  auth,
  storage,
  media,
  calls,
  lifecycle,
  error,
}

class DiagnosticEvent {
  const DiagnosticEvent({
    required this.at,
    required this.category,
    required this.code,
    this.correlationId,
    this.count,
  });

  final DateTime at;
  final DiagnosticCategory category;

  /// Allowlist-validated machine code, e.g. `rate_limited`.
  final String code;

  /// MA13 local correlation id (`req-<n>-<base36>`), never a token.
  final String? correlationId;

  /// Optional aggregate count (queue size, rooms, ...).
  final int? count;

  Map<String, Object?> toJson() => {
    'at': at.toUtc().toIso8601String(),
    'category': category.name,
    // MA58: re-sanitize on export; the const constructor is
    // public, so a directly-constructed event must not bypass
    // the allowlists DiagnosticsLog.record applies.
    'code': sanitizeDiagnosticCode(code),
    if (sanitizeCorrelationId(correlationId) != null)
      'correlationId': sanitizeCorrelationId(correlationId),
    // MA68: counts are aggregates; a negative/huge corrupt
    // count is omitted rather than exported as fact.
    if (count case final c? when c >= 0 && c <= 1000000000) 'count': c,
  };
}

final _codePattern = RegExp(r'^[a-z0-9][a-z0-9_.\-]{0,63}$');
final _correlationPattern = RegExp(r'^req-\d+-[a-z0-9]{1,16}$');

/// Codes that fail the allowlist are replaced, never passed
/// through: a caller accidentally passing a token or message as
/// a "code" must not reach the log.
String sanitizeDiagnosticCode(String code) =>
    _codePattern.hasMatch(code) ? code : 'redacted_code';

String? sanitizeCorrelationId(String? id) =>
    id != null && _correlationPattern.hasMatch(id) ? id : null;

/// Bounded in-memory event ring. Not persisted: diagnostics from
/// a previous session (or previous account) never leak into a
/// later export.
class DiagnosticsLog {
  // MA68: capacity is clamped into a sane ring bound. A
  // negative capacity previously made record() throw a
  // RangeError from removeRange; a huge one defeats the
  // bounded-memory guarantee.
  DiagnosticsLog({int capacity = 200, DateTime Function()? now})
    : capacity = capacity.clamp(0, 1000),
      _now = now ?? DateTime.now;

  final int capacity;
  final DateTime Function() _now;
  final List<DiagnosticEvent> _events = [];

  List<DiagnosticEvent> get events => List.unmodifiable(_events);

  void record(
    DiagnosticCategory category,
    String code, {
    String? correlationId,
    int? count,
  }) {
    _events.add(
      DiagnosticEvent(
        at: _now(),
        category: category,
        code: sanitizeDiagnosticCode(code),
        correlationId: sanitizeCorrelationId(correlationId),
        count: count != null && count >= 0 && count <= 1000000000
            ? count
            : null,
      ),
    );
    if (_events.length > capacity) {
      _events.removeRange(0, _events.length - capacity);
    }
  }

  /// Record a structured API/connected failure by code only.
  void recordError(String code, {String? correlationId}) =>
      record(DiagnosticCategory.error, code, correlationId: correlationId);

  void clear() => _events.clear();

  Map<String, int> get codeHistogram {
    final out = <String, int>{};
    for (final e in _events) {
      out[e.code] = (out[e.code] ?? 0) + 1;
    }
    return out;
  }
}

/// Process-wide log. Account switch / logout must call [clear]
/// via the same cleanup paths that wipe account state.
final diagnosticsLog = DiagnosticsLog();

final _bearerPattern = RegExp(
  r'\bBearer\s+[A-Za-z0-9._\-+/=]+',
  caseSensitive: false,
);
final _jwtPattern = RegExp(
  r'\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}\.[A-Za-z0-9_\-]{4,}\b',
);
// MA41: also matches JSON-quoted forms ("accessToken": "…",
// "password": "short") and camelCase/kebab key spellings —
// the previous pattern required an unquoted key immediately
// followed by : or =, so short JSON secrets passed through.
final _secretAssignment = RegExp(
  r'''["']?\b(access[_-]?token|refresh[_-]?token|push[_-]?token|'''
  r'''id[_-]?token|client[_-]?secret|token|secret|password|passwd|'''
  r'''private[_-]?key|api[_-]?key|authorization)\b["']?\s*[:=]\s*'''
  r'''["']?[^\s"',}]+''',
  caseSensitive: false,
);
// MA58: also BD local format (01XXXXXXXXX, 01712-345678,
// 01712 345678) and spaced international (+880 1712-345678) —
// the forms users actually write.
final _phonePattern = RegExp(
  r'(\+\d{1,3}[- ]?\d{3,5}[- ]?\d{4,6}\b|\+\d{7,15}\b|'
  r'\b01[3-9]\d{2}[- ]?\d{6}\b|\b\d{3}[- ]\d{3,4}[- ]\d{4}\b)',
);
// MA64: deep-link codes/ids. An invite or enrollment code
// is short enough to pass the long-blob rule and has no
// secret-assignment shape, so a logged link previously
// reached the export verbatim — as did a bare enrollment
// code (`enr_…`) and account-scoped chat/meetup/call ids.
final _deepLinkPattern = RegExp(
  r'((?:adda://(?:invite|enroll|chat|meetup|call)/|'
  r'https://adda\.app/(?:invite|enroll)/))[A-Za-z0-9_-]+',
);
final _enrollmentCodePattern = RegExp(r'\benr_[A-Za-z0-9_-]{4,}\b');
final _longBlobPattern = RegExp(r'\b[A-Za-z0-9+/_\-]{40,}={0,2}\b');
final _coordinatePattern = RegExp(r'-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}');
final _emailPattern = RegExp(r'\b[\w.+\-]+@[\w\-]+\.[\w.\-]+\b');

/// Defence-in-depth scrubber for any text that reaches an export.
/// Structured events should never need it; if a future caller
/// adds free text, secrets are removed before the user sees the
/// preview, so what is previewed is exactly what leaves.
String redactText(String input) =>
    // MA68: bound the scrubber input. Exports are built from
    // bounded snapshots; anything larger is truncated with a
    // marker instead of running regexes over megabytes.
    (input.length > 262144
            ? '${input.substring(0, 262144)}\n[truncated]'
            : input)
        .replaceAllMapped(_deepLinkPattern, (m) => '${m.group(1)}[redacted]')
        .replaceAll(_enrollmentCodePattern, '[redacted-enrollment-code]')
        .replaceAll(_bearerPattern, 'Bearer [redacted]')
        .replaceAll(_jwtPattern, '[redacted-jwt]')
        .replaceAllMapped(_secretAssignment, (m) => '${m.group(1)}=[redacted]')
        .replaceAll(_coordinatePattern, '[redacted-location]')
        .replaceAll(_emailPattern, '[redacted-email]')
        .replaceAll(_phonePattern, '[redacted-phone]')
        .replaceAll(_longBlobPattern, '[redacted-blob]');

/// Immutable, counts-and-states-only snapshot for export.
class DiagnosticsSnapshot {
  const DiagnosticsSnapshot({
    required this.appVersion,
    required this.generatedAt,
    required this.connectionState,
    required this.environment,
    required Map<String, int> counts,
    required List<DiagnosticEvent> events,
    this.lastSyncAgeSeconds,
  }) : _counts = counts,
       _events = events;

  final String appVersion;
  final DateTime generatedAt;

  /// State name only (e.g. connected/offline/preview).
  final String connectionState;

  /// Environment name only (lab/staging), never a URL with
  /// credentials.
  final String environment;

  /// Aggregate counts: conversations, unread, outbox queued...
  /// MA114: unmodifiable views — a snapshot is immutable;
  /// mutating the returned collections must not rewrite
  /// what a later export contains. (Const constructor
  /// kept; export paths additionally allowlist/clamp.)
  final Map<String, int> _counts;
  Map<String, int> get counts => Map.unmodifiable(_counts);
  final List<DiagnosticEvent> _events;
  List<DiagnosticEvent> get events => List.unmodifiable(_events);
  final int? lastSyncAgeSeconds;

  // MA41: appVersion and count keys are caller-supplied
  // strings; without allowlisting they are a free-text
  // channel into the export (message text, identifiers).
  static String _safeVersion(String v) =>
      RegExp(r'^[A-Za-z0-9][A-Za-z0-9.+_-]{0,31}$').hasMatch(v)
      ? v
      : 'redacted';

  Map<String, int> get _safeCounts {
    final out = <String, int>{};
    var redacted = 0;
    for (final e in counts.entries) {
      if (out.length >= 100) break;
      final key = RegExp(r'^[A-Za-z][A-Za-z0-9_.-]{0,63}$').hasMatch(e.key)
          ? e.key
          : 'redacted_count_${redacted++}';
      // MA68: aggregate counts only, bounded; a corrupt
      // negative/huge value is clamped, never exported raw,
      // and a redacted key can never overwrite a real one.
      out.putIfAbsent(key, () => e.value.clamp(0, 1000000000));
    }
    return out;
  }

  /// MA68: export at most the newest 200 events, matching
  /// the log ring bound, whoever constructed the snapshot.
  List<DiagnosticEvent> get _safeEvents =>
      events.length <= 200 ? events : events.sublist(events.length - 200);

  Map<String, Object?> toJson() => {
    'app': 'Adda',
    'appVersion': _safeVersion(appVersion),
    'generatedAt': generatedAt.toUtc().toIso8601String(),
    'connectionState': sanitizeDiagnosticCode(connectionState),
    'environment': sanitizeDiagnosticCode(environment),
    if (lastSyncAgeSeconds != null &&
        lastSyncAgeSeconds! >= 0 &&
        lastSyncAgeSeconds! <= 366 * 24 * 3600)
      'lastSyncAgeSeconds': lastSyncAgeSeconds,
    'counts': _safeCounts,
    'errorCodes': {
      for (final e in _safeEvents)
        if (e.category == DiagnosticCategory.error)
          sanitizeDiagnosticCode(e.code): _safeEvents
              .where(
                (x) =>
                    x.category == DiagnosticCategory.error && x.code == e.code,
              )
              .length,
    },
    'events': [for (final e in _safeEvents) e.toJson()],
    'contains':
        'codes, counts and states only — no message text, '
        'tokens, keys, push tokens or exact location',
  };

  /// The exact text the user previews and copies. Redaction runs
  /// over the finished document so preview == export.
  String exportText() =>
      redactText(const JsonEncoder.withIndent('  ').convert(toJson()));
}

/// Crash/error reporting boundary. No backend exists in this
/// build; the only implementation records the error *type* into
/// the local ring and sends nothing. A future reviewed provider
/// must stay opt-in and inherit the same no-plaintext rule.
abstract interface class CrashReporter {
  bool get isEnabled;
  void report(Object error, StackTrace stack);
}

class LocalOnlyCrashReporter implements CrashReporter {
  LocalOnlyCrashReporter(this.log);

  final DiagnosticsLog log;

  @override
  bool get isEnabled => false;

  @override
  void report(Object error, StackTrace stack) {
    // Type name only: error messages and stack frames can embed
    // file paths, identifiers or user content.
    log.record(
      DiagnosticCategory.error,
      'uncaught_${error.runtimeType.toString().toLowerCase()}',
    );
  }
}

/// Install handlers that record error types locally and then
/// defer to the previous handlers (debug red screen etc. is
/// unchanged). Nothing leaves the device.
void installLocalErrorHandlers(CrashReporter reporter) {
  final previousFlutter = FlutterError.onError;
  FlutterError.onError = (details) {
    reporter.report(details.exception, details.stack ?? StackTrace.empty);
    previousFlutter?.call(details);
  };
  final previousPlatform = PlatformDispatcher.instance.onError;
  PlatformDispatcher.instance.onError = (error, stack) {
    reporter.report(error, stack);
    return previousPlatform?.call(error, stack) ?? false;
  };
}

/// User-initiated diagnostics: verbatim preview, copy to
/// clipboard, clear. Share-sheet sending is unavailable in this
/// build (no Android shell/plugin) and is labelled as such —
/// nothing is sent automatically.
///
/// MA83: copy is gated by a redaction warning (the exact
/// previewed text is what leaves; anyone it is pasted to can
/// read it; copying sends nothing), and all chrome renders
/// in Bangla too — English unchanged. The exported JSON
/// itself stays machine-shaped codes/counts in both locales.
class DiagnosticsScreen extends StatefulWidget {
  const DiagnosticsScreen({super.key, required this.snapshotBuilder});

  final DiagnosticsSnapshot Function() snapshotBuilder;

  @override
  State<DiagnosticsScreen> createState() => _DiagnosticsScreenState();
}

class _DiagnosticsScreenState extends State<DiagnosticsScreen> {
  late String _export;

  @override
  void initState() {
    super.initState();
    _export = widget.snapshotBuilder().exportText();
  }

  String _t(BuildContext context, String en, String bn) =>
      context.appLanguage.usesBanglaChrome ? bn : en;

  Future<void> _copyWithWarning(BuildContext context) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        scrollable: true,
        title: Text(
          _t(context, 'Check before sharing', 'শেয়ার করার আগে দেখুন'),
        ),
        content: SingleChildScrollView(
          child: Text(
            _t(
              context,
              'This copies the exact redacted text previewed '
                  'above: codes, counts and connection state '
                  'only — no message text, tokens, keys, push '
                  'tokens or exact location. Copying sends '
                  'nothing, but anyone you paste it to can read '
                  'it. Review it first and share only with '
                  'someone you trust.',
              'এটি উপরে দেখানো হুবহু সংশোধিত লেখাটি কপি করে: '
                  'শুধু কোড, সংখ্যা ও সংযোগের অবস্থা — বার্তার '
                  'লেখা, টোকেন, চাবি, পুশ টোকেন বা সঠিক অবস্থান '
                  'নেই। কপি করলে কিছু পাঠানো হয় না, তবে যাকে '
                  'পেস্ট করে দেবেন তিনি তা পড়তে পারবেন। আগে দেখে '
                  'নিন এবং শুধু বিশ্বস্ত কাউকে দিন।',
            ),
          ),
        ),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(
              _t(context, 'Copy diagnostics', 'ডায়াগনস্টিকস কপি করুন'),
            ),
          ),
        ],
      ),
    );
    if (ok != true || !context.mounted) return;
    await Clipboard.setData(ClipboardData(text: _export));
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            _t(context, 'Diagnostics copied', 'ডায়াগনস্টিকস কপি হয়েছে'),
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(_t(context, 'Diagnostics', 'ডায়াগনস্টিকস'))),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.privacy_tip_outlined),
          title: Text(
            _t(context, 'Check before sharing', 'শেয়ার করার আগে দেখুন'),
          ),
          subtitle: Text(
            _t(
              context,
              'Codes, counts and connection state only. No message '
                  'text, tokens, keys, push tokens or exact location. '
                  'Nothing is sent automatically — you preview the exact '
                  'text below and choose whether to copy it.',
              'শুধু কোড, সংখ্যা ও সংযোগের অবস্থা। বার্তার লেখা, '
                  'টোকেন, চাবি, পুশ টোকেন বা সঠিক অবস্থান নেই। '
                  'কিছু স্বয়ংক্রিয়ভাবে পাঠানো হয় না — নিচের হুবহু '
                  'লেখা দেখে আপনি ঠিক করেন কপি করবেন কিনা।',
            ),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.bug_report_outlined),
          title: Text(_t(context, 'Crash reporting', 'ক্র্যাশ রিপোর্টিং')),
          subtitle: Text(
            _t(
              context,
              'Not active in this preview. Errors are counted on '
                  'this device only; no report leaves the phone.',
              'এই প্রিভিউতে চালু নয়। ত্রুটি শুধু এই ডিভাইসে গোনা '
                  'হয়; কোনো রিপোর্ট ফোন থেকে যায় না।',
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 12),
          child: SelectableText(
            _export,
            style: const TextStyle(fontFamily: 'monospace', fontSize: 12),
          ),
        ),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            FilledButton.icon(
              style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: () => _copyWithWarning(context),
              icon: const Icon(Icons.copy_outlined),
              label: Text(
                _t(context, 'Copy diagnostics', 'ডায়াগনস্টিকস কপি করুন'),
              ),
            ),
            OutlinedButton.icon(
              style: OutlinedButton.styleFrom(minimumSize: const Size(48, 48)),
              onPressed: () => setState(() {
                diagnosticsLog.clear();
                _export = widget.snapshotBuilder().exportText();
              }),
              icon: const Icon(Icons.delete_outline),
              label: Text(_t(context, 'Clear events', 'ইভেন্ট মুছুন')),
            ),
          ],
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.share_outlined),
          title: Text(_t(context, 'Send to support', 'সাপোর্টে পাঠান')),
          subtitle: Text(
            _t(
              context,
              'Not available yet — support channels are not open in '
                  'this preview. Copy the text above if a reviewer asks '
                  'for it.',
              'এখনো পাওয়া যাচ্ছে না — এই প্রিভিউতে সাপোর্ট চ্যানেল '
                  'খোলা নেই। পর্যালোচক চাইলে উপরের লেখাটি কপি করুন।',
            ),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.phone_android_outlined),
          title: Text(
            _t(
              context,
              'Synthetic two-phone runbook',
              'কৃত্রিম দুই-ফোন রানবুক',
            ),
          ),
          subtitle: Text(
            _t(
              context,
              '$twoPhonePrepOnlyLabel See TWO_PHONE_RUNBOOK.md. '
                  'Copy the redacted results template, fill it with '
                  'fictional data only, and attach the diagnostics '
                  'export above.',
              'TWO_PHONE_RUNBOOK.md দেখুন। সংশোধিত ফলাফলের '
                  'টেমপ্লেট কপি করুন, শুধু কাল্পনিক ডেটা দিয়ে পূরণ '
                  'করুন এবং উপরের ডায়াগনস্টিকস রপ্তানি যোগ করুন।',
            ),
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 4),
          child: OutlinedButton.icon(
            key: const Key('ma39-copy-template'),
            style: OutlinedButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () async {
              await Clipboard.setData(
                ClipboardData(text: buildResultsTemplate()),
              );
              if (context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(
                    content: Text(
                      _t(
                        context,
                        'Two-phone template copied',
                        'দুই-ফোন টেমপ্লেট কপি হয়েছে',
                      ),
                    ),
                  ),
                );
              }
            },
            icon: const Icon(Icons.assignment_outlined),
            label: Text(
              _t(
                context,
                'Copy two-phone results template',
                'দুই-ফোন ফলাফলের টেমপ্লেট কপি করুন',
              ),
            ),
          ),
        ),
      ],
    ),
  );
}
