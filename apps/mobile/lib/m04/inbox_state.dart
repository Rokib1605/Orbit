import 'package:flutter/foundation.dart';

/// M04 Checkpoint 1 — connected inbox load/connection state.
/// MA01b — verified retry (ChatGPT CP1 review point 1).
///
/// The inbox itself is a projection of [OrbitStore] rooms (local
/// preview sample data, or the paired USB account when connected).
/// This controller tracks how that projection should be presented:
/// ready, loading (skeletons), offline (cached rows plus a banner),
/// error (banner with retry), or revoked (session ended; sign-in
/// required, no live claim).
///
/// Retry honesty rules:
/// * A refresh that merely completes without throwing does NOT mean
///   the network is live. Connected retry must go through
///   [InboxController.retryVerified] with a probe that performs a
///   genuine round-trip and checks the reported connection status;
///   only [RetryOutcome.verifiedLive] clears the offline banner as
///   "live".
/// * The legacy [InboxController.retry] path is a LOCAL reload only
///   (preview rows re-shown). It records [RetryOutcome.localReloaded]
///   and never sets [InboxController.verifiedLive].
enum InboxLoadState { ready, loading, offline, error, revoked }

/// Verified outcome of a retry attempt. The probe — not the absence
/// of an exception — decides which of these applies.
enum RetryOutcome {
  /// A real RPC round-trip succeeded AND the connection status is
  /// live. The only outcome that may clear offline as "live".
  verifiedLive,

  /// Refresh completed but the connection is still not live
  /// (status != live, probe failed softly). Banner stays.
  stillOffline,

  /// Local-preview reload only. No network was contacted and no
  /// live/synced claim may be derived from it.
  localReloaded,

  /// Retry threw a non-session error.
  failed,

  /// Session invalid/expired/revoked (401-class). Distinct from
  /// offline: the user must sign in again; nothing is live.
  revoked,
}

/// Probe injected by connected mode. It must perform the refresh /
/// round-trip itself and report the verified outcome.
typedef RetryProbe = Future<RetryOutcome> Function();

/// Error codes that mean the session is gone, not merely offline.
const sessionFailureCodes = {
  'sign_in',
  'session_changed',
  'session_ended',
  'session_revoked',
  'revoked',
  'unauthorized',
  'unauthenticated',
};

/// Extract a machine code from common failure shapes without
/// depending on a specific package's exception type.
String? failureCodeOf(Object error) {
  try {
    final dynamic e = error;
    final code = e.code;
    if (code is String) return code;
  } catch (_) {
    // No `code` property; fall through.
  }
  return null;
}

bool isSessionFailure(Object error) {
  final code = failureCodeOf(error);
  return code != null && sessionFailureCodes.contains(code);
}

class InboxController extends ChangeNotifier {
  InboxLoadState _state = InboxLoadState.ready;
  bool _retrying = false;
  bool _disposed = false;
  bool _verifiedLive = false;
  RetryOutcome? _lastOutcome;

  /// Injectable LOCAL reload action (preview). Connected mode must
  /// use [onVerifyRetry] instead; see class docs.
  Future<void> Function()? onRetry;

  /// Injectable verified probe (connected/Network Lab). When set,
  /// [retry] delegates to [retryVerified] so callers cannot
  /// accidentally take the unverified path in connected mode.
  RetryProbe? onVerifyRetry;

  InboxLoadState get state => _state;
  bool get retrying => _retrying;
  bool get isLoading => _state == InboxLoadState.loading;
  bool get isOffline => _state == InboxLoadState.offline;
  bool get hasError => _state == InboxLoadState.error;
  bool get isRevoked => _state == InboxLoadState.revoked;

  /// True only after a probe returned [RetryOutcome.verifiedLive]
  /// and nothing since has contradicted it. Local reloads, plain
  /// refresh completion and [setReady] never set this.
  bool get verifiedLive => _verifiedLive;

  RetryOutcome? get lastOutcome => _lastOutcome;

  void _set(InboxLoadState next) {
    if (_disposed) return;
    if (next != InboxLoadState.ready) _verifiedLive = false;
    if (_state == next) return;
    _state = next;
    notifyListeners();
  }

  void setLoading() => _set(InboxLoadState.loading);
  void setOffline() => _set(InboxLoadState.offline);
  void setError() => _set(InboxLoadState.error);
  void setRevoked() => _set(InboxLoadState.revoked);

  /// Present rows without any live claim (e.g. preview ready).
  /// Does not set [verifiedLive].
  void setReady() => _set(InboxLoadState.ready);

