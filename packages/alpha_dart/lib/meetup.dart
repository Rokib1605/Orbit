// Wire format shared with apps/web/src/alpha/plan.mjs. Only a committed
// room event can change attendance. Never trust identity in an activity body.
import 'dart:convert';

const planPrefix = '\u0000orbit/plan/1:';
const choices = {'yes': 'Going', 'maybe': 'Maybe', 'no': 'Can’t go'};
const yearWindow = 366 * 86400000;
typedef Data = Map<String, dynamic>;

bool validTitle(Object? t) =>
    t is String &&
    t.trim().isNotEmpty &&
    t.length <= 80 &&
    !RegExp(r'[\x00-\x1f]').hasMatch(t);

String? planBody(String encoded) {
  try {
    final text = utf8.decode(base64Url.decode(base64Url.normalize(encoded)));
    return text.startsWith(planPrefix)
        ? text.substring(planPrefix.length)
        : null;
  } on FormatException {
    return null;
  }
}

bool validActivity(Data item) {
  final type = item['type'];
  if (type == 'propose') {
    return validTitle(item['title']) &&
        item['when'] is int &&
        item['when'] > 0 &&
        item['when'] <= 8640000000000000;
  }
  final id = item['id'];
  return id is String &&
      id.isNotEmpty &&
      (type == 'confirm' ||
          type == 'cancel' ||
          (type == 'vote' && choices.containsKey(item['choice'])));
}

String activityPayload(Data item) {
  if (!validActivity(item)) throw const FormatException('Invalid activity');
  return base64Url
      .encode(utf8.encode(planPrefix + jsonEncode(item)))
      .replaceAll('=', '');
}

String dhakaTime(int when) {
  final d = DateTime.fromMillisecondsSinceEpoch(
    when,
    isUtc: true,
  ).add(const Duration(hours: 6));
  String two(int n) => n.toString().padLeft(2, '0');
  return '${d.day}/${d.month}/${d.year} · ${two(d.hour)}:${two(d.minute)} Dhaka';
}

final class Meetup {
  final String id, owner, room, title;
  final int when, rev;
  final Map<String, String> votes;
  bool confirmed = false;
  Meetup(Data event, Data item)
    : id = event['id'],
      owner = event['sender'],
      room = event['room'],
      rev = event['rev'],
      when = item['when'],
      title = (item['title'] as String).trim(),
      votes = {event['sender']: 'yes'};
  int get attending => votes.values.where((v) => v == 'yes').length;
  String reminder(String uid, int now, bool muted) {
    final left = when - now;
    if (!confirmed ||
        muted ||
        votes[uid] != 'yes' ||
        left <= 0 ||
        left > 1800000)
      return '';
    return left <= 600000
        ? 'Starting within 10 minutes'
        : 'Starting within 30 minutes';
  }
}

Meetup? projectMeetup(
  List<Data> events,
  Data room,
  int now,
  Map<String, String> captions,
) {
  if (room['kind'] != 'group') return null;
  Meetup? plan;
  for (final event in events) {
    final body = planBody(event['payload']);
    if (body == null) continue;
    final String id = event['id'], author = event['sender'];
    final int time = event['at'];
    captions[id] = 'Activity unavailable';
    if (event['room'] != room['room'] ||
        event['rev'] != room['rev'] ||
        !(room['members'] as List).contains(author))
      continue;
    final dynamic item;
    try {
      item = jsonDecode(body);
    } on FormatException {
      continue;
    }
    if (item is! Data || !validActivity(item)) continue;
    if (item['type'] == 'propose') {
      if (plan != null && plan.when > time ||
          item['when'] <= time ||
          item['when'] > time + yearWindow)
        continue;
      plan = Meetup(event, item);
      captions[id] = 'Proposed ${plan.title} · ${dhakaTime(plan.when)}';
      continue;
    }
    if (plan == null || plan.when <= time || item['id'] != plan.id) continue;
    if (item['type'] == 'vote') {
      plan.votes[author] = item['choice'];
      captions[id] = 'RSVP · ${choices[item['choice']]}';
    } else if (author == plan.owner && item['type'] == 'cancel') {
      captions[id] = 'Cancelled ${plan.title}';
      plan = null;
    } else if (author == plan.owner &&
        item['type'] == 'confirm' &&
        !plan.confirmed &&
        plan.attending >= 2) {
      plan.confirmed = true;
      captions[id] = 'Confirmed ${plan.title}';
    }
  }
  return plan != null && plan.when > now ? plan : null;
}
