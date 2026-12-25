import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../core/release.dart';

/// MA25 settings/privacy honesty audit.
///
/// Every settings control is classified so nothing claims to work
/// that does not. Backend-dependent controls stay labelled until
/// their contract + provider gates pass (MA14-24).
enum SettingCapability {
  /// Works on this device now (local preference/state).
  workingLocal,

  /// Works against the backend contract when signed in.
  workingBackend,

  /// Visible prototype; labelled, performs no real action.
  previewOnly,

  /// Not available in this build; labelled with the blocker.
  unavailable,
}

class SettingAuditEntry {
  const SettingAuditEntry(this.id, this.capability, this.honestLabel);
  final String id;
  final SettingCapability capability;
  final String honestLabel;
}

/// The audit table reviewer checks against the rendered screens.
const settingsAudit = <SettingAuditEntry>[
  SettingAuditEntry(
    'appearance',
    SettingCapability.workingLocal,
    'Theme, accent, text size, reduced motion — saved on this device',
  ),
  SettingAuditEntry(
    'language',
    SettingCapability.workingLocal,
    'English/বাংলা app chrome (MA26); some screens still English',
  ),
  SettingAuditEntry(
    'notifications',
    SettingCapability.workingLocal,
    'Local preference + quiet hours; push delivery not active yet',
  ),
  SettingAuditEntry(
    'privacy',
    SettingCapability.workingLocal,
    'Presence, last seen, typing, receipts — enforced on this '
        'device; server enforcement arrives with verified accounts',
  ),
  SettingAuditEntry(
    'previews',
    SettingCapability.workingLocal,
    'Message previews in chat list, search and notifications',
  ),
  SettingAuditEntry(
    'blocked',
    SettingCapability.workingLocal,
    'Blocked on this device; server block list not published yet',
  ),
  SettingAuditEntry(
    'storage',
    SettingCapability.workingLocal,
    'Offline data on this device; synthetic only, not encrypted yet',
  ),
  SettingAuditEntry(
    'devices',
    SettingCapability.workingBackend,
    'Sessions and signed device approval when signed in; '
        'preview sign-in is not verified identity',
  ),
  SettingAuditEntry(
    'export',
    SettingCapability.previewOnly,
    'Preview only: counts on this device; no file is created '
        'and no server export is available yet',
  ),
  SettingAuditEntry(
    'deleteAccount',
    SettingCapability.unavailable,
    'Account deletion is not available yet — nothing is deleted '
        'from this screen',
  ),
  SettingAuditEntry(
    'appLock',
    SettingCapability.previewOnly,
    'App lock is off by default and unreviewed; it does not '
        'encrypt your data',
  ),
  SettingAuditEntry(
    'diagnostics',
    SettingCapability.workingLocal,
    'Safe codes/counts preview you copy yourself; crash '
        'reporting not active, nothing sent automatically',
  ),
  SettingAuditEntry(
    'encryption',
    SettingCapability.unavailable,
    'End-to-end encryption is not active yet',
  ),
];

SettingAuditEntry auditEntry(String id) =>
    settingsAudit.firstWhere((e) => e.id == id);

Future<bool> confirmDestructive(
  BuildContext context, {
  required String title,
  required String body,
  required String confirmLabel,
}) async =>
    await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(confirmLabel),
          ),
        ],
      ),
    ) ??
    false;

/// Blocked users, wired to the real local block list. Server-side
/// blocking has no published schema yet, so this is labelled
/// device-local; unblocking asks first.
class BlockedUsersScreen extends StatefulWidget {
  const BlockedUsersScreen({
    super.key,
    required this.blockedNames,
    required this.onUnblock,
  });

  /// userId -> display name for everyone blocked on this device.
  final Map<String, String> Function() blockedNames;
  final void Function(String userId) onUnblock;

  @override
  State<BlockedUsersScreen> createState() => _BlockedUsersScreenState();
}

class _BlockedUsersScreenState extends State<BlockedUsersScreen> {
  @override
  Widget build(BuildContext context) {
    final blocked = widget.blockedNames();
    return Scaffold(
      appBar: AppBar(
        title: Text(chrome(context, 'Blocked accounts', 'ব্লক করা অ্যাকাউন্ট')),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          Text(auditEntry('blocked').honestLabel),
          const SizedBox(height: 12),
          if (blocked.isEmpty)
            const ListTile(
              leading: Icon(Icons.block_outlined),
              title: Text('No one is blocked'),
              subtitle: Text(
                'Blocked people cannot message you on this device.',
              ),
            ),
          for (final entry in blocked.entries)
            ListTile(
              leading: const CircleAvatar(child: Icon(Icons.person_off)),
              title: Text(entry.value),
              subtitle: Text('@${entry.key}'),
              trailing: TextButton(
                onPressed: () async {
                  final ok = await confirmDestructive(
                    context,
                    title: 'Unblock ${entry.value}?',
                    body:
                        'They will be able to message you again on '
                        'this device. Past messages are not restored.',
                    confirmLabel: 'Unblock',
                  );
                  if (ok && mounted) {
                    widget.onUnblock(entry.key);
                    setState(() {});
                  }
                },
                child: Text(chrome(context, 'Unblock', 'আনব্লক করুন')),
              ),
            ),
        ],
      ),
    );
  }
}

