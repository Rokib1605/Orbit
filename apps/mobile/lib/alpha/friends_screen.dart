import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';

/// The paired account's actual relationships. No sample profiles or local
/// friendship flags are read or written here.
///
/// MA76 audit: paired test account with fictional friends only
/// — no verified-identity, encryption or upload claim is made.
/// Only aliases render; ids, location and contact fields from
/// the payload are never shown. Blocked or hidden people never
/// appear in the friends list, even if the payload lists them
/// there (blocked wins).
class FriendsScreen extends StatefulWidget {
  final PhoneInbox inbox;
  const FriendsScreen({super.key, required this.inbox});

  @override
  State<FriendsScreen> createState() => _FriendsScreenState();
}

class _FriendsScreenState extends State<FriendsScreen> {
  final _code = TextEditingController();
  List<Json> _friends = [], _blocked = [];
  bool _busy = true, _loaded = false;
  String? _invite;
  // MA61/MA76: notice/error code retained; copy rendered in
  // build so a language switch re-renders it.
  String? _noticeCode;

  static const _min48 = Size(48, 48);

  @override
  void initState() {
    super.initState();
    _request('profile', initial: true);
  }

  @override
  void dispose() {
    _code.dispose();
    super.dispose();
  }

  /// MA76: normalize one payload list to id+alias only.
  /// Entries without a usable id are dropped (they cannot be
  /// acted on safely), duplicates collapse, a missing alias
  /// stays null for a localized fallback instead of exposing
  /// the id, and hidden/blocked-flagged friends are dropped.
  List<Json> _people(Object? raw, {bool dropHidden = false}) {
    if (raw is! List) return [];
    final seen = <String>{};
    final people = <Json>[];
    for (final entry in raw) {
      if (entry is! Map) continue;
      final id = entry['id'];
      if (id is! String || id.isEmpty || !seen.add(id)) continue;
      if (dropHidden && (entry['hidden'] == true || entry['blocked'] == true)) {
        continue;
      }
      final alias = entry['alias'];
      people.add({
        'id': id,
        'alias': alias is String && alias.trim().isNotEmpty
            ? alias.trim()
            : null,
      });
    }
    return people;
  }

  void _apply(Json data) {
    _blocked = _people(data['blocked']);
    final blockedIds = {for (final p in _blocked) p['id'] as String};
    _friends = _people(
      data['friends'],
      dropHidden: true,
    ).where((p) => !blockedIds.contains(p['id'])).toList();
    _loaded = true;
  }

  String _alias(BuildContext context, Json person, {bool blocked = false}) =>
      person['alias'] as String? ??
      (blocked
          ? chrome(context, 'Blocked account', 'ব্লক করা অ্যাকাউন্ট')
          : chrome(context, 'Friend', 'বন্ধু'));

  String _noticeText(BuildContext context) => switch (_noticeCode) {
    'friend_added' => chrome(context, 'Friend added.', 'বন্ধু যোগ হয়েছে।'),
    'direct_closed' => chrome(
      context,
      'Direct chat closed. Shared groups remain.',
      'সরাসরি চ্যাট বন্ধ হয়েছে। যৌথ গ্রুপগুলো থাকবে।',
    ),
    'unblocked' => chrome(
      context,
      'Unblocked. A new invite is needed to reconnect.',
      'ব্লক তোলা হয়েছে। আবার যুক্ত হতে নতুন আমন্ত্রণ লাগবে।',
    ),
    _ => localizedErrorCode(context, _noticeCode),
  };

