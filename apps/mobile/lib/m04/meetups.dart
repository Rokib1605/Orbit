import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import 'attachments.dart' show NotificationPermissionState, NotificationPrefs;
import 'notifications.dart';
import 'spaces.dart';

/// MA23 — Meetups and communities hardening (brief §16).
///
/// CONTRACT: backend head 3cd1b583 (MB22). MB07 published
/// `poll_convert`; no community, location-sharing, report or
/// block payload schema is published, so nothing here invents
/// one — actions are local/synthetic and labelled, pending
/// Muse 1 contracts + independent review (features off in
/// production paths).
///
/// LOCATION PRIVACY: there is NO continuous location anywhere
/// in Adda. A meetup place is host-entered text shared at a
/// chosen precision; an optional one-time snapshot expires and
/// is never refreshed in the background. Exact place is shown
/// only to confirmed attendees when the host consented;
/// everyone else sees an approximate area or nothing. The
/// privacy-aware .ics export follows the same projection
/// (the MA06 export always embedded the exact place).

const syntheticMeetupSafetyLabel =
    'Synthetic safety actions — reports/blocks are local only, '
    'no server moderation yet';
const noContinuousLocationLabel =
    'Adda never tracks continuous location. Place sharing is '
    'one-time, at the precision you choose.';

enum LocationPrecision { hidden, approximate, exact }

extension LocationPrecisionLabel on LocationPrecision {
  String get label => switch (this) {
    LocationPrecision.hidden => 'Hidden',
    LocationPrecision.approximate => 'Approximate area',
    LocationPrecision.exact => 'Exact place (attendees only)',
  };

  /// MA85: Bangla form; English is [label].
  String labelFor({bool bangla = false}) => !bangla
      ? label
      : switch (this) {
          LocationPrecision.hidden => 'লুকানো',
          LocationPrecision.approximate => 'আনুমানিক এলাকা',
          LocationPrecision.exact => 'সঠিক জায়গা (শুধু অংশগ্রহণকারীদের জন্য)',
        };
}

/// Host consent for sharing a meetup place. [areaLabel] is a
/// coarse neighbourhood/city the host typed; coordinates are
/// never required and never stored by this layer.
class PlaceSharing {
  LocationPrecision precision;
  String areaLabel;
  PlaceSharing({
    this.precision = LocationPrecision.approximate,
    this.areaLabel = '',
  });
}

/// One-time location snapshot a member explicitly shares for a
/// single meetup. Expires; never auto-refreshed.
class OneTimeLocationShare {
  final String userId;
  final String meetupId;
  final String label; // coarse text the user confirmed
  final DateTime expiresAtUtc;
  const OneTimeLocationShare({
    required this.userId,
    required this.meetupId,
    required this.label,
    required this.expiresAtUtc,
  });
  bool isLiveAt(DateTime nowUtc) => nowUtc.isBefore(expiresAtUtc);
}

/// What [viewerId] may see of [m]'s place. Exact only when the
/// host chose exact AND viewer is organizer or confirmed going.
/// Blocked viewers see nothing.
String? visiblePlace({
  required MeetupPlan m,
  required PlaceSharing sharing,
  required String viewerId,
  Set<String> blockedByHost = const {},
}) {
  if (blockedByHost.contains(viewerId)) return null;
  switch (sharing.precision) {
    case LocationPrecision.hidden:
      return null;
    case LocationPrecision.approximate:
      return sharing.areaLabel.trim().isEmpty
          ? 'Area shared after RSVP'
          : sharing.areaLabel.trim();
    case LocationPrecision.exact:
      final attendee =
          viewerId == m.organizerId || m.rsvps[viewerId] == RsvpState.going;
      if (attendee) return m.place;
      return sharing.areaLabel.trim().isEmpty
          ? 'Exact place shared with attendees'
          : sharing.areaLabel.trim();
  }
}

