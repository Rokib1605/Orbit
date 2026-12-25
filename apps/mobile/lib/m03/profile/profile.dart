import 'package:flutter/material.dart';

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
        avatar,
        const SizedBox(width: 16),
        Expanded(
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
        if (onEdit != null)
          IconButton.filledTonal(
            tooltip: 'Edit profile',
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
          SizedBox.square(
            dimension: 150,
            child: CustomPaint(painter: _QrPainter(username)),
          ),
          const SizedBox(height: 14),
          Text(
            '@$username',
            style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          const Text(
            'Friend code preview — sharing arrives with accounts.',
            textAlign: TextAlign.center,
            style: TextStyle(color: OrbitColors.mutedDark, fontSize: 12),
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
    contentPadding: const EdgeInsets.symmetric(horizontal: 4),
    leading: CircleAvatar(
      backgroundColor: OrbitColors.mint.withValues(alpha: .18),
      child: Icon(icon, color: OrbitColors.mintDeep, size: 20),
    ),
    title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
    subtitle: subtitle == null ? null : Text(subtitle!),
    trailing: trailing ?? const Icon(Icons.chevron_right),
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

  void _preview(BuildContext context, String what) {
    if (onPreviewRow != null) {
      onPreviewRow!();
    } else {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$what is a preview in this build.')),
      );
    }
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
    animation: prefs,
    builder: (context, _) => ListView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
      children: [
        const Text(
          'Appearance',
          style: TextStyle(fontSize: 20, fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 10),
        SegmentedButton<ThemeMode>(
          segments: const [
            ButtonSegment(
              value: ThemeMode.system,
              icon: Icon(Icons.brightness_auto),
              label: Text('System'),
            ),
            ButtonSegment(
              value: ThemeMode.dark,
              icon: Icon(Icons.dark_mode),
              label: Text('Dark'),
            ),
            ButtonSegment(
              value: ThemeMode.light,
              icon: Icon(Icons.light_mode),
              label: Text('Light'),
            ),
          ],
          selected: {prefs.themeMode},
          onSelectionChanged: (s) =>
              prefs.update(() => prefs.themeMode = s.first),
        ),
        const SizedBox(height: 16),
        const Text(
          'Accent',
          style: TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 4),
        const Text(
          'Preview variants — final Adda branding is the '
          "owner's choice.",
          style: TextStyle(fontSize: 12.5),
        ),
        const SizedBox(height: 10),
        SegmentedButton<AddaAccent>(
          segments: const [
            ButtonSegment(
              value: AddaAccent.mintOrbit,
              icon: Icon(Icons.eco_outlined),
              label: Text('Mint orbit'),
            ),
            ButtonSegment(
              value: AddaAccent.lilacDusk,
              icon: Icon(Icons.nightlight_outlined),
              label: Text('Lilac dusk'),
            ),
          ],
          selected: {prefs.accent},
          onSelectionChanged: (s) => prefs.update(() => prefs.accent = s.first),
        ),
        const SizedBox(height: 16),
        Text('Text size · ${(prefs.textScale * 100).round()}%'),
        Slider(
          value: prefs.textScale,
          min: .85,
          max: 1.4,
          divisions: 11,
          label: '${(prefs.textScale * 100).round()}%',
          onChanged: (v) => prefs.update(() => prefs.textScale = v),
        ),
        SwitchListTile(
          contentPadding: EdgeInsets.zero,
          title: const Text('Reduced motion'),
          // MA40: report effective state; null pref follows
          // the system setting, which may already be on.
          subtitle: Text(
            prefs.reducedMotion == null &&
                    MediaQuery.disableAnimationsOf(context)
                ? 'On from system settings'
                : 'Follow system when off',
          ),
          value: prefs.reducedMotion ?? MediaQuery.disableAnimationsOf(context),
          onChanged: (v) =>
              prefs.update(() => prefs.reducedMotion = v ? true : null),
        ),
        const Divider(height: 32),
        SettingsTile(
          icon: Icons.notifications_outlined,
          title: 'Notifications',
          subtitle: prefs.notifications
              ? 'On — local preference; push delivery not active yet'
              : 'Off',
          trailing: Switch(
            value: prefs.notifications,
            onChanged: (v) => prefs.update(() => prefs.notifications = v),
          ),
        ),
        SettingsTile(
          icon: Icons.language,
          title: 'Language',
          subtitle:
              '${prefs.language} · English/বাংলা app chrome; '
              'some screens still English',
          onTap: () => showModalBottomSheet<void>(
            context: context,
            builder: (sheet) => Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                for (final lang in ['English', 'বাংলা', 'English + বাংলা'])
                  ListTile(
                    title: Text(lang),
                    trailing: prefs.language == lang
                        ? const Icon(Icons.check, color: OrbitColors.mintDeep)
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
        SettingsTile(
          icon: Icons.lock_outline,
          title: 'Privacy',
          subtitle: onPrivacy == null
              ? 'Preview — arrives with accounts'
              : 'Presence, last seen, typing, read receipts',
          onTap: onPrivacy ?? () => _preview(context, 'Privacy settings'),
        ),
        SettingsTile(
          icon: Icons.devices_outlined,
          title: 'Linked devices',
          subtitle: onAccountDevices == null
              ? 'Preview'
              : 'Sessions, signed device approval (synthetic lab)',
          onTap: onAccountDevices ?? () => _preview(context, 'Linked devices'),
        ),
        SettingsTile(
          icon: Icons.block,
          title: 'Blocked accounts',
          subtitle: onBlocked == null ? 'Preview' : 'Blocked on this device',
          onTap: onBlocked ?? () => _preview(context, 'Blocked accounts'),
        ),
        SettingsTile(
          icon: Icons.folder_outlined,
          title: 'Your data',
          subtitle: onDataControls == null
              ? 'Preview'
              : 'Export summary · delete account (not available yet)',
          onTap: onDataControls ?? () => _preview(context, 'Your data'),
        ),
        SettingsTile(
          icon: Icons.help_outline,
          title: 'Help & about',
          subtitle: onHelpAbout == null
              ? 'Preview'
              : 'Version, identity and encryption status',
          onTap: onHelpAbout ?? () => _preview(context, 'Help & about'),
        ),
        SettingsTile(
          icon: Icons.manage_accounts_outlined,
          title: 'Account management',
          subtitle: onAccountDevices == null
              ? 'Preview sign-in — not verified identity'
              : 'Preview sign-in — not verified identity · '
                    'sessions and devices',
          onTap:
              onAccountDevices ?? () => _preview(context, 'Account management'),
        ),
        const Divider(height: 32),
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: const CircleAvatar(
            backgroundColor: Color(0x33ffb89f),
            child: Icon(Icons.logout, color: OrbitColors.coral, size: 20),
          ),
          title: const Text(
            'Log out',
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
