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
    'backup',
    SettingCapability.unavailable,
    'Backup is not available yet: no backup file or cloud copy '
        'is created and nothing can be restored from this screen',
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

/// MA104: audit-row honesty label in the chrome language,
/// picked at display time. The audit table stays the English
/// source of truth (byte-identical in English); Bangla renders
/// the same honest claim — nothing unavailable/preview-only is
/// upgraded in translation. An unknown id renders generic
/// copy and is never echoed.
String settingAuditLabel(String id, {bool bangla = false}) {
  final entry = settingsAudit.where((e) => e.id == id).firstOrNull;
  if (entry == null) {
    return chromeFor(bangla, 'Preview only', 'শুধু প্রিভিউ');
  }
  if (!bangla) return entry.honestLabel;
  return switch (id) {
    'appearance' =>
      'থিম, অ্যাকসেন্ট, লেখার আকার, কম মোশন — এই ডিভাইসে সংরক্ষিত',
    'language' =>
      'English/বাংলা অ্যাপ ক্রোম (MA26); কিছু স্ক্রিন এখনো ইংরেজিতে',
    'notifications' =>
      'স্থানীয় পছন্দ ও নীরব সময়; পুশ ডেলিভারি এখনো চালু হয়নি',
    'privacy' =>
      'উপস্থিতি, শেষ দেখা, টাইপিং, রসিদ — এই ডিভাইসে কার্যকর; '
          'সার্ভার কার্যকরকরণ যাচাই করা অ্যাকাউন্টের সঙ্গে আসবে',
    'previews' => 'চ্যাট তালিকা, খোঁজা ও বিজ্ঞপ্তিতে বার্তার প্রিভিউ',
    'blocked' => 'এই ডিভাইসে ব্লক করা; সার্ভার ব্লক তালিকা এখনো প্রকাশিত হয়নি',
    'storage' => 'এই ডিভাইসে অফলাইন ডেটা; শুধু কৃত্রিম, এখনো এনক্রিপ্ট করা নয়',
    'devices' =>
      'সাইন ইন থাকলে সেশন ও স্বাক্ষরিত ডিভাইস অনুমোদন; '
          'প্রিভিউ সাইন-ইন যাচাই করা পরিচয় নয়',
    'backup' =>
      'ব্যাকআপ এখনো পাওয়া যাচ্ছে না: কোনো ব্যাকআপ ফাইল বা '
          'ক্লাউড কপি তৈরি হয় না এবং এই স্ক্রিন থেকে কিছু '
          'পুনরুদ্ধার করা যায় না',
    'export' =>
      'শুধু প্রিভিউ: এই ডিভাইসের সংখ্যা; কোনো ফাইল তৈরি হয় '
          'না এবং সার্ভার রপ্তানি এখনো পাওয়া যাচ্ছে না',
    'deleteAccount' =>
      'অ্যাকাউন্ট মোছা এখনো পাওয়া যাচ্ছে না — এই স্ক্রিন '
          'থেকে কিছু মোছা হয় না',
    'appLock' =>
      'অ্যাপ লক ডিফল্টভাবে বন্ধ ও অপর্যালোচিত; এটি আপনার '
          'ডেটা এনক্রিপ্ট করে না',
    'diagnostics' =>
      'নিরাপদ কোড/সংখ্যার প্রিভিউ আপনি নিজে কপি করেন; ক্র্যাশ '
          'রিপোর্টিং চালু নয়, কিছুই স্বয়ংক্রিয়ভাবে পাঠানো হয় না',
    'encryption' => 'এন্ড-টু-এন্ড এনক্রিপশন এখনো চালু হয়নি',
    _ => 'শুধু প্রিভিউ',
  };
}