/// Privacy-aware .ics: LOCATION follows [visiblePlace]; a
/// hidden place exports no location at all.
String buildPrivateIcs(
  MeetupPlan m, {
  required PlaceSharing sharing,
  required String viewerId,
  required DateTime nowUtc,
}) {
  final place = visiblePlace(m: m, sharing: sharing, viewerId: viewerId);
  final copy = MeetupPlan(
    id: m.id,
    spaceId: m.spaceId,
    title: m.title,
    place: place ?? '',
    startsAtUtc: m.startsAtUtc,
    description: m.description,
    organizerId: m.organizerId,
    inviteeIds: m.inviteeIds,
    cancelled: m.cancelled,
  );
  return buildIcs(copy, nowUtc: nowUtc);
}

// ---------------------------------------------------------------------------
// Capacity / waitlist / host controls
// ---------------------------------------------------------------------------

/// FIFO waitlist order per meetup (rsvp map alone has no order).
class Waitlist {
  /// MA107: waitlist queues are bounded per meetup and in
  /// total; malformed ids never join.
  static const maxQueues = 1000;
  static const maxPerQueue = 1000;

  final Map<String, List<String>> _queues = {};
  List<String> queueFor(String meetupId) =>
      List.unmodifiable(_queues[meetupId] ?? const []);
  void join(String meetupId, String userId) {
    bool idOk(String v) =>
        v.isNotEmpty &&
        v.length <= 128 &&
        v.trim() == v &&
        !v.codeUnits.any((c) => c < 0x20 || c == 0x7f);
    if (!idOk(meetupId) || !idOk(userId)) return;
    if (!_queues.containsKey(meetupId) && _queues.length >= maxQueues) {
      return;
    }
    final q = _queues.putIfAbsent(meetupId, () => []);
    if (!q.contains(userId) && q.length < maxPerQueue) q.add(userId);
  }

  void leave(String meetupId, String userId) =>
      _queues[meetupId]?.remove(userId);

  /// Promote while seats are free. Returns promoted user ids.
  /// Blocked users are skipped and removed, never promoted.
  List<String> promote(MeetupPlan m, {Set<String> blocked = const {}}) {
    final promoted = <String>[];
    final q = _queues[m.id];
    if (q == null) return promoted;
    q.removeWhere(
      (u) => blocked.contains(u) || m.rsvps[u] != RsvpState.waitlist,
    );
    while (q.isNotEmpty &&
        (m.capacity == null || m.count(RsvpState.going) < m.capacity!)) {
      final u = q.removeAt(0);
      m.rsvps[u] = RsvpState.going;
      addMeetupHistory(m, 'Waitlist promoted: $u');
      promoted.add(u);
    }
    if (promoted.isNotEmpty) m.rev++;
    return promoted;
  }
}

enum CommunityVisibility { private, inviteOnly, publicPreview }

enum JoinRequestState { pending, approved, denied }

class JoinRequest {
  final String spaceId;
  final String userId;
  JoinRequestState state;
  JoinRequest(
    this.spaceId,
    this.userId, {
    this.state = JoinRequestState.pending,
  });
}

enum ReportReason { spam, harassment, unsafeMeetup, impersonation, other }

class SafetyReport {
  final String id;
  final String reporterId;
  final String targetId;
  final ReportReason reason;
  final String? meetupId;
  final DateTime atUtc;

  /// Always synthetic until a moderation contract exists.
  final bool synthetic = true;
  const SafetyReport({
    required this.id,
    required this.reporterId,
    required this.targetId,
    required this.reason,
    this.meetupId,
    required this.atUtc,
  });
}

class MeetupCommunityController extends ChangeNotifier {
  /// MA107: community collections are bounded.
  static const maxJoinRequests = 1000;
  static const maxReports = 1000;
  static const maxBlocked = 4096;
  static const maxLocationShares = 1000;
  static const maxModeratorsPerSpace = 100;