  Future<void> _request(
    String op, {
    String? code,
    String? id,
    bool initial = false,
  }) async {
    if ((!initial && _busy) || widget.inbox.closed) return;
    setState(() {
      _busy = true;
      _noticeCode = null;
      if (op == 'invite') _invite = null;
    });
    try {
      final data = await widget.inbox.control(op, code: code, id: id);
      if (!mounted || widget.inbox.closed) return;
      setState(() {
        _apply(data);
        if (op == 'invite') _invite = data['token'];
        if (op == 'accept') _code.clear();
        _noticeCode = switch (op) {
          'accept' => 'friend_added',
          'block' => 'direct_closed',
          'unblock' => 'unblocked',
          _ => null,
        };
      });
    } catch (error) {
      if (!mounted || widget.inbox.closed) return;
      // Do not assume a failed response means the change did not commit.
      // Ask the server for current state before permitting another mutation.
      try {
        final state = await widget.inbox.control('profile');
        if (!mounted || widget.inbox.closed) return;
        setState(() => _apply(state));
      } catch (_) {
        if (!mounted || widget.inbox.closed) return;
        setState(() => _loaded = false);
      }
      if (!mounted || widget.inbox.closed) return;
      setState(() {
        _noticeCode =
            error is DeliveryFailure && error.code == 'invite_unavailable'
            ? 'invite_unavailable'
            : 'confirm_failed';
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _change(Json friend, bool block) async {
    final name = _alias(context, friend, blocked: !block);
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        scrollable: true,
        title: Text(
          block
              ? chrome(dialog, 'Block $name?', '$name-কে ব্লক করবেন?')
              : chrome(dialog, 'Unblock $name?', '$name-এর ব্লক তুলবেন?'),
        ),
        content: Text(
          block
              ? chrome(
                  dialog,
                  'This ends the direct chat on both accounts. '
                      'Existing shared groups stay visible.',
                  'এটি দুই অ্যাকাউন্টেই সরাসরি চ্যাট শেষ করবে। '
                      'বিদ্যমান যৌথ গ্রুপগুলো দেখা যাবে।',
                )
              : chrome(
                  dialog,
                  'This allows new invitations. It does not '
                      'restore the old chat.',
                  'এটি নতুন আমন্ত্রণের অনুমতি দেবে। '
                      'পুরোনো চ্যাট ফিরবে না।',
                ),
        ),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: _min48),
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(dialog.tr('cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: _min48),
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(
              block
                  ? chrome(dialog, 'Block', 'ব্লক করুন')
                  : chrome(dialog, 'Unblock', 'ব্লক তুলুন'),
            ),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await _request(block ? 'block' : 'unblock', id: friend['id']);
  }

  Widget _personTile(Json person, {required bool blocked}) {
    final name = _alias(context, person, blocked: blocked);
    final available = _loaded && !_busy && !widget.inbox.closed;
    // MA76: custom row, not ListTile — at 2.5x the Bangla
    // Block/Unblock trailing button consumed the entire tile
    // width and tripped the ListTile layout assertion. The
    // button is width-capped so its label wraps and the name
    // always keeps room.
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Icon(blocked ? Icons.block : Icons.person_outline),
          const SizedBox(width: 12),
          Expanded(child: Text(name)),
          const SizedBox(width: 8),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 150),
            child: Tooltip(
              // MA76: repeated Block/Unblock buttons name
              // the person.
              message: blocked
                  ? chrome(context, 'Unblock $name', '$name-এর ব্লক তুলুন')
                  : chrome(context, 'Block $name', '$name-কে ব্লক করুন'),
              child: TextButton(
                style: TextButton.styleFrom(minimumSize: _min48),
                onPressed: available ? () => _change(person, !blocked) : null,
                child: Text(
                  blocked
                      ? chrome(context, 'Unblock', 'ব্লক তুলুন')
                      : chrome(context, 'Block', 'ব্লক করুন'),
                  textAlign: TextAlign.center,
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _sectionHeader(String en, String bn) => Semantics(
    header: true,
    child: Text(
      chrome(context, en, bn),
      style: Theme.of(context).textTheme.titleLarge,
    ),
  );

  Widget _emptyTile(EmptyKind kind) {
    final copy = emptyStateCopy(
      kind,
      bangla: context.appLanguage.usesBanglaChrome,
    );
    return ListTile(
      minTileHeight: 48,
      title: Text(copy.title),
      subtitle: Text(copy.hint),
    );
  }

  @override
  Widget build(BuildContext context) {
    final available = _loaded && !_busy && !widget.inbox.closed;
    return Scaffold(
      appBar: AppBar(
        title: Text(chrome(context, 'Friends', 'বন্ধুরা')),
        actions: [
          IconButton(
            constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
            tooltip: chrome(
              context,
              'Refresh friends',
              'বন্ধুদের রিফ্রেশ করুন',
            ),
            onPressed: _busy ? null : () => _request('profile'),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Text(
              chrome(
                context,
                'Paired test account · Fictional friends only. '
                    'Invitations work once for ten minutes.',
                'যুক্ত পরীক্ষামূলক অ্যাকাউন্ট · শুধু কাল্পনিক বন্ধু। '
                    'আমন্ত্রণ একবার, দশ মিনিটের জন্য কাজ করে।',
              ),
            ),
            if (_busy)
              Semantics(
                container: true,
                label: chrome(context, 'Loading friends', 'বন্ধুদের লোড হচ্ছে'),
                child: const ExcludeSemantics(child: LinearProgressIndicator()),
              ),
            if (_noticeCode != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Semantics(
                  liveRegion: true,
                  child: Text(_noticeText(context)),
                ),
              ),
            const SizedBox(height: 12),
            FilledButton.icon(
              style: FilledButton.styleFrom(minimumSize: _min48),
              onPressed: available ? () => _request('invite') : null,
              icon: const Icon(Icons.person_add_alt),
              label: Text(
                chrome(
                  context,
                  'Create friend invite',
                  'বন্ধুর আমন্ত্রণ তৈরি করুন',
                ),
              ),
            ),
            if (_invite != null) ...[
              const SizedBox(height: 8),
              // MA76: the code is visible for copying, but
              // TalkBack announces it as a private invite
              // instead of reading the raw code aloud.
              Semantics(
                container: true,
                label: chrome(
                  context,
                  'Friend invite code. Share it only with '
                      'the friend you want to add; it works '
                      'once for ten minutes.',
                  'বন্ধুর আমন্ত্রণ কোড। শুধু সেই বন্ধুকেই '
                      'দিন যাকে যোগ করতে চান; এটি একবার, '
                      'দশ মিনিটের জন্য কাজ করে।',
                ),
                child: ExcludeSemantics(child: SelectableText(_invite!)),
              ),
              Text(
                chrome(
                  context,
                  'Share this code only with the friend '
                      'you want to add.',
                  'এই কোডটি শুধু সেই বন্ধুকেই দিন '
                      'যাকে যোগ করতে চান।',
                ),
              ),
              TextButton.icon(
                style: TextButton.styleFrom(minimumSize: _min48),
                onPressed: available
                    ? () async {
                        await Clipboard.setData(ClipboardData(text: _invite!));
                        if (!context.mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(
                            content: Text(
                              chrome(
                                context,
                                'Invite copied',
                                'আমন্ত্রণ কপি হয়েছে',
                              ),
                            ),
                          ),
                        );
                      }
                    : null,
                icon: const Icon(Icons.copy),
                label: Text(
                  chrome(context, 'Copy invite', 'আমন্ত্রণ কপি করুন'),
                ),
              ),
            ],
            const SizedBox(height: 12),
            TextField(
              controller: _code,
              enabled: available,
              maxLength: 80,
              autocorrect: false,
              enableSuggestions: false,
              decoration: InputDecoration(
                labelText: chrome(
                  context,
                  'Friend invitation code',
                  'বন্ধুর আমন্ত্রণ কোড',
                ),
                constraints: const BoxConstraints(minHeight: 48),
              ),
              onChanged: (_) => setState(() {}),
            ),
            OutlinedButton(
              style: OutlinedButton.styleFrom(minimumSize: _min48),
              onPressed:
                  available &&
                      RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(_code.text.trim())
                  ? () => _request('accept', code: _code.text.trim())
                  : null,
              child: Text(
                chrome(context, 'Accept invite', 'আমন্ত্রণ গ্রহণ করুন'),
              ),
            ),
            const SizedBox(height: 20),
            _sectionHeader('Friends', 'বন্ধুরা'),
            if (_loaded && _friends.isEmpty) _emptyTile(EmptyKind.friends),
            for (final friend in _friends) _personTile(friend, blocked: false),
            const SizedBox(height: 16),
            _sectionHeader('Blocked', 'ব্লক করা'),
            if (_loaded && _blocked.isEmpty) _emptyTile(EmptyKind.blocked),
            for (final friend in _blocked) _personTile(friend, blocked: true),
          ],
        ),
      ),
    );
  }
}
