import 'network.dart' show AddaEnvironment;

/// MA38 — client mirror of backend feature flags (REV-03
/// contract, `docs/ADDA_API_CONTRACT.md` on integration-next
/// 821beab2, "Flag mapping client↔backend"):
///
///   backendMeetups=`b05`, attachments/push=`a07`,
///   chat prefs=`b07`, presence=`b01`, calls=`b03`,
///   schedule=`b06`, MLS=`a05` (lab only),
///   history/core content=`core` (X1: lab on, staging
///   synthetic-ack only, production hard-off).
///
/// Client mirror rules (contract: "Client resolver stricter
/// (default off) is acceptable; production must force off
/// regardless"): every flag is opt-in and DEFAULT OFF in lab
/// and staging; production forces every flag off no matter
/// what was requested; `core` in staging additionally
/// requires the synthetic-data acknowledgement
/// (`ADDA_SYNTHETIC_DATA=1` server-side); `a05` MLS is lab
/// only. No semantics beyond the contract are invented: an
/// off flag means the backend op returns `unavailable` and
/// the UI must hide or label the feature preview/synthetic.
enum BackendFlag {
  b01('b01', 'Presence'),
  b03('b03', 'Call signalling'),
  b05('b05', 'Meetups and availability'),
  b06('b06', 'Scheduled messages'),
  b07('b07', 'Chat preferences'),
  a07('a07', 'Attachments and push registration'),
  a05('a05', 'MLS (lab only)'),
  core('core', 'Core messaging');

  const BackendFlag(this.id, this.label);
  final String id;
  final String label;

  static BackendFlag? byId(String id) {
    for (final flag in values) {
      if (flag.id == id) return flag;
    }
    return null;
  }
}

/// Immutable flag mirror for one environment. [requested] is
/// the explicit opt-in set; empty (the default) means every
/// gated feature is off/preview.
class FlagMirror {
  final AddaEnvironment environment;
  final Set<BackendFlag> requested;

  /// Staging synthetic-data acknowledgement mirror
  /// (`ADDA_SYNTHETIC_DATA=1`). Without it, staging `core`
  /// stays off even when requested.
  final bool syntheticAck;

  const FlagMirror({
    this.environment = AddaEnvironment.lab,
    this.requested = const {},
    this.syntheticAck = false,
  });

  /// Default build: lab, nothing opted in, everything gated
  /// is preview/synthetic.
  static const FlagMirror defaults = FlagMirror();

  bool effective(BackendFlag flag) {
    if (environment == AddaEnvironment.production) return false;
    if (!requested.contains(flag)) return false;
    if (flag == BackendFlag.a05 && environment != AddaEnvironment.lab) {
      return false;
    }
    if (flag == BackendFlag.core &&
        environment == AddaEnvironment.staging &&
        !syntheticAck) {
      return false;
    }
    return true;
  }

  bool get coreEnabled => effective(BackendFlag.core);

  /// True where the server X1 gate itself blocks content
  /// ops (production hard-off; staging without synthetic
  /// ack). Only there is `unavailable` treated as gate
  /// preservation; in lab it keeps its access-loss meaning.
  bool get coreGateBlocksContent =>
      environment == AddaEnvironment.production ||
      (environment == AddaEnvironment.staging && !syntheticAck);

  /// Honest UI label for a gated feature. Never promises
  /// delivery, E2EE or production availability.
  String labelFor(BackendFlag flag) => effective(flag)
      ? '${flag.label}: preview (synthetic/lab only)'
      : '${flag.label}: preview — not available yet';

  /// Core-messaging banner copy for the X1 gate.
  String get coreGateLabel => coreEnabled
      ? 'Core messaging: preview (synthetic/lab only). '
            'Not end-to-end encrypted yet.'
      : 'Core messaging is a preview and is not available '
            'in this build yet. Drafts and queued messages '
            'stay on this device. Account settings still work.';
}

/// X1 core-gate op classification (REV-03 contract, exact
/// lists). Content ops run only in lab, or staging with
/// synthetic ack; production hard-off (`unavailable`) until
/// MLS+IdP gates pass. Account ops are not content-gated.
/// Unknown ops fail closed (treated as gated).
abstract final class CoreGate {
  static const Set<String> contentOps = {
    'send',
    'edit',
    'delete',
    'heart',
    'sync',
    'sync_all',
    'history',
    'inbox',
    'read',
    'create',
    'add_member',
    'remove',
    'transfer_owner',
    'rooms',
  };

  static const Set<String> accountOps = {
    'friends',
    'invite',
    'accept',
    'block',
    'unblock',
    'scope',
    'devices',
    'device_rename',
    'device_revoke',
    'logout',
    'logout_all',
    'sessions_list',
  };

  static bool isContentOp(String op) => contentOps.contains(op);
  static bool isAccountOp(String op) => accountOps.contains(op);

  /// True when [op] must be treated as gated/preview under
  /// [mirror]: content ops while core is off, and unknown
  /// ops always (fail closed). Account ops are never gated
  /// by X1.
  static bool isGated(String op, FlagMirror mirror) {
    if (isAccountOp(op)) return false;
    if (isContentOp(op)) return !mirror.coreEnabled;
    return true;
  }
}

/// Strict parser for backend-style flag strings
/// (`name:on|off`, comma-separated), mirroring the contract:
/// unknown or malformed entries are an error, never silently
/// ignored (fail closed). Returns the requested-on set.
Set<BackendFlag> parseFlagSpec(String spec) {
  final out = <BackendFlag>{};
  if (spec.trim().isEmpty) return out;
  // MA41: bounded input, and exception text never echoes
  // the input (it may be pasted config containing other
  // material). Duplicate entries keep the designed,
  // tested last-wins semantics for local config.
  if (spec.length > 256) {
    throw const FormatException('Flag spec too long');
  }
  for (final part in spec.split(',')) {
    final kv = part.trim().split(':');
    if (kv.length != 2 || (kv[1] != 'on' && kv[1] != 'off')) {
      throw const FormatException('Malformed flag entry');
    }
    final flag = BackendFlag.byId(kv[0].trim());
    if (flag == null) {
      throw const FormatException('Unknown flag');
    }
    if (kv[1] == 'on') {
      out.add(flag);
    } else {
      out.remove(flag);
    }
  }
  return out;
}