  final String me;
  final DateTime Function() clock;
  final Map<String, PlaceSharing> placeSharing = {};
  final Map<String, CommunityVisibility> visibility = {};
  final Map<String, Set<String>> moderators = {};
  final List<JoinRequest> joinRequests = [];
  final List<SafetyReport> reports = [];
  final Set<String> blockedIds = {};
  final List<OneTimeLocationShare> locationShares = [];
  final Waitlist waitlist = Waitlist();
  final Set<String> rsvpLocked = {};
  int _seq = 0;

  MeetupCommunityController({required this.me, DateTime Function()? clock})
    : clock = clock ?? (() => DateTime.now().toUtc());

  PlaceSharing sharingFor(MeetupPlan m) =>
      placeSharing.putIfAbsent(m.id, PlaceSharing.new);

  void setPlaceSharing(
    MeetupPlan m, {
    required LocationPrecision precision,
    String areaLabel = '',
  }) {
    if (m.organizerId != me) {
      throw StateError('Only the host controls place sharing.');
    }
    placeSharing[m.id] = PlaceSharing(
      precision: precision,
      areaLabel: areaLabel,
    );
    notifyListeners();
  }

  /// Explicit, one-time, expiring. There is deliberately no
  /// refresh/stream API.
  OneTimeLocationShare shareLocationOnce(
    MeetupPlan m,
    String coarseLabel, {
    Duration ttl = const Duration(minutes: 30),
  }) {
    if (coarseLabel.trim().isEmpty || coarseLabel.trim().runes.length > 200) {
      throw ArgumentError('Confirm a coarse area label first.');
    }
    if (ttl <= Duration.zero || ttl > const Duration(hours: 2)) {
      throw ArgumentError('One-time shares expire within 2 hours.');
    }
    if (locationShares.length >= maxLocationShares) {
      locationShares.removeWhere((s) => !s.isLiveAt(clock()));
      if (locationShares.length >= maxLocationShares) {
        throw StateError('Too many location shares.');
      }
    }
    locationShares.removeWhere((s) => s.userId == me && s.meetupId == m.id);
    final s = OneTimeLocationShare(
      userId: me,
      meetupId: m.id,
      label: coarseLabel.trim(),
      expiresAtUtc: clock().add(ttl),
    );
    locationShares.add(s);
    notifyListeners();
    return s;
  }

  List<OneTimeLocationShare> liveShares(MeetupPlan m) {
    final now = clock();
    locationShares.removeWhere((s) => !s.isLiveAt(now));
    return locationShares.where((s) => s.meetupId == m.id).toList();
  }

  // RSVP with waitlist bookkeeping + promotion on seat freeing.
  List<String> applyRsvp(MeetupPlan m, String userId, RsvpState state) {
    if (blockedIds.contains(userId) && userId != me) {
      throw StateError('Blocked users cannot RSVP.');
    }
    if (rsvpLocked.contains(m.id) && userId != m.organizerId) {
      throw StateError('RSVPs are locked by the host.');
    }
    var effective = state;
    if (state == RsvpState.going &&
        m.isFull &&
        m.rsvps[userId] != RsvpState.going) {
      effective = RsvpState.waitlist;
    }
    if (!m.rsvps.containsKey(userId) && m.rsvps.length >= 1000) {
      throw StateError('This meetup is full.');
    }
    m.rsvps[userId] = effective;
    m.rev++;
    if (effective == RsvpState.waitlist) {
      waitlist.join(m.id, userId);
    } else {
      waitlist.leave(m.id, userId);
    }
    final promoted = waitlist.promote(m, blocked: blockedIds);
    notifyListeners();
    return promoted;
  }

  // Host controls (organizer only; server must re-enforce).
  void _requireHost(MeetupPlan m) {
    if (m.organizerId != me) throw StateError('Host only.');
  }

  List<String> setCapacity(MeetupPlan m, int? capacity) {
    _requireHost(m);
    if (capacity != null && (capacity < 1 || capacity > 100000)) {
      throw ArgumentError('Capacity is out of range.');
    }
    if (capacity != null && capacity < m.count(RsvpState.going)) {
      throw ArgumentError(
        'Capacity cannot go below confirmed attendees '
        '(${m.count(RsvpState.going)}). Remove attendees first.',
      );
    }
    m.capacity = capacity;
    addMeetupHistory(m, 'Capacity ${capacity ?? 'unlimited'}');
    final promoted = waitlist.promote(m, blocked: blockedIds);
    notifyListeners();
    return promoted;
  }

