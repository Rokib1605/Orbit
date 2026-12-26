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
/// what was requested; `core` and `b05` (meetups AND polls,
/// MA66 Muse 1 decision: one `b05` staging rule) in staging
/// additionally require the synthetic-data acknowledgement
/// (`ADDA_SYNTHETIC_DATA=1` server-side); `a05` MLS is lab
/// only. No semantics beyond the contract are invented: an
/// off flag means the backend op returns `unavailable` and
/// the UI must hide or label the feature preview/synthetic.
///
/// MA66: the mirror is NEVER authority. It can only narrow
/// (hide/label preview, refuse locally); it cannot widen a
/// server decision. A server `unavailable` is final and
/// indistinguishable (flag off / unknown / non-member /
/// removed / closed room / roster changed) even when the
/// mirror says on — callers must surface it as unavailable,
/// never retry around it, guess its cause, or fabricate
/// local state. Unknown flag ids are off (see
/// [FlagMirror.effectiveById] and [parseFlagSpec]).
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
  final Set<BackendFlag> _requested;

  /// MA114: unmodifiable view — mutating the returned set
  /// must not turn a gated flag on after construction.
  /// (Const constructor kept for const call sites; pass a
  /// const set, as existing callers do, so the backing set
  /// cannot be mutated through a retained reference either.)
  Set<BackendFlag> get requested => Set.unmodifiable(_requested);

  /// Staging synthetic-data acknowledgement mirror
  /// (`ADDA_SYNTHETIC_DATA=1`). Without it, staging `core`
  /// and `b05` stay off even when requested (MA66).
  final bool syntheticAck;

  const FlagMirror({
    this.environment = AddaEnvironment.lab,
    Set<BackendFlag> requested = const {},
    this.syntheticAck = false,
  }) : _requested = requested;

  /// Default build: lab, nothing opted in, everything gated
  /// is preview/synthetic.
  static const FlagMirror defaults = FlagMirror();

  bool effective(BackendFlag flag) {
    if (environment == AddaEnvironment.production) return false;
    if (!requested.contains(flag)) return false;
    if (flag == BackendFlag.a05 && environment != AddaEnvironment.lab) {
      return false;
    }
    if ((flag == BackendFlag.core || flag == BackendFlag.b05) &&
        environment == AddaEnvironment.staging &&
        !syntheticAck) {
      return false;
    }
    return true;
  }

  /// MA66: unknown flag id = off, never an error the caller
  /// could fall through and never on. Known ids resolve
  /// exactly like [effective]. This is a local narrowing
  /// check only; it cannot override a server `unavailable`.
  bool effectiveById(String id) {
    final flag = BackendFlag.byId(id);
    return flag != null && effective(flag);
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

/// MA66 (audit N5, High): `ORBIT_USB` alpha-UI guard.
///
/// The compile-time `ORBIT_USB` define selects the alpha
/// phone UI, which widens the shipped surface (different
/// home screen, intro/auth stages skipped). It must never
/// widen a production or production-approved build: only an
/// explicit lab environment (`lab`/`debug`, mirroring
/// `EnvironmentConfig.parse`) with no production approval
/// may select it. Production, staging, unknown/malformed
/// environment names, and `ADDA_PRODUCTION_APPROVED=true`
/// in ANY environment all fail closed to the normal UI —
/// a stray define in a release/approved build changes
/// nothing. Stricter-than-contract is intentional here:
/// the alpha UI is a lab tool, not a staging surface.
bool usbAlphaEnabled({
  required bool usbRequested,
  String environmentName = 'lab',
  String productionApproved = '',
}) {
  if (!usbRequested) return false;
  if (productionApproved.trim().toLowerCase() == 'true') {
    return false;
  }
  final env = environmentName.trim().toLowerCase();
  return env == 'lab' || env == 'debug';
}
