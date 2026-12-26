import 'package:flutter/material.dart';

import '../../chrome_l10n.dart';
import '../../core/l10n.dart';
import '../auth/auth.dart';
import '../components/design.dart';
import '../onboarding/onboarding.dart';

/// Premium profile header: large avatar, name, @username, bio.
class ProfileHeader extends StatelessWidget {
  final Widget avatar;
  final String displayName;
  final String username;
  final String? bio;
  final VoidCallback? onEdit;
  const ProfileHeader({
    super.key,
    required this.avatar,
    required this.displayName,
    required this.username,
    this.bio,
    this.onEdit,
  });

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(20),
    decoration: BoxDecoration(
      borderRadius: BorderRadius.circular(24),
      gradient: LinearGradient(
        colors: [
          Theme.of(context).colorScheme.primaryContainer,
          Theme.of(context).colorScheme.secondaryContainer,
        ],
      ),
    ),
    child: Row(
      children: [
        // MA67: one header announcement; avatar decorative.
        ExcludeSemantics(child: avatar),
        const SizedBox(width: 16),
        Expanded(
          child: Semantics(
            container: true,
            header: true,
            label:
                '$displayName, @$username'
                '${bio != null && bio!.isNotEmpty ? ', $bio' : ''}',
            child: ExcludeSemantics(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    displayName,
                    style: const TextStyle(
                      fontSize: 22,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  Text(
                    '@$username',
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                  if (bio != null && bio!.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(bio!),
                  ],
                ],
              ),
            ),
          ),
        ),
        if (onEdit != null)
          IconButton.filledTonal(
            // MA76: explicit >=48dp target (M3 default visual
            // size is 40dp).
            constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            tooltip: chrome(context, 'Edit profile', 'প্রোফাইল সম্পাদনা করুন'),
            onPressed: onEdit,
            icon: const Icon(Icons.edit_outlined),
          ),
      ],
    ),
  );
}

/// QR friend-code presentation (preview pattern, not a real code).
class FriendCodeCard extends StatelessWidget {
  final String username;
  const FriendCodeCard({super.key, required this.username});

  @override
  Widget build(BuildContext context) => Card(
    child: Padding(
      padding: const EdgeInsets.all(20),
      child: Column(
        children: [
          const OrbitLogo(size: 54),
          const SizedBox(height: 14),
          // MA67: the QR pattern is an image; label it instead
          // of leaving an unlabelled graphic in traversal.
          Semantics(
            container: true,
            image: true,
            label: chrome(
              context,
              'Friend code for @$username (preview)',
              '@$username-এর বন্ধু কোড (প্রিভিউ)',
            ),
            child: ExcludeSemantics(
              child: SizedBox.square(
                dimension: 150,
                child: CustomPaint(painter: _QrPainter(username)),
              ),
            ),
          ),
          const SizedBox(height: 14),
          Text(
            '@$username',
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            // MA76: the pattern only looks like a code; say so
            // plainly — nothing is uploaded or shared.
            chrome(
              context,
              'Friend code preview — not a scannable code; '
                  'nothing is uploaded or shared. Sharing '
                  'arrives with accounts.',
              'বন্ধু কোডের প্রিভিউ — এটি স্ক্যান করা যায় না; '
                  'কিছু আপলোড বা শেয়ার করা হয় না। '
                  'অ্যাকাউন্ট এলে শেয়ার করা যাবে।',
            ),
            textAlign: TextAlign.center,
            style: const TextStyle(color: OrbitColors.mutedDark, fontSize: 12),
          ),
        ],
      ),
    ),
  );
}

class _QrPainter extends CustomPainter {
  final String seed;
  _QrPainter(this.seed);

  @override
  void paint(Canvas canvas, Size size) {
    const n = 21;
    final cell = size.width / n;
    final paint = Paint()..color = OrbitColors.night;
    canvas.drawRect(Offset.zero & size, Paint()..color = Colors.white);
    var hash = seed.hashCode;
    bool bit(int i) {
      hash = (hash * 1103515245 + 12345) & 0x7fffffff;
      return (hash >> (i % 16)) & 1 == 1;
    }

    for (var y = 0; y < n; y++) {
      for (var x = 0; x < n; x++) {
        final corner =
            (x < 7 && y < 7) || (x >= n - 7 && y < 7) || (x < 7 && y >= n - 7);
        if (!corner && bit(x * 31 + y * 17)) {
          canvas.drawRect(Rect.fromLTWH(x * cell, y * cell, cell, cell), paint);
        }
      }
    }
    void finder(double x, double y) {
      canvas.drawRect(Rect.fromLTWH(x, y, cell * 7, cell * 7), paint);
      canvas.drawRect(
        Rect.fromLTWH(x + cell, y + cell, cell * 5, cell * 5),
        Paint()..color = Colors.white,
      );
      canvas.drawRect(
        Rect.fromLTWH(x + cell * 2, y + cell * 2, cell * 3, cell * 3),
        paint,
      );
    }

    finder(0, 0);
    finder(size.width - cell * 7, 0);
    finder(0, size.height - cell * 7);
  }