  List<String> removeAttendee(MeetupPlan m, String userId) {
    _requireHost(m);
    if (userId == m.organizerId) {
      throw ArgumentError('The host cannot remove themselves.');
    }
    m.rsvps.remove(userId);
    m.inviteeIds.remove(userId);
    waitlist.leave(m.id, userId);
    addMeetupHistory(m, 'Removed attendee: $userId');
    m.rev++;
    final promoted = waitlist.promote(m, blocked: blockedIds);
    notifyListeners();
    return promoted;
  }

  void setRsvpLocked(MeetupPlan m, bool locked) {
    _requireHost(m);
    locked ? rsvpLocked.add(m.id) : rsvpLocked.remove(m.id);
    notifyListeners();
  }

  // Communities -------------------------------------------------------------
  bool canModerate(Space s, String userId) =>
      s.ownerId == userId || (moderators[s.id]?.contains(userId) ?? false);

  void setVisibility(Space s, CommunityVisibility v) {
    if (s.ownerId != me) throw StateError('Owner only.');
    visibility[s.id] = v;
    notifyListeners();
  }

  /// Public preview shows name/description/member count only —
  /// never member list, meetup places, or chat.
  Map<String, Object?> publicPreview(Space s) {
    if ((visibility[s.id] ?? CommunityVisibility.private) !=
        CommunityVisibility.publicPreview) {
      throw StateError('This community is not public.');
    }
    return {
      'name': s.name,
      'description': s.description,
      'memberCount': s.memberIds.length,
    };
  }

  JoinRequest requestJoin(Space s, String userId) {
    if (blockedIds.contains(userId)) {
      throw StateError('Blocked users cannot request to join.');
    }
    if (s.memberIds.contains(userId)) {
      throw StateError('Already a member.');
    }
    final existing = joinRequests.where(
      (r) =>
          r.spaceId == s.id &&
          r.userId == userId &&
          r.state == JoinRequestState.pending,
    );
    if (existing.isNotEmpty) return existing.first;
    if (joinRequests.length >= maxJoinRequests) {
      throw StateError('Too many join requests.');
    }
    final r = JoinRequest(s.id, userId);
    joinRequests.add(r);
    notifyListeners();
    return r;
  }

  void decideJoin(Space s, JoinRequest r, {required bool approve}) {
    if (!canModerate(s, me)) throw StateError('Moderator or owner only.');
    if (r.state != JoinRequestState.pending) {
      throw StateError('Request already decided.');
    }
    r.state = approve ? JoinRequestState.approved : JoinRequestState.denied;
    if (approve && !blockedIds.contains(r.userId)) {
      if (!s.memberIds.contains(r.userId)) {
        if (s.memberIds.length >= SpacesController.maxMembersPerSpace) {
          r.state = JoinRequestState.denied;
        } else {
          s.memberIds.add(r.userId);
        }
      }
    } else if (approve) {
      r.state = JoinRequestState.denied; // blocked never admitted
    }
    notifyListeners();
  }

  void removeMember(Space s, String userId) {
    if (!canModerate(s, me)) throw StateError('Moderator or owner only.');
    if (userId == s.ownerId) throw ArgumentError('Owner cannot be removed.');
    s.memberIds.remove(userId);
    moderators[s.id]?.remove(userId);
    notifyListeners();
  }

  void setModerator(Space s, String userId, bool isMod) {
    if (s.ownerId != me) throw StateError('Owner only.');
    final set = moderators.putIfAbsent(s.id, () => {});
    if (isMod && !set.contains(userId) && set.length >= maxModeratorsPerSpace) {
      throw StateError('Too many moderators.');
    }
    isMod ? set.add(userId) : set.remove(userId);
    notifyListeners();
  }