  /// Verified retry: run [probe] (or [onVerifyRetry]) and map its
  /// outcome to state. Returns true only for verifiedLive and
  /// localReloaded (rows may be shown); the banner-as-live clears
  /// only on verifiedLive.
  Future<bool> retryVerified([RetryProbe? probe]) async {
    if (_retrying) return false;
    final run = probe ?? onVerifyRetry;
    if (run == null) return retry();
    _retrying = true;
    _set(InboxLoadState.loading);
    try {
      final outcome = await run();
      _lastOutcome = outcome;
      _retrying = false;
      switch (outcome) {
        case RetryOutcome.verifiedLive:
          _verifiedLive = true;
          _state = InboxLoadState.ready;
          if (!_disposed) notifyListeners();
          return true;
        case RetryOutcome.localReloaded:
          _set(InboxLoadState.ready);
          return true;
        case RetryOutcome.stillOffline:
          _set(InboxLoadState.offline);
          return false;
        case RetryOutcome.revoked:
          _set(InboxLoadState.revoked);
          return false;
        case RetryOutcome.failed:
          _set(InboxLoadState.error);
          return false;
      }
    } catch (e) {
      _retrying = false;
      if (isSessionFailure(e)) {
        _lastOutcome = RetryOutcome.revoked;
        _set(InboxLoadState.revoked);
      } else {
        _lastOutcome = RetryOutcome.failed;
        _set(InboxLoadState.error);
      }
      return false;
    }
  }

  /// Legacy entry point kept for preview/tests. If a verified probe
  /// is installed it is used; otherwise this is a local reload and
  /// records [RetryOutcome.localReloaded] — never a live claim.
  Future<bool> retry([Future<void> Function()? action]) async {
    if (onVerifyRetry != null) return retryVerified();
    if (_retrying) return false;
    _retrying = true;
    _set(InboxLoadState.loading);
    try {
      await (onRetry ?? action)?.call();
      _retrying = false;
      _lastOutcome = RetryOutcome.localReloaded;
      _set(InboxLoadState.ready);
      return true;
    } catch (e) {
      _retrying = false;
      if (isSessionFailure(e)) {
        _lastOutcome = RetryOutcome.revoked;
        _set(InboxLoadState.revoked);
      } else {
        _lastOutcome = RetryOutcome.failed;
        _set(InboxLoadState.error);
      }
      return false;
    }
  }

  @override
  void dispose() {
    _disposed = true;
    super.dispose();
  }
}

const _months = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const _monthsBn = [
  'জানু',
  'ফেব্রু',
  'মার্চ',
  'এপ্রি',
  'মে',
  'জুন',
  'জুলা',
  'আগ',
  'সেপ্টে',
  'অক্টো',
  'নভে',
  'ডিসে',
];
const _weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const _weekdaysBn = ['সোম', 'মঙ্গল', 'বুধ', 'বৃহঃ', 'শুক্র', 'শনি', 'রবি'];
const _bnDigitChars = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

String _bnDigits(String value) => value.replaceAllMapped(
  RegExp(r'[0-9]'),
  (m) => _bnDigitChars[int.parse(m.group(0)!)],
);

String _clockTime(DateTime t, bool bangla) {
  final hour = t.hour % 12 == 0 ? 12 : t.hour % 12;
  final minute = t.minute.toString().padLeft(2, '0');
  if (bangla) {
    return _bnDigits('$hour:$minute') +
        (t.hour < 12 ? ' পূর্বাহ্ণ' : ' অপরাহ্ণ');
  }
  return '$hour:$minute ${t.hour < 12 ? 'AM' : 'PM'}';
}

/// Inbox timestamp label relative to [now] (injectable for tests):
/// `now`, `5m`, same-day clock time, `Yesterday`, weekday
/// within the last week, then `18 Dec` (with year when different).
/// Future timestamps (clock skew) clamp to `now`/clock time.
/// MA49: [bangla] renders bn month/weekday names and Bengali
/// digits so bn locale does not mix English dates into rows.
String formatInboxTime(DateTime time, DateTime now, {bool bangla = false}) {
  final t = time.toLocal();
  final n = now.toLocal();
  final diff = n.difference(t);
  if (!diff.isNegative && diff.inMinutes < 1) {
    return bangla ? 'এখনই' : 'now';
  }
  if (!diff.isNegative && diff.inMinutes < 60) {
    return bangla
        ? '${_bnDigits('${diff.inMinutes}')} মি.'
        : '${diff.inMinutes}m';
  }
  final sameDay = t.year == n.year && t.month == n.month && t.day == n.day;
  if (sameDay) return _clockTime(t, bangla);
  final yesterday = DateTime(n.year, n.month, n.day - 1);
  if (t.year == yesterday.year &&
      t.month == yesterday.month &&
      t.day == yesterday.day) {
    return bangla ? 'গতকাল' : 'Yesterday';
  }
  if (!diff.isNegative && diff.inDays < 7) {
    return bangla ? _weekdaysBn[t.weekday - 1] : _weekdays[t.weekday - 1];
  }
  final base = bangla
      ? '${_bnDigits('${t.day}')} ${_monthsBn[t.month - 1]}'
      : '${t.day} ${_months[t.month - 1]}';
  if (t.year == n.year) return base;
  return bangla ? '$base ${_bnDigits('${t.year}')}' : '$base ${t.year}';
}