  @override
  bool shouldRepaint(_QrPainter old) => old.seed != seed;
}

class SettingsTile extends StatelessWidget {
  final IconData icon;
  final String title;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;
  const SettingsTile({
    super.key,
    required this.icon,
    required this.title,
    this.subtitle,
    this.trailing,
    this.onTap,
  });

  @override
  Widget build(BuildContext context) => ListTile(
    // MA76: >=48dp row; a chevron only where tapping goes
    // somewhere (no dead-end affordance).
    minTileHeight: 48,
    contentPadding: const EdgeInsets.symmetric(horizontal: 4),
    leading: CircleAvatar(
      backgroundColor: OrbitColors.mint.withValues(alpha: .18),
      child: Icon(icon, color: OrbitColors.mintDeep, size: 20),
    ),
    title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
    subtitle: subtitle == null ? null : Text(subtitle!),
    trailing:
        trailing ?? (onTap == null ? null : const Icon(Icons.chevron_right)),
    onTap: onTap,
  );
}

/// Functional local appearance + preference settings.
/// Backend-backed rows use callbacks / labelled previews only.
class SettingsScreen extends StatelessWidget {
  final AppearancePrefs prefs;
  final VoidCallback? onLogout;
  final VoidCallback? onPreviewRow;

  /// MA03: opens the account & devices experience when provided;
  /// otherwise the rows stay labelled previews.
  final VoidCallback? onAccountDevices;

  /// MA25: real destinations when provided; otherwise the rows
  /// stay labelled previews rather than dead-ending silently.
  final VoidCallback? onPrivacy;
  final VoidCallback? onBlocked;
  final VoidCallback? onDataControls;
  final VoidCallback? onHelpAbout;
  const SettingsScreen({
    super.key,
    required this.prefs,
    this.onLogout,
    this.onPreviewRow,
    this.onAccountDevices,
    this.onPrivacy,
    this.onBlocked,
    this.onDataControls,
    this.onHelpAbout,
  });