  // Safety ------------------------------------------------------------------
  SafetyReport report(
    String targetId,
    ReportReason reason, {
    String? meetupId,
  }) {
    if (targetId == me) throw ArgumentError('You cannot report yourself.');
    if (reports.length >= maxReports) {
      throw StateError('Too many local reports.');
    }
    final r = SafetyReport(
      id: 'report-${++_seq}',
      reporterId: me,
      targetId: targetId,
      reason: reason,
      meetupId: meetupId,
      atUtc: clock(),
    );
    reports.add(r);
    notifyListeners();
    return r;
  }

  /// Blocking is local/synthetic until a server contract exists:
  /// blocked users' meetups/spaces are hidden from me, they
  /// cannot RSVP/join in this client, and exact places are
  /// never shown to them.
  void block(String userId) {
    if (userId == me) throw ArgumentError('You cannot block yourself.');
    if (userId.isEmpty ||
        userId.length > 128 ||
        userId.trim() != userId ||
        userId.codeUnits.any((c) => c < 0x20 || c == 0x7f)) {
      throw ArgumentError('Invalid user.');
    }
    if (!blockedIds.contains(userId) && blockedIds.length >= maxBlocked) {
      throw StateError('Too many blocked users.');
    }
    blockedIds.add(userId);
    notifyListeners();
  }

  void unblock(String userId) {
    blockedIds.remove(userId);
    notifyListeners();
  }

  bool meetupVisibleToMe(MeetupPlan m) => !blockedIds.contains(m.organizerId);
  bool spaceVisibleToMe(Space s) => !blockedIds.contains(s.ownerId);

  /// Reminder decision through the MA22 engine: quiet hours,
  /// mute, permission and content-free text all apply; meetup
  /// exception honoured; place never in notification text.
  NotificationDecision reminderDecision(
    MeetupPlan m, {
    required NotificationPrefs prefs,
    required NotificationPermissionState permission,
    required bool previewsAllowed,
    QuietHours? quietHours,
    bool muted = false,
    DateTime? now,
  }) {
    return decideNotification(
      kind: NotificationKind.meetup,
      prefs: prefs,
      permission: permission,
      previewsAllowed: previewsAllowed,
      quietHours: quietHours,
      muted: muted,
      archived: m.cancelled,
      sender: m.title,
      preview: 'Meetup reminder',
      now: now,
    );
  }
}

// ---------------------------------------------------------------------------
// UI panel (host controls, place privacy, safety)
// ---------------------------------------------------------------------------

class MeetupSafetyPanel extends StatelessWidget {
  final MeetupCommunityController controller;
  final MeetupPlan meetup;
  final String Function(String id) nameOf;
  const MeetupSafetyPanel({
    super.key,
    required this.controller,
    required this.meetup,
    required this.nameOf,
  });