/// Data controls, honest about backend state (MA46).
///
/// Muse 1 confirmed there is no deletion/export contract yet,
/// so both are preview-only here: the export row shows
/// preview counts from this device only (no file is created
/// and nothing is exported from a server), and account
/// deletion explains that it is not available yet and deletes
/// nothing — it never pretends success. The separate local
/// wipe row is a device-only action and is not account
/// deletion or server erasure.
class DataControlsScreen extends StatelessWidget {
  const DataControlsScreen({
    super.key,
    required this.localSummary,
    this.onDeleteLocalData,
  });

  /// Counts-only summary of local data (no message text).
  final Map<String, int> Function() localSummary;

  /// Optional real local wipe; when null the row is labelled
  /// unavailable instead of pretending.
  final Future<void> Function()? onDeleteLocalData;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(context.tr('yourData'))),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        ListTile(
          leading: const Icon(Icons.download_outlined),
          title: const Text('Export summary (preview)'),
          subtitle: Text(auditEntry('export').honestLabel),
          onTap: () {
            final summary = localSummary();
            showDialog<void>(
              context: context,
              builder: (dialog) => AlertDialog(
                title: const Text('Export summary (preview)'),
                content: Text(
                  [
                    'Preview counts from this device only:',
                    for (final e in summary.entries) '${e.key}: ${e.value}',
                    '',
                    'This preview creates no file and includes no '
                        'message text. Server export is not '
                        'available yet — there is no export '
                        'contract in this build.',
                  ].join('\n'),
                ),
                actions: [
                  TextButton(
                    onPressed: () => Navigator.pop(dialog),
                    child: Text(chrome(context, 'Done', 'সম্পন্ন')),
                  ),
                ],
              ),
            );
          },
        ),
        ListTile(
          leading: const Icon(Icons.delete_forever_outlined),
          title: const Text('Delete account'),
          subtitle: Text(auditEntry('deleteAccount').honestLabel),
          onTap: () async {
            final ok = await confirmDestructive(
              context,
              title: 'Delete account?',
              body:
                  'Account deletion is not available yet in this '
                  'preview build: there is no verified identity '
                  'or published deletion contract/operation yet. '
                  'Continuing deletes nothing — your account and '
                  'messages stay as they are.',
              confirmLabel: 'I understand',
            );
            if (ok && context.mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                const SnackBar(
                  content: Text(
                    'Nothing was deleted — account deletion is '
                    'not available yet.',
                  ),
                ),
              );
            }
          },
        ),
        ListTile(
          leading: const Icon(Icons.cleaning_services_outlined),
          title: const Text('Delete data on this device'),
          subtitle: Text(
            onDeleteLocalData == null
                ? 'Not available from this screen in this build'
                : 'Removes local preview data from this device only; '
                      'your account is not deleted and nothing is '
                      'erased from a server',
          ),
          onTap: onDeleteLocalData == null
              ? null
              : () async {
                  final ok = await confirmDestructive(
                    context,
                    title: 'Delete data on this device?',
                    body:
                        'Local preview data on this device will be '
                        'removed. This local purge does not delete '
                        'your account or erase anything on a server.',
                    confirmLabel: 'Delete local data',
                  );
                  if (!ok || !context.mounted) return;
                  try {
                    await onDeleteLocalData!();
                  } catch (_) {
                    // Honest failure: never show the success
                    // message unless the wipe actually completed.
                    if (context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        const SnackBar(
                          content: Text(
                            'Deleting local data failed — it may '
                            'still be on this device. Your account '
                            'was not deleted.',
                          ),
                        ),
                      );
                    }
                    return;
                  }
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text('Local data deleted from this device.'),
                      ),
                    );
                  }
                },
        ),
      ],
    ),
  );
}

/// Help & about with honest build status. Version is the MA31
/// single source in core/release.dart (mirrors pubspec.yaml).
class HelpAboutScreen extends StatelessWidget {
  const HelpAboutScreen({
    super.key,
    this.version = addaAppVersion,
    this.onDiagnostics,
  });
  final String version;

  /// MA29: opens the safe-diagnostics preview when wired.
  final VoidCallback? onDiagnostics;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(context.tr('helpAbout'))),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        ListTile(
          leading: const Icon(Icons.info_outline),
          title: const Text('Adda'),
          subtitle: Text('Version $version · preview build'),
        ),
        const ListTile(
          leading: Icon(Icons.verified_user_outlined),
          title: Text('Identity'),
          subtitle: Text(
            'Preview sign-in is not verified identity. Verified '
            'accounts arrive when the identity provider is configured.',
          ),
        ),
        ListTile(
          leading: const Icon(Icons.lock_outline),
          title: const Text('Encryption'),
          subtitle: Text(auditEntry('encryption').honestLabel),
        ),
        ListTile(
          leading: const Icon(Icons.notifications_outlined),
          title: const Text('Notifications'),
          subtitle: Text(auditEntry('notifications').honestLabel),
        ),
        if (onDiagnostics != null)
          ListTile(
            leading: const Icon(Icons.monitor_heart_outlined),
            title: const Text('Diagnostics'),
            subtitle: const Text(
              'Preview safe codes/counts before copying — no '
              'message text, tokens or location',
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: onDiagnostics,
          ),
        const ListTile(
          leading: Icon(Icons.support_agent_outlined),
          title: Text('Get help'),
          subtitle: Text(
            'Support channels are not open yet in this preview. '
            'Nothing you tap here sends a report.',
          ),
        ),
      ],
    ),
  );
}
