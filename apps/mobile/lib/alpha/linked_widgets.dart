part of '../main.dart';

void groupMembers(BuildContext context, OrbitStore s, Room r) {
  final room = s.serverRooms[r.id];
  if (room == null || !r.group) return;
  final owner = room['owner'];
  final rev = room['rev'] as int;
  // MA103: sheet + confirmation copy is picked at display
  // time; a member with no known name is generic, never the
  // raw account id.
  final bangla = context.appLanguage.usesBanglaChrome;
  Future<void> remove(String uid) async {
    final leaving = uid == s.me;
    final name =
        s.names[uid] ?? groupMembersLabel('thisPerson', bangla: bangla);
    final closes = r.members.length == 3;
    final warning = groupMembersLabel(
      closes ? 'closesGroup' : 'endsMeetup',
      bangla: bangla,
    );
    if (!await confirm(
      context,
      leaving
          ? groupMembersLabel('leaveGroupTitle', bangla: bangla)
          : groupRemoveTitle(name, bangla: bangla),
      warning,
      groupMembersLabel(leaving ? 'leaveGroup' : 'remove', bangla: bangla),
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
              groupAuthzMessage(
                e is DeliveryFailure ? e.code : null,
                bangla: context.appLanguage.usesBanglaChrome,
              ),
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
          ListTile(
            minTileHeight: 48,
            title: Text(
              groupMembersLabel('title', bangla: bangla),
              style: bold,
            ),
          ),
          ListTile(
            minTileHeight: 48,
            subtitle: Text(
              groupMembersLabel(
                owner == s.me ? 'youAreOwner' : 'onlyOwnerRemove',
                bangla: bangla,
              ),
            ),
          ),
          for (final uid in r.members)
            ListTile(
              minTileHeight: 48,
              leading: portrait(s.avatar(uid)),
              title: Text(
                s.names[uid] ?? groupMembersLabel('member', bangla: bangla),
              ),
              subtitle: Text(
                groupMembersLabel(
                  uid == owner
                      ? (uid == s.me ? 'ownerYou' : 'owner')
                      : (uid == s.me ? 'you' : 'member'),
                  bangla: bangla,
                ),
              ),
              trailing: uid != owner && (uid == s.me || owner == s.me)
                  ? TextButton(
                      style: TextButton.styleFrom(
                        minimumSize: const Size(48, 48),
                      ),
                      onPressed: () {
                        Navigator.pop(panel);
                        remove(uid);
                      },
                      child: Text(
                        groupMembersLabel(
                          uid == s.me ? 'leave' : 'remove',
                          bangla: bangla,
                        ),
                      ),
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
) {
  // MA76: paired test profile, not verified identity. Only
  // the display name renders (never the account id), and the
  // phone status is mapped from its known values — unknown
  // internal status text is never echoed to the UI.
  final name =
      s.names[s.me] ?? chrome(context, 'Your profile', 'আপনার প্রোফাইল');
  final status = phoneLinkStatusLabel(
    s.phone!.status,
    bangla: context.appLanguage.usesBanglaChrome,
  );
  const min48 = Size(48, 48);
  return [
    Semantics(
      container: true,
      header: true,
      label: '$name, USB · $status',
      child: ExcludeSemantics(
        child: ListTile(
          contentPadding: EdgeInsets.zero,
          minTileHeight: 48,
          leading: portrait(s.avatar(s.me)),
          title: Text(name),
          subtitle: Text('USB · $status'),
        ),
      ),
    ),
    Text(
      chrome(
        context,
        'Manage friends here. This paired test profile is '
            'not verified identity; your browser still '
            'controls the phone link.',
        'এখানে বন্ধুদের পরিচালনা করুন। এই যুক্ত পরীক্ষামূলক '
            'প্রোফাইল যাচাই করা পরিচয় নয়; আপনার ব্রাউজারই '
            'ফোনের সংযোগ নিয়ন্ত্রণ করে।',
      ),
      style: small,
    ),
    const SizedBox(height: 12),
    FilledButton.icon(
      style: FilledButton.styleFrom(minimumSize: min48),
      onPressed: start,
      icon: const Icon(Icons.person_outline),
      label: Text(
        chrome(context, 'Chat with friends', 'বন্ধুদের সঙ্গে চ্যাট করুন'),
      ),
    ),
    const SizedBox(height: 10),
    OutlinedButton.icon(
      style: OutlinedButton.styleFrom(minimumSize: min48),
      onPressed: () => Navigator.of(
        context,
      ).push(MaterialPageRoute(builder: (_) => FriendsScreen(inbox: s.phone!))),
      icon: const Icon(Icons.group_outlined),
      label: Text(chrome(context, 'Manage friends', 'বন্ধুদের পরিচালনা করুন')),
    ),
    const SizedBox(height: 20),
    Text(
      chrome(
        context,
        'Fictional data only. Messages and the saved queue '
            'are unencrypted. Pins, mutes and saved moments '
            'stay in this app session.',
        'শুধু কাল্পনিক তথ্য। বার্তা ও সংরক্ষিত সারি '
            'এনক্রিপ্ট করা নয়। পিন, মিউট ও সংরক্ষিত মুহূর্ত '
            'এই অ্যাপ সেশনেই থাকে।',
      ),
      style: small,
    ),
    TextButton.icon(
      style: TextButton.styleFrom(minimumSize: min48),
      onPressed: disconnect,
      icon: const Icon(Icons.link_off),
      label: Text(
        chrome(context, 'Disconnect phone', 'ফোনের সংযোগ বিচ্ছিন্ন করুন'),
      ),
    ),
  ];
}

List<Widget> linkedSpaces(BuildContext context, OrbitStore s) => [
  if (s.plans.isEmpty)
    Text(
      linkedSpacesLabel(
        'noMeetups',
        bangla: context.appLanguage.usesBanglaChrome,
      ),
      style: small,
    ),
  for (final plan in s.plans.values) ...[
    ListTile(
      minTileHeight: 48,
      contentPadding: EdgeInsets.zero,
      title: line(s.title(s.room(plan.room)!), bold),
      trailing: const Icon(Icons.chevron_right),
      onTap: () => openChat(context, s, plan.room),
    ),
    linkedPlan(context, s, plan),
  ],
  const SizedBox(height: 14),
  Text(
    linkedSpacesLabel(
      'dhakaReminders',
      bangla: context.appLanguage.usesBanglaChrome,
    ),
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
        SnackBar(
          content: Text(
            linkedSpacesLabel(
              'queueFailed',
              bangla: context.appLanguage.usesBanglaChrome,
            ),
          ),
        ),
      );
  }
}

Future<void> proposePlan(BuildContext context, OrbitStore s, String id) async {
  final bangla = context.appLanguage.usesBanglaChrome;
  final int rev = s.serverRooms[id]!['rev'];
  final now = DateTime.now().toUtc().add(const Duration(hours: 6));
  final day = await showDatePicker(
    context: context,
    firstDate: DateTime(now.year, now.month, now.day),
    lastDate: DateTime(now.year, now.month, now.day + 366),
    helpText: linkedSpacesLabel('dateHelp', bangla: bangla),
  );
  if (day == null || !context.mounted) return;
  final time = await showTimePicker(
    context: context,
    initialTime: const TimeOfDay(hour: 17, minute: 0),
    helpText: linkedSpacesLabel('timeHelp', bangla: bangla),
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
      SnackBar(content: Text(linkedSpacesLabel('futureTime', bangla: bangla))),
    );
    return;
  }
  String name = '';
  final title = await showDialog<String>(
    context: context,
    builder: (c) => StatefulBuilder(
      builder: (ctx, update) => AlertDialog(
        scrollable: true,
        title: Text(linkedSpacesLabel('planTitle', bangla: bangla)),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            // MA116: same BN Dhaka-time label as the plan card.
            Text(
              linkedPlanDhakaTimeLabel(dhakaTime(when), bangla: bangla),
              style: small,
            ),
            TextField(
              autofocus: true,
              maxLength: 80,
              decoration: InputDecoration(
                labelText: linkedSpacesLabel('meetupName', bangla: bangla),
                constraints: const BoxConstraints(minHeight: 48),
              ),
              onChanged: (v) => update(() => name = v),
            ),
          ],
        ),
        actions: [
          TextButton(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(c),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: validTitle(name)
                ? () => Navigator.pop(c, name.trim())
                : null,
            child: Text(linkedSpacesLabel('suggestPlan', bangla: bangla)),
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

  // MA91: card + RSVP sheet labels picked at display time
  // (EN byte-identical); wire choice keys unchanged, and a
  // proposed plan is never rendered as confirmed.
  final bangla = context.appLanguage.usesBanglaChrome;
  void details() => sheet(context, p.title, [
    for (final e in choices.entries)
      (
        vote == e.key ? Icons.check_circle : Icons.circle_outlined,
        linkedPlanChoiceLabel(e.key, bangla: bangla),
        () => send('vote', e.key),
      ),
    if (s.me == p.owner && !p.confirmed && p.attending >= 2)
      (
        Icons.event_available,
        linkedPlanSheetLabel('confirm', bangla: bangla),
        () => send('confirm'),
      ),
    if (s.me == p.owner)
      (
        Icons.event_busy,
        linkedPlanSheetLabel('cancel', bangla: bangla),
        () => send('cancel'),
      ),
    (
      Icons.notifications_off_outlined,
      linkedPlanSheetLabel(s.muted(p.room) ? 'unmute' : 'mute', bangla: bangla),
      () => s.mute(p.room),
    ),
  ]);
  final state = linkedPlanStateLabel(
    confirmed: p.confirmed,
    reminder: due,
    bangla: bangla,
  );
  return Padding(
    padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 6),
    child: MeetupCard(
      key: ValueKey(p.id),
      title: p.title,
      timeLabel:
          '${linkedPlanDhakaTimeLabel(dhakaTime(p.when), bangla: bangla)}'
          ' · $state',
      attendees: [
        for (final e in p.votes.entries)
          if (e.value == 'yes')
            Attendee(
              avatar: portrait(s.avatar(e.key), 28),
              name:
                  s.names[e.key] ?? linkedPlanFormerMemberLabel(bangla: bangla),
              isMe: e.key == s.me,
            ),
      ],
      joined: vote == 'yes',
      actionLabel: linkedPlanActionLabel(going: vote == 'yes', bangla: bangla),
      onToggleRsvp: details,
    ),
  );
}