  @override
  Widget build(BuildContext context) {
    final c = controller, m = meetup;
    final bangla = context.appLanguage.usesBanglaChrome;
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        final sharing = c.sharingFor(m);
        final place = visiblePlace(
          m: m,
          sharing: sharing,
          viewerId: c.me,
          blockedByHost: c.blockedIds,
        );
        final isHost = m.organizerId == c.me;
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Semantics(
                  container: true,
                  header: true,
                  child: Text(
                    chrome(context, 'Place & safety', 'জায়গা ও নিরাপত্তা'),
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  place == null
                      ? chrome(context, 'Place hidden', 'জায়গা লুকানো')
                      : '${chrome(context, 'Place', 'জায়গা')}: $place',
                  key: const Key('ma23-visible-place'),
                ),
                Text(
                  chrome(
                    context,
                    noContinuousLocationLabel,
                    'আড্ডা কখনো একটানা অবস্থান অনুসরণ করে না। জায়গা '
                    'শেয়ার একবারের জন্য, আপনার বেছে নেওয়া '
                    'নির্ভুলতায়।',
                  ),
                  style: const TextStyle(fontSize: 12),
                ),
                if (isHost) ...[
                  const SizedBox(height: 8),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      for (final p in LocationPrecision.values)
                        ChoiceChip(
                          label: Text(p.labelFor(bangla: bangla)),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 8,
                            vertical: 12,
                          ),
                          materialTapTargetSize: MaterialTapTargetSize.padded,
                          selected: sharing.precision == p,
                          onSelected: (_) => c.setPlaceSharing(
                            m,
                            precision: p,
                            areaLabel: sharing.areaLabel,
                          ),
                        ),
                    ],
                  ),
                  SwitchListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(chrome(context, 'Lock RSVPs', 'উত্তর লক করুন')),
                    value: c.rsvpLocked.contains(m.id),
                    onChanged: (v) => c.setRsvpLocked(m, v),
                  ),
                ],
                if (c.waitlist.queueFor(m.id).isNotEmpty)
                  Text(
                    // MA107: rendered waitlist names are capped
                    // with an honest remainder count.
                    '${chrome(context, 'Waitlist', 'অপেক্ষা তালিকা')}: '
                    '${c.waitlist.queueFor(m.id).take(20).map(nameOf).join(', ')}'
                    '${c.waitlist.queueFor(m.id).length > 20 ? chrome(context, ' and ${c.waitlist.queueFor(m.id).length - 20} more', ' এবং আরও ${localizedDigits(context, c.waitlist.queueFor(m.id).length - 20)} জন') : ''}',
                  ),
                const SizedBox(height: 6),
                Text(
                  chrome(
                    context,
                    syntheticMeetupSafetyLabel,
                    'কৃত্রিম নিরাপত্তা ব্যবস্থা — রিপোর্ট/ব্লক শুধু '
                    'স্থানীয়, এখনো সার্ভার মডারেশন নেই',
                  ),
                  style: const TextStyle(fontSize: 12),
                ),
                if (!isHost)
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    children: [
                      OutlinedButton.icon(
                        icon: const Icon(Icons.flag_outlined),
                        label: Text(
                          chrome(
                            context,
                            'Report host',
                            'আয়োজককে রিপোর্ট করুন',
                          ),
                        ),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        onPressed: () {
                          try {
                            c.report(
                              m.organizerId,
                              ReportReason.unsafeMeetup,
                              meetupId: m.id,
                            );
                          } on StateError {
                            ScaffoldMessenger.of(context).showSnackBar(
                              SnackBar(
                                content: Text(
                                  chrome(
                                    context,
                                    'Report was not saved — too many '
                                        'local reports.',
                                    'রিপোর্ট সংরক্ষিত হয়নি — স্থানীয় '
                                        'রিপোর্টের সংখ্যা বেশি।',
                                  ),
                                ),
                              ),
                            );
                            return;
                          }
                          ScaffoldMessenger.of(context).showSnackBar(
                            SnackBar(
                              content: Text(
                                chrome(
                                  context,
                                  'Report saved locally (synthetic — '
                                      'no server moderation yet).',
                                  'রিপোর্ট স্থানীয়ভাবে সংরক্ষিত (কৃত্রিম — '
                                      'এখনো সার্ভার মডারেশন নেই)।',
                                ),
                              ),
                            ),
                          );
                        },
                      ),
                      OutlinedButton.icon(
                        icon: const Icon(Icons.block_outlined),
                        label: Text(
                          c.blockedIds.contains(m.organizerId)
                              ? chrome(
                                  context,
                                  'Unblock host',
                                  'আয়োজকের ব্লক তুলুন',
                                )
                              : chrome(
                                  context,
                                  'Block host',
                                  'আয়োজককে ব্লক করুন',
                                ),
                        ),
                        style: OutlinedButton.styleFrom(
                          minimumSize: const Size(48, 48),
                        ),
                        onPressed: () => c.blockedIds.contains(m.organizerId)
                            ? c.unblock(m.organizerId)
                            : c.block(m.organizerId),
                      ),
                    ],
                  ),
              ],
            ),
          ),
        );
      },
    );
  }
}
