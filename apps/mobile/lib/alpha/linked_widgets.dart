part of '../main.dart';

void groupMembers(BuildContext context, OrbitStore s, Room r) {
  final room = s.serverRooms[r.id];
  if (room == null || !r.group) return;
  final owner = room['owner'];
  final rev = room['rev'] as int;
  Future<void> remove(String uid) async {
    final leaving = uid == s.me;
    final name = s.names[uid] ?? 'this person';
    final closes = r.members.length == 3;
    final warning = closes
        ? 'This closes the group for everyone because fewer than three people will remain.'
        : 'This ends the current meetup and pauses pending messages for review.';
    if (!await confirm(
      context,
      leaving ? 'Leave group?' : 'Remove $name?',
      warning,
      leaving ? 'Leave group' : 'Remove',
    ))
      return;
    if (!context.mounted) return;
    try {
      await s.phone!.removeMember(r.id, rev, uid);
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              groupAuthzMessage(e is DeliveryFailure ? e.code : null),
            ),
          ),
        );
        await s.phone!.refresh();
      }
    }
  }

  showModalBottomSheet<void>(
    context: context,
    showDragHandle: true,
    builder: (panel) => SafeArea(
      child: ListView(
        shrinkWrap: true,
        children: [
          const ListTile(title: Text('Group members', style: bold)),
          ListTile(
            dense: true,
            subtitle: Text(
              owner == s.me
                  ? 'You are the owner. Only the owner can remove '
                        'members or transfer ownership; the server '
                        'enforces this.'
                  : 'Only the group owner can remove members or '
                        'transfer ownership. You can leave at any time.',
            ),
          ),
          for (final uid in r.members)
            ListTile(
              leading: portrait(s.avatar(uid)),
              title: Text(s.names[uid] ?? 'Member'),
              subtitle: Text(
                uid == owner
                    ? (uid == s.me ? 'Owner · You' : 'Owner')
                    : (uid == s.me ? 'You' : 'Member'),
              ),
              trailing: uid != owner && (uid == s.me || owner == s.me)
                  ? TextButton(
                      onPressed: () {
                        Navigator.pop(panel);
                        remove(uid);
                      },
                      child: Text(uid == s.me ? 'Leave' : 'Remove'),
                    )
                  : null,
            ),
        ],
      ),
    ),
  );
}

List<Widget> linkedProfile(
  BuildContext context,
  OrbitStore s,
  VoidCallback? disconnect,
  VoidCallback? start,
) => [
  ListTile(
    contentPadding: EdgeInsets.zero,
    leading: portrait(s.avatar(s.me)),
    title: Text(s.names[s.me]!),
    subtitle: Text('USB · ${s.phone!.status}'),
  ),
  const Text(
    'Manage friends here. Your browser still controls the phone link and trusted devices.',
    style: small,
  ),
  const SizedBox(height: 12),
  FilledButton.icon(
    onPressed: start,
    icon: const Icon(Icons.person_outline),
    label: const Text('Chat with friends'),
  ),
  const SizedBox(height: 10),
  OutlinedButton.icon(
    onPressed: () => Navigator.of(
      context,
    ).push(MaterialPageRoute(builder: (_) => FriendsScreen(inbox: s.phone!))),
    icon: const Icon(Icons.group_outlined),
    label: const Text('Manage friends'),
  ),
  const SizedBox(height: 20),
  const Text(
    'Fictional data only. Messages and the saved queue are unencrypted. Pins, mutes and saved moments stay in this app session.',
    style: small,
  ),
  TextButton.icon(
    onPressed: disconnect,
    icon: const Icon(Icons.link_off),
    label: const Text('Disconnect phone'),
  ),
];

List<Widget> linkedSpaces(BuildContext context, OrbitStore s) => [
  if (s.plans.isEmpty)
    const Text(
      'No upcoming meetups. Open a group to suggest a time.',
      style: small,
    ),
  for (final plan in s.plans.values) ...[
    ListTile(
      contentPadding: EdgeInsets.zero,
      title: line(s.title(s.room(plan.room)!), bold),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => openChat(context, s, plan.room),
    ),
    linkedPlan(context, s, plan),
  ],
  const SizedBox(height: 14),
  const Text(
    'Times use Dhaka local time. Reminders appear in the app only.',
    style: small,
  ),
];