  // MA76: the row name is localized too — previously the
  // English name was interpolated into the Bangla sentence.
  void _preview(BuildContext context, String en, String bn) {
    if (onPreviewRow != null) {
      onPreviewRow!();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            chrome(
              context,
              '$en is a preview in this build.',
              '$bn এই বিল্ডে একটি প্রিভিউ।',
            ),
          ),
        ),
      );
    }
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: prefs,
    builder: (context, _) => ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
      children: [
        Semantics(
          header: true,
          child: Text(
            context.tr('appearance'),
            style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
          ),
        ),
        const SizedBox(height: 10),
        SegmentedButton<ThemeMode>(
          // MA49: icons drop at large text so three segments
          // fit 360dp at 2.5x without overflow.
          segments: [
            ButtonSegment(
              value: ThemeMode.system,
              icon: MediaQuery.textScalerOf(context).scale(1) > 1.6
                  ? null
                  : const Icon(Icons.brightness_auto),
              label: Text(chrome(context, 'System', 'সিস্টেম')),
            ),
            ButtonSegment(
              value: ThemeMode.dark,
              icon: MediaQuery.textScalerOf(context).scale(1) > 1.6
                  ? null
                  : const Icon(Icons.dark_mode),
              label: Text(chrome(context, 'Dark', 'ডার্ক')),
            ),
            ButtonSegment(
              value: ThemeMode.light,
              icon: MediaQuery.textScalerOf(context).scale(1) > 1.6
                  ? null
                  : const Icon(Icons.light_mode),
              label: Text(chrome(context, 'Light', 'লাইট')),
            ),
          ],
          selected: {prefs.themeMode},
          onSelectionChanged: (s) =>
              prefs.update(() => prefs.themeMode = s.first),
        ),
        const SizedBox(height: 16),
        Semantics(
          header: true,
          child: Text(
            chrome(context, 'Accent', 'অ্যাকসেন্ট'),
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
          ),
        ),
        const SizedBox(height: 4),
        Text(
          chrome(
            context,
            'Preview variants — final Adda branding is the '
                "owner's choice.",
            'প্রিভিউ ভ্যারিয়েন্ট — চূড়ান্ত Adda ব্র্যান্ডিং '
                'মালিকের পছন্দ।',
          ),
          style: const TextStyle(fontSize: 12.5),
        ),
        const SizedBox(height: 10),
        SegmentedButton<AddaAccent>(
          segments: [
            ButtonSegment(
              value: AddaAccent.mintOrbit,
              icon: MediaQuery.textScalerOf(context).scale(1) > 1.6
                  ? null
                  : const Icon(Icons.eco_outlined),
              label: Text(chrome(context, 'Mint orbit', 'মিন্ট অরবিট')),
            ),
            ButtonSegment(
              value: AddaAccent.lilacDusk,
              icon: MediaQuery.textScalerOf(context).scale(1) > 1.6
                  ? null
                  : const Icon(Icons.nightlight_outlined),
              label: Text(chrome(context, 'Lilac dusk', 'লাইলাক ডাস্ক')),
            ),
          ],
          selected: {prefs.accent},
          onSelectionChanged: (s) => prefs.update(() => prefs.accent = s.first),
        ),
        const SizedBox(height: 16),
        Text(
          '${context.tr('textSize')} · '
          '${localizedDigits(context, (prefs.textScale * 100).round())}%',
        ),
        // MA67: slider announces what it controls, not just
        // a bare percentage.
        MergeSemantics(
          child: Semantics(
            label: context.tr('textSize'),
            child: Slider(
              value: prefs.textScale,
              min: .85,
              max: 1.4,
              divisions: 11,
              label:
                  '${localizedDigits(context, (prefs.textScale * 100).round())}%',
              semanticFormatterCallback: (v) =>
                  '${localizedDigits(context, (v * 100).round())}%',
              onChanged: (v) => prefs.update(() => prefs.textScale = v),
            ),
          ),
        ),
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: Text(context.tr('reducedMotion')),
          // MA40: report effective state; null pref follows
          // the system setting, which may already be on.
          subtitle: Text(
            prefs.reducedMotion == null &&
                    MediaQuery.disableAnimationsOf(context)
                ? chrome(
                    context,
                    'On from system settings',
                    'সিস্টেম সেটিংস থেকে চালু',
                  )
                : chrome(
                    context,
                    'Follow system when off',
                    'বন্ধ থাকলে সিস্টেম অনুসরণ করে',
                  ),
          ),
          value: prefs.reducedMotion ?? MediaQuery.disableAnimationsOf(context),
          onChanged: (v) =>
              prefs.update(() => prefs.reducedMotion = v ? true : null),
        ),
        const Divider(height: 32),
        // MA67: SwitchListTile merges title+subtitle+toggle
        // into one labelled switch node. SettingsTile+Switch
        // left an unlabelled switch stop after the title stop.
        SwitchListTile(
          contentPadding: const EdgeInsets.symmetric(horizontal: 4),
          secondary: CircleAvatar(
            backgroundColor: OrbitColors.mint.withValues(alpha: .18),
            child: const Icon(
              Icons.notifications_outlined,
              color: OrbitColors.mintDeep,
              size: 20,
            ),
          ),
          title: Text(
            context.tr('notifications'),
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
          subtitle: Text(
            prefs.notifications
                ? chrome(
                    context,
                    'On — local preference; push delivery not active yet',
                    'চালু — লোকাল পছন্দ; পুশ ডেলিভারি এখনো সক্রিয় নয়',
                  )
                // MA118: the off state keeps the same local /
                // push-not-active qualifier as the on state.
                : chrome(
                    context,
                    'Off — local preference; push delivery not '
                        'active yet',
                    'বন্ধ — লোকাল পছন্দ; পুশ ডেলিভারি এখনো সক্রিয় নয়',
                  ),
          ),
          value: prefs.notifications,
          onChanged: (v) => prefs.update(() => prefs.notifications = v),
        ),
        SettingsTile(
          icon: Icons.language,
          title: context.tr('language'),
          subtitle: '${prefs.language} · ${context.tr('languageWorking')}',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            // MA117: scrollable + safe-area so the sheet fits
            // 360x720 at 2.5x; rows stay >=48dp.
            builder: (sheet) => SafeArea(
              child: SingleChildScrollView(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    for (final lang in ['English', 'বাংলা', 'English + বাংলা'])
                      ListTile(
                        minTileHeight: 48,
                        // MA67: current language is announced as
                        // selected, not only shown with a check icon.
                        selected: prefs.language == lang,
                        title: Text(lang),
                        trailing: prefs.language == lang
                            ? const Icon(
                                Icons.check,
                                color: OrbitColors.mintDeep,
                              )
                            : null,
                        onTap: () {
                          prefs.update(() => prefs.language = lang);
                          Navigator.pop(sheet);
                        },
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
        SettingsTile(
          icon: Icons.lock_outline,
          title: context.tr('privacy'),
          subtitle: onPrivacy == null
              ? chrome(
                  context,
                  'Preview — arrives with accounts',
                  'প্রিভিউ — অ্যাকাউন্টের সঙ্গে আসবে',
                )
              : chrome(
                  context,
                  // MA118: enforced on this device only; no
                  // server-enforcement claim (see settings audit).
                  'Presence, last seen, typing, read receipts — '
                      'on this device; server enforcement arrives '
                      'with verified accounts',
                  'উপস্থিতি, শেষ দেখা, টাইপিং, পড়ার রসিদ — এই '
                      'ডিভাইসে; সার্ভার কার্যকরকরণ যাচাই করা '
                      'অ্যাকাউন্টের সঙ্গে আসবে',
                ),
          onTap:
              onPrivacy ??
              () => _preview(context, 'Privacy settings', 'গোপনীয়তা সেটিংস'),
        ),
        SettingsTile(
          icon: Icons.devices_outlined,
          title: chrome(context, 'Linked devices', 'লিঙ্ক করা ডিভাইস'),
          subtitle: onAccountDevices == null
              ? chrome(context, 'Preview', 'প্রিভিউ')
              : chrome(
                  context,
                  'Sessions, signed device approval (synthetic lab)',
                  'সেশন, সাইন করা ডিভাইস অনুমোদন (সিন্থেটিক ল্যাব)',
                ),
          onTap:
              onAccountDevices ??
              () => _preview(context, 'Linked devices', 'লিঙ্ক করা ডিভাইস'),
        ),
        SettingsTile(
          icon: Icons.block,
          title: chrome(context, 'Blocked accounts', 'ব্লক করা অ্যাকাউন্ট'),
          subtitle: onBlocked == null
              ? chrome(context, 'Preview', 'প্রিভিউ')
              : chrome(
                  context,
                  'Blocked on this device',
                  'এই ডিভাইসে ব্লক করা',
                ),
          onTap:
              onBlocked ??
              () =>
                  _preview(context, 'Blocked accounts', 'ব্লক করা অ্যাকাউন্ট'),
        ),
        SettingsTile(
          icon: Icons.folder_outlined,
          title: context.tr('yourData'),
          subtitle: onDataControls == null
              ? chrome(context, 'Preview', 'প্রিভিউ')
              : chrome(
                  context,
                  'Backup · export summary · delete account (preview only)',
                  'ব্যাকআপ · রপ্তানি সারাংশ · অ্যাকাউন্ট মোছা (শুধু প্রিভিউ)',
                ),
          onTap:
              onDataControls ??
              () => _preview(context, 'Your data', 'আপনার তথ্য'),
        ),
        SettingsTile(
          icon: Icons.help_outline,
          title: context.tr('helpAbout'),
          subtitle: onHelpAbout == null
              ? chrome(context, 'Preview', 'প্রিভিউ')
              : chrome(
                  context,
                  'Version, identity and encryption status',
                  'সংস্করণ, পরিচয় ও এনক্রিপশনের অবস্থা',
                ),
          onTap:
              onHelpAbout ??
              () => _preview(context, 'Help & about', 'সাহায্য ও পরিচিতি'),
        ),
        SettingsTile(
          icon: Icons.manage_accounts_outlined,
          title: chrome(
            context,
            'Account management',
            'অ্যাকাউন্ট ব্যবস্থাপনা',
          ),
          subtitle: onAccountDevices == null
              ? chrome(
                  context,
                  'Preview sign-in — not verified identity',
                  'প্রিভিউ সাইন-ইন — যাচাই করা পরিচয় নয়',
                )
              : chrome(
                  context,
                  'Preview sign-in — not verified identity · '
                      'sessions and devices',
                  'প্রিভিউ সাইন-ইন — যাচাই করা পরিচয় নয় · '
                      'সেশন ও ডিভাইস',
                ),
          onTap:
              onAccountDevices ??
              () => _preview(
                context,
                'Account management',
                'অ্যাকাউন্ট ব্যবস্থাপনা',
              ),
        ),
        const Divider(height: 32),
        ListTile(
          minTileHeight: 48,
          contentPadding: EdgeInsets.zero,
          leading: const CircleAvatar(
            backgroundColor: Color(0x33ffb89f),
            child: Icon(Icons.logout, color: OrbitColors.coral, size: 20),
          ),
          title: Text(
            chrome(context, 'Log out', 'লগ আউট'),
            style: TextStyle(
              color: OrbitColors.coral,
              fontWeight: FontWeight.w700,
            ),
          ),
          onTap: () async {
            if (await confirmLogout(context)) onLogout?.call();
          },
        ),
      ],
    ),
  );
}