Future<bool> confirmDestructive(
  BuildContext context, {
  required String title,
  required String body,
  required String confirmLabel,
}) async =>
    await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        scrollable: true,
        title: Text(title),
        // MA83: long honesty copy must scroll, not overflow,
        // at 360x720 with 2.5x text; actions stay >=48dp.
        content: SingleChildScrollView(child: Text(body)),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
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
    final bangla = context.appLanguage.usesBanglaChrome;
    final blocked = widget.blockedNames();
    return Scaffold(
      appBar: AppBar(
        title: Text(chrome(context, 'Blocked accounts', 'ব্লক করা অ্যাকাউন্ট')),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          Text(settingAuditLabel('blocked', bangla: bangla)),
          const SizedBox(height: 12),
          if (blocked.isEmpty)
            ListTile(
              minTileHeight: 48,
              leading: const Icon(Icons.block_outlined),
              title: Text(
                chrome(context, 'No one is blocked', 'কেউ ব্লক করা নেই'),
              ),
              subtitle: Text(
                chrome(
                  context,
                  'Blocked people cannot message you on this device.',
                  'ব্লক করা মানুষ এই ডিভাইসে আপনাকে বার্তা পাঠাতে পারবেন না।',
                ),
              ),
            ),
          for (final entry in blocked.entries)
            ListTile(
              leading: const CircleAvatar(child: Icon(Icons.person_off)),
              title: Text(entry.value),
              subtitle: Text('@${entry.key}'),
              // MA67: repeated "Unblock" labels name the person.
              trailing: Semantics(
                container: true,
                button: true,
                label: chrome(
                  context,
                  'Unblock ${entry.value}',
                  '${entry.value}-কে আনব্লক করুন',
                ),
                onTap: () async {
                  final ok = await confirmDestructive(
                    context,
                    title: chrome(
                      context,
                      'Unblock ${entry.value}?',
                      '${entry.value}-কে আনব্লক করবেন?',
                    ),
                    body: chrome(
                      context,
                      'They will be able to message you again on '
                          'this device. Past messages are not restored.',
                      'তারা এই ডিভাইসে আবার আপনাকে বার্তা পাঠাতে '
                          'পারবেন। পুরনো বার্তা ফিরে আসবে না।',
                    ),
                    confirmLabel: chrome(context, 'Unblock', 'আনব্লক করুন'),
                  );
                  if (ok && mounted) {
                    widget.onUnblock(entry.key);
                    setState(() {});
                  }
                },
                child: ExcludeSemantics(
                  child: TextButton(
                    onPressed: () async {
                      final ok = await confirmDestructive(
                        context,
                        title: chrome(
                          context,
                          'Unblock ${entry.value}?',
                          '${entry.value}-কে আনব্লক করবেন?',
                        ),
                        body: chrome(
                          context,
                          'They will be able to message you again on '
                              'this device. Past messages are not restored.',
                          'তারা এই ডিভাইসে আবার আপনাকে বার্তা পাঠাতে '
                              'পারবেন। পুরনো বার্তা ফিরে আসবে না।',
                        ),
                        confirmLabel: chrome(context, 'Unblock', 'আনব্লক করুন'),
                      );
                      if (ok && mounted) {
                        widget.onUnblock(entry.key);
                        setState(() {});
                      }
                    },
                    child: Text(chrome(context, 'Unblock', 'আনব্লক করুন')),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

/// Data controls, honest about backend state (MA46/MA83).
///
/// Muse 1 confirmed there is no backup/deletion/export
/// contract yet, so all three are preview-only here: backup
/// creates no file/cloud copy and restores nothing, the
/// export row shows preview counts from this device only
/// (no file is created and nothing is exported from a
/// server), and account deletion explains that it is not
/// available yet and deletes nothing — it never pretends
/// success. The separate local wipe row is a device-only
/// action and is not account deletion or server erasure.
/// MA83: every label/dialog/snackbar renders in Bangla too
/// (English unchanged), and summary keys are allowlisted so
/// a caller-supplied key can never smuggle message text or
/// an identifier into the "counts only" preview.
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

  /// MA83: only known count labels render verbatim (EN/BN);
  /// any other key is shown as a generic count, and values
  /// are clamped to a sane aggregate range.
  static String _countLine(BuildContext context, MapEntry<String, int> e) {
    final label = switch (e.key) {
      'Conversations' => chrome(context, 'Conversations', 'কথোপকথন'),
      'Saved moments' => chrome(context, 'Saved moments', 'সংরক্ষিত মুহূর্ত'),
      'Blocked accounts' => chrome(
        context,
        'Blocked accounts',
        'ব্লক করা অ্যাকাউন্ট',
      ),
      _ => chrome(context, 'Other count', 'অন্য সংখ্যা'),
    };
    final value = e.value.clamp(0, 1000000000);
    return '$label: ${localizedDigits(context, value)}';
  }

  Future<void> _previewDialog(
    BuildContext context, {
    required String title,
    required String body,
  }) => showDialog<void>(
    context: context,
    builder: (dialog) => AlertDialog(
      scrollable: true,
      title: Text(title),
      content: SingleChildScrollView(child: Text(body)),
      actions: [
        TextButton(
          style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
          onPressed: () => Navigator.pop(dialog),
          child: Text(chrome(context, 'Done', 'সম্পন্ন')),
        ),
      ],
    ),
  );

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(context.tr('yourData'))),
    body: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.backup_outlined),
          title: Text(chrome(context, 'Backup (preview)', 'ব্যাকআপ (প্রিভিউ)')),
          subtitle: Text(
            settingAuditLabel(
              'backup',
              bangla: context.appLanguage.usesBanglaChrome,
            ),
          ),
          onTap: () => _previewDialog(
            context,
            title: chrome(context, 'Backup (preview)', 'ব্যাকআপ (প্রিভিউ)'),
            body: chrome(
              context,
              'Backup is not available yet in this preview build. '
                  'No backup file or cloud copy is created, '
                  'nothing is uploaded, and there is nothing to '
                  'restore from this screen.',
              'এই প্রিভিউ বিল্ডে ব্যাকআপ এখনো পাওয়া যাচ্ছে না। '
                  'কোনো ব্যাকআপ ফাইল বা ক্লাউড কপি তৈরি হয় না, '
                  'কিছু আপলোড হয় না এবং এই স্ক্রিন থেকে পুনরুদ্ধার '
                  'করার কিছু নেই।',
            ),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.download_outlined),
          title: Text(
            chrome(
              context,
              'Export summary (preview)',
              'রপ্তানি সারাংশ (প্রিভিউ)',
            ),
          ),
          subtitle: Text(
            settingAuditLabel(
              'export',
              bangla: context.appLanguage.usesBanglaChrome,
            ),
          ),
          onTap: () {
            final summary = localSummary();
            _previewDialog(
              context,
              title: chrome(
                context,
                'Export summary (preview)',
                'রপ্তানি সারাংশ (প্রিভিউ)',
              ),
              body: [
                chrome(
                  context,
                  'Preview counts from this device only:',
                  'শুধু এই ডিভাইসের প্রিভিউ সংখ্যা:',
                ),
                for (final e in summary.entries) _countLine(context, e),
                '',
                chrome(
                  context,
                  'This preview creates no file and includes no '
                      'message text. Server export is not '
                      'available yet — there is no export '
                      'contract in this build.',
                  'এই প্রিভিউ কোনো ফাইল তৈরি করে না এবং এতে বার্তার '
                      'লেখা নেই। সার্ভার রপ্তানি এখনো পাওয়া যাচ্ছে '
                      'না — এই বিল্ডে কোনো রপ্তানি চুক্তি নেই।',
                ),
              ].join('\n'),
            );
          },
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.delete_forever_outlined),
          title: Text(chrome(context, 'Delete account', 'অ্যাকাউন্ট মুছুন')),
          subtitle: Text(
            settingAuditLabel(
              'deleteAccount',
              bangla: context.appLanguage.usesBanglaChrome,
            ),
          ),
          onTap: () async {
            final ok = await confirmDestructive(
              context,
              title: chrome(context, 'Delete account?', 'অ্যাকাউন্ট মুছবেন?'),
              body: chrome(
                context,
                'Account deletion is not available yet in this '
                    'preview build: there is no verified identity '
                    'or published deletion contract/operation yet. '
                    'Continuing deletes nothing — your account and '
                    'messages stay as they are.',
                'এই প্রিভিউ বিল্ডে অ্যাকাউন্ট মোছা এখনো পাওয়া '
                    'যাচ্ছে না: এখনো যাচাই করা পরিচয় বা প্রকাশিত '
                    'মোছার চুক্তি/কার্যক্রম নেই। চালিয়ে গেলে কিছুই '
                    'মোছা হবে না — আপনার অ্যাকাউন্ট ও বার্তা যেমন '
                    'আছে তেমনই থাকবে।',
              ),
              confirmLabel: chrome(context, 'I understand', 'আমি বুঝেছি'),
            );
            if (ok && context.mounted) {
              ScaffoldMessenger.of(context).showSnackBar(
                SnackBar(
                  content: Text(
                    chrome(
                      context,
                      'Nothing was deleted — account deletion is '
                          'not available yet.',
                      'কিছু মোছা হয়নি — অ্যাকাউন্ট মোছা এখনো '
                          'পাওয়া যাচ্ছে না।',
                    ),
                  ),
                ),
              );
            }
          },
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.cleaning_services_outlined),
          title: Text(
            chrome(
              context,
              'Delete data on this device',
              'এই ডিভাইসের ডেটা মুছুন',
            ),
          ),
          subtitle: Text(
            onDeleteLocalData == null
                ? chrome(
                    context,
                    'Not available from this screen in this build',
                    'এই বিল্ডে এই স্ক্রিন থেকে পাওয়া যাচ্ছে না',
                  )
                : chrome(
                    context,
                    'Removes local preview data from this device only; '
                        'your account is not deleted and nothing is '
                        'erased from a server',
                    'শুধু এই ডিভাইস থেকে লোকাল প্রিভিউ ডেটা সরায়; '
                        'আপনার অ্যাকাউন্ট মোছা হয় না এবং সার্ভার থেকে '
                        'কিছু মুছে ফেলা হয় না',
                  ),
          ),
          onTap: onDeleteLocalData == null
              ? null
              : () async {
                  final ok = await confirmDestructive(
                    context,
                    title: chrome(
                      context,
                      'Delete data on this device?',
                      'এই ডিভাইসের ডেটা মুছবেন?',
                    ),
                    body: chrome(
                      context,
                      'Local preview data on this device will be '
                          'removed. This local purge does not delete '
                          'your account or erase anything on a server.',
                      'এই ডিভাইসের লোকাল প্রিভিউ ডেটা সরানো হবে। এই '
                          'লোকাল মোছা আপনার অ্যাকাউন্ট মোছে না বা '
                          'সার্ভারে কিছু মুছে ফেলে না।',
                    ),
                    confirmLabel: chrome(
                      context,
                      'Delete local data',
                      'লোকাল ডেটা মুছুন',
                    ),
                  );
                  if (!ok || !context.mounted) return;
                  try {
                    await onDeleteLocalData!();
                  } catch (_) {
                    // Honest failure: never show the success
                    // message unless the wipe actually completed.
                    if (context.mounted) {
                      ScaffoldMessenger.of(context).showSnackBar(
                        SnackBar(
                          content: Text(
                            chrome(
                              context,
                              'Deleting local data failed — it may '
                                  'still be on this device. Your account '
                                  'was not deleted.',
                              'লোকাল ডেটা মোছা যায়নি — তা এখনো এই '
                                  'ডিভাইসে থাকতে পারে। আপনার অ্যাকাউন্ট '
                                  'মোছা হয়নি।',
                            ),
                          ),
                        ),
                      );
                    }
                    return;
                  }
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                          chrome(
                            context,
                            'Local data deleted from this device.',
                            'এই ডিভাইস থেকে লোকাল ডেটা মোছা হয়েছে।',
                          ),
                        ),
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
          minTileHeight: 48,
          leading: const Icon(Icons.info_outline),
          title: const Text('Adda'),
          subtitle: Text(
            chrome(
              context,
              'Version $version · preview build',
              'সংস্করণ ${localizedDigits(context, version)} · প্রিভিউ বিল্ড',
            ),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.verified_user_outlined),
          title: Text(chrome(context, 'Identity', 'পরিচয়')),
          subtitle: Text(
            chrome(
              context,
              'Preview sign-in is not verified identity. Verified '
                  'accounts arrive when the identity provider is configured.',
              'প্রিভিউ সাইন-ইন যাচাই করা পরিচয় নয়। পরিচয় '
                  'প্রদানকারী কনফিগার হলে যাচাই করা অ্যাকাউন্ট আসবে।',
            ),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.lock_outline),
          title: Text(chrome(context, 'Encryption', 'এনক্রিপশন')),
          subtitle: Text(
            settingAuditLabel(
              'encryption',
              bangla: context.appLanguage.usesBanglaChrome,
            ),
          ),
        ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.notifications_outlined),
          title: Text(context.tr('notifications')),
          // MA73: audit table stays the English source of truth;
          // Bangla chrome renders the same honest claim.
          subtitle: Text(
            settingAuditLabel(
              'notifications',
              bangla: context.appLanguage.usesBanglaChrome,
            ),
          ),
        ),
        if (onDiagnostics != null)
          ListTile(
            minTileHeight: 48,
            leading: const Icon(Icons.monitor_heart_outlined),
            title: Text(chrome(context, 'Diagnostics', 'ডায়াগনস্টিকস')),
            subtitle: Text(
              chrome(
                context,
                'Preview safe codes/counts before copying — no '
                    'message text, tokens or location',
                'কপি করার আগে নিরাপদ কোড/সংখ্যা দেখুন — বার্তার '
                    'লেখা, টোকেন বা অবস্থান নেই',
              ),
            ),
            trailing: const Icon(Icons.chevron_right),
            onTap: onDiagnostics,
          ),
        ListTile(
          minTileHeight: 48,
          leading: const Icon(Icons.support_agent_outlined),
          title: Text(chrome(context, 'Get help', 'সাহায্য নিন')),
          subtitle: Text(
            chrome(
              context,
              'Support channels are not open yet in this preview. '
                  'Nothing you tap here sends a report.',
              'এই প্রিভিউতে সহায়তা চ্যানেল এখনো খোলা হয়নি। '
                  'এখানে যা-ই চাপুন, কোনো রিপোর্ট পাঠানো হয় না।',
            ),
          ),
        ),
      ],
    ),
  );
}