Future<void> activity(
  BuildContext context,
  OrbitStore s,
  String id,
  int rev,
  Json item,
) async {
  try {
    await s.phone!.activity(id, rev, item);
  } catch (_) {
    if (context.mounted)
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Could not queue this change. Check group membership and storage.',
          ),
        ),
      );
  }
}

Future<void> proposePlan(BuildContext context, OrbitStore s, String id) async {
  final int rev = s.serverRooms[id]!['rev'];
  final now = DateTime.now().toUtc().add(const Duration(hours: 6));
  final day = await showDatePicker(
    context: context,
    firstDate: DateTime(now.year, now.month, now.day),
    lastDate: DateTime(now.year, now.month, now.day + 366),
    helpText: 'Meetup date · Dhaka',
  );
  if (day == null || !context.mounted) return;
  final time = await showTimePicker(
    context: context,
    initialTime: const TimeOfDay(hour: 17, minute: 0),
    helpText: 'Meetup time · Dhaka',
  );
  if (time == null || !context.mounted) return;
  final when = DateTime.utc(
    day.year,
    day.month,
    day.day,
    time.hour,
    time.minute,
  ).subtract(const Duration(hours: 6)).millisecondsSinceEpoch;
  if (when <= DateTime.now().millisecondsSinceEpoch) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Choose a future time in Dhaka.')),
    );
    return;
  }
  String name = '';
  final title = await showDialog<String>(
    context: context,
    builder: (c) => StatefulBuilder(
      builder: (ctx, update) => AlertDialog(
        scrollable: true,
        title: const Text('Plan a meetup'),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(dhakaTime(when), style: small),
            TextField(
              autofocus: true,
              maxLength: 80,
              decoration: const InputDecoration(labelText: 'Meetup name'),
              onChanged: (v) => update(() => name = v),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(c),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            onPressed: validTitle(name)
                ? () => Navigator.pop(c, name.trim())
                : null,
            child: const Text('Suggest plan'),
          ),
        ],
      ),
    ),
  );
  if (title == null || !context.mounted || s.plans.containsKey(id)) return;
  await activity(context, s, id, rev, {
    'type': 'propose',
    'title': title,
    'when': when,
  });
}

Widget linkedPlan(BuildContext context, OrbitStore s, Meetup p) {
  final due = p.reminder(
    s.me,
    DateTime.now().millisecondsSinceEpoch,
    s.muted(p.room),
  );
  final vote = p.votes[s.me];
  void send(String type, [String? choice]) {
    if (s.plans[p.room]?.id != p.id) return;
    activity(context, s, p.room, p.rev, {
      'type': type,
      'id': p.id,
      if (choice != null) 'choice': choice,
    });
  }

  void details() => sheet(context, p.title, [
    for (final e in choices.entries)
      (
        vote == e.key ? Icons.check_circle : Icons.circle_outlined,
        e.value,
        () => send('vote', e.key),
      ),
    if (s.me == p.owner && !p.confirmed && p.attending >= 2)
      (Icons.event_available, 'Confirm plan', () => send('confirm')),
    if (s.me == p.owner)
      (Icons.event_busy, 'Cancel plan', () => send('cancel')),
    (
      Icons.notifications_off_outlined,
      s.muted(p.room) ? 'Unmute reminders' : 'Mute reminders',
      () => s.mute(p.room),
    ),
  ]);
  final state = due.isNotEmpty
      ? due
      : p.confirmed
      ? 'Confirmed'
      : 'Proposed';
  return Padding(
    padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 6),
    child: MeetupCard(
      key: ValueKey(p.id),
      title: p.title,
      timeLabel: '${dhakaTime(p.when)} · $state',
      attendees: [
        for (final e in p.votes.entries)
          if (e.value == 'yes')
            Attendee(
              avatar: portrait(s.avatar(e.key), 28),
              name: s.names[e.key] ?? 'Former member',
              isMe: e.key == s.me,
            ),
      ],
      joined: vote == 'yes',
      actionLabel: vote == 'yes' ? 'Going ✓' : 'RSVP',
      onToggleRsvp: details,
    ),
  );
}
