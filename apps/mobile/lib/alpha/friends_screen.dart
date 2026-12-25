import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:orbit_delivery/delivery.dart';
import 'package:orbit_delivery/phone.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';

/// The paired account's actual relationships. No sample profiles or local
/// friendship flags are read or written here.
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
  String? _invite, _notice;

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

  Future<void> _request(
    String op, {
    String? code,
    String? id,
    bool initial = false,
  }) async {
    if ((!initial && _busy) || widget.inbox.closed) return;
    setState(() {
      _busy = true;
      _notice = null;
      if (op == 'invite') _invite = null;
    });
    try {
      final data = await widget.inbox.control(op, code: code, id: id);
      if (!mounted || widget.inbox.closed) return;
      setState(() {
        _friends = (data['friends'] as List).cast<Json>();
        _blocked = (data['blocked'] as List).cast<Json>();
        _loaded = true;
        if (op == 'invite') _invite = data['token'];
        if (op == 'accept') _code.clear();
        _notice = switch (op) {
          'accept' => 'Friend added.',
          'block' => 'Direct chat closed. Shared groups remain.',
          'unblock' => 'Unblocked. A new invite is needed to reconnect.',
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
        setState(() {
          _friends = (state['friends'] as List).cast<Json>();
          _blocked = (state['blocked'] as List).cast<Json>();
          _loaded = true;
        });
      } catch (_) {
        if (!mounted || widget.inbox.closed) return;
        setState(() => _loaded = false);
      }
      if (!mounted || widget.inbox.closed) return;
      setState(() {
        _notice = error is DeliveryFailure && error.code == 'invite_unavailable'
            ? 'This invite is expired, used or unavailable.'
            : 'Could not confirm the action. Refresh before trying again.';
      });
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _change(Json friend, bool block) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialog) => AlertDialog(
        title: Text('${block ? 'Block' : 'Unblock'} ${friend['alias']}?'),
        content: Text(
          block
              ? 'This ends the direct chat on both accounts. Existing shared groups stay visible.'
              : 'This allows new invitations. It does not restore the old chat.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialog, false),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialog, true),
            child: Text(block ? 'Block' : 'Unblock'),
          ),
        ],
      ),
    );
    if (confirmed != true || !mounted) return;
    await _request(block ? 'block' : 'unblock', id: friend['id']);
  }

  @override
  Widget build(BuildContext context) {
    final available = _loaded && !_busy && !widget.inbox.closed;
    return Scaffold(
      appBar: AppBar(
        title: const Text('Friends'),
        actions: [
          IconButton(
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
            const Text(
              'Paired test account · Fictional friends only. Invitations work once for ten minutes.',
            ),
            if (_busy) const LinearProgressIndicator(),
            if (_notice != null)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 12),
                child: Text(_notice!, semanticsLabel: _notice),
              ),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: available ? () => _request('invite') : null,
              icon: const Icon(Icons.person_add_alt),
              label: const Text('Create friend invite'),
            ),
            if (_invite != null) ...[
              SelectableText(_invite!),
              TextButton.icon(
                onPressed: available
                    ? () async {
                        await Clipboard.setData(ClipboardData(text: _invite!));
                        if (!context.mounted) return;
                        ScaffoldMessenger.of(context).showSnackBar(
                          const SnackBar(content: Text('Invite copied')),
                        );
                      }
                    : null,
                icon: const Icon(Icons.copy),
                label: const Text('Copy invite'),
              ),
            ],
            const SizedBox(height: 12),
            TextField(
              controller: _code,
              enabled: available,
              maxLength: 80,
              autocorrect: false,
              enableSuggestions: false,
              decoration: const InputDecoration(
                labelText: 'Friend invitation code',
              ),
              onChanged: (_) => setState(() {}),
            ),
            OutlinedButton(
              onPressed:
                  available &&
                      RegExp(r'^[A-Za-z0-9_-]{43}$').hasMatch(_code.text.trim())
                  ? () => _request('accept', code: _code.text.trim())
                  : null,
              child: const Text('Accept invite'),
            ),
            const SizedBox(height: 20),
            Text('Friends', style: Theme.of(context).textTheme.titleLarge),
            if (_loaded && _friends.isEmpty)
              const ListTile(title: Text('No friends yet')),
            for (final friend in _friends)
              ListTile(
                title: Text(friend['alias']),
                leading: const Icon(Icons.person_outline),
                trailing: TextButton(
                  onPressed: available ? () => _change(friend, true) : null,
                  child: const Text('Block'),
                ),
              ),
            const SizedBox(height: 16),
            Text('Blocked', style: Theme.of(context).textTheme.titleLarge),
            if (_loaded && _blocked.isEmpty)
              const ListTile(title: Text('No blocked friends')),
            for (final friend in _blocked)
              ListTile(
                title: Text(friend['alias']),
                leading: const Icon(Icons.block),
                trailing: TextButton(
                  onPressed: available ? () => _change(friend, false) : null,
                  child: const Text('Unblock'),
                ),
              ),
          ],
        ),
      ),
    );
  }
}
