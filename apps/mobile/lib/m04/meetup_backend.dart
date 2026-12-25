import 'package:flutter/material.dart';

import '../core/network.dart';
import 'meetups.dart' show PlaceSharing, visiblePlace;
import 'spaces.dart' show MeetupPlan, RsvpState;

/// A-UI-01 — Meetup backend wiring (MB18 contract).
///
/// Contract source: `docs/ADDA_API_CONTRACT.md` on
/// `muse/adda-backend-next` (fetched 2026-12-25):
/// - `meetup_create` data `{room, startsAt (ISO, future,
///   ≤1 year), title? (≤120 chars), location? (≤200 chars,
///   members only)}` — group rooms only.
/// - `meetup_list` data `{room}` returns meetups with RSVP
///   counts and caller's RSVP.
/// - `meetup_rsvp` data `{id, going (bool)}`.
/// - `meetup_cancel` data `{id}` — creator or room owner only.
/// - Cancelled meetups reject RSVPs. Location is never returned
///   to non-members.
/// - REV-01: `meetup_list` semantics are upcoming, non-cancelled
///   meetups only; the client also filters defensively so a
///   past/cancelled entry never renders, and a meetup leaves
///   the local list once the server accepts its cancellation.
///
/// MA37: exact shapes from docs/ADDA_API_CONTRACT.md on
/// integration-next b6c034a4. Meetup object exact fields
/// {id, room, title, location, startsAt, createdBy,
/// cancelledAt, going, myRsvp}; list is a bare array (upcoming,
/// non-cancelled, startsAt ascending, max 100); rsvp result is
/// ONLY {id, going}; cancel result is a meetup object with
/// cancelledAt set but going/myRsvp NOT joined (0/null).
/// Extra/missing/wrong-type fields fail closed. Flag b05 is a
/// backend flag (staging off, production forced off); title/
/// location are server-readable plaintext — preview/synthetic
/// labelling stays, never E2EE.
///
/// HONESTY: behind [MeetupBackendFlags.backendMeetups] (default
/// off, unreviewed). Local synthetic meetups stay labelled
/// synthetic. A failed RPC never marks anything created, RSVP'd
/// or cancelled locally — state changes only after the server
/// accepts, and errors surface as errors.

const syntheticMeetupBackendLabel =
    'Local synthetic meetups — backend meetup sync is off in '
    'this build';
const meetupBackendUnavailableLabel =
    'Backend meetups unavailable — nothing was sent or saved '
    'on the server';

class MeetupBackendFlags {
  /// Unreviewed MB18 wiring; stays off until Muse 1 confirms
  /// response shapes and independent review passes. MA36:
  /// production forces it off regardless of [backendMeetups]
  /// (central resolver in core/network.dart).
  final bool backendMeetups;
  final AddaEnvironment environment;
  const MeetupBackendFlags({
    this.backendMeetups = false,
    this.environment = AddaEnvironment.lab,
  });

  factory MeetupBackendFlags.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
  }) => MeetupBackendFlags(
    backendMeetups: requested,
    environment: config.environment,
  );

  bool get effectiveBackendMeetups =>
      prototypeEnabled(environment, backendMeetups);
}

class MeetupBackendUnavailable implements Exception {
  final String message;
  const MeetupBackendUnavailable(this.message);
  @override
  String toString() => message;
}

/// Strict ISO-8601 `startsAt`: requires a `T` separator and an
/// explicit timezone (`Z` or `±hh:mm`/`±hhmm`). Date-only,
/// space-separated and timezone-less values are rejected
/// (REV-01) instead of being guessed into a local time.
DateTime? parseStrictIsoStartsAt(String value) =>
    // MA41: shared strict validator — also rejects overflow
    // UTC offsets (+99:99) that DateTime.tryParse would
    // silently normalize into a different day.
    parseStrictIso8601(value);

/// One backend meetup as parsed from `meetup_list` /
/// `meetup_create`. Optional fields stay null when the server
/// omits them (e.g. location for non-members) — never invented.
class BackendMeetup {
  final String id;
  final String room;
  final DateTime startsAtUtc;
  final String? title;
  final String? location;
  final String? creatorId;
  final DateTime? cancelledAtUtc;
  bool get cancelled => cancelledAtUtc != null;

  /// RSVP counts as reported by the server; null when absent.
  final int? goingCount;

  /// Caller's own RSVP; null when the server did not report it.
  final bool? myRsvpGoing;

  const BackendMeetup({
    required this.id,
    required this.room,
    required this.startsAtUtc,
    this.title,
    this.location,
    this.creatorId,
    this.cancelledAtUtc,
    this.goingCount,
    this.myRsvpGoing,
  });

  BackendMeetup copyWith({
    bool? cancelled,
    DateTime? cancelledAtUtc,
    bool? myRsvpGoing,
    int? goingCount,
  }) => BackendMeetup(
    id: id,
    room: room,
    startsAtUtc: startsAtUtc,
    title: title,
    location: location,
    creatorId: creatorId,
    cancelledAtUtc:
        cancelledAtUtc ??
        (cancelled == true
            ? (this.cancelledAtUtc ?? startsAtUtc)
            : cancelled == false
            ? null
            : this.cancelledAtUtc),
    goingCount: goingCount ?? this.goingCount,
    myRsvpGoing: myRsvpGoing ?? this.myRsvpGoing,
  );

  /// MA37 exact-shape parse: exactly the contract fields,
  /// exact types, room must match the requested room,
  /// title/location trimmed-or-null within limits, going a
  /// non-negative int count, myRsvp bool|null. Anything else
  /// fails closed.
  static const exactFields = {
    'id',
    'room',
    'title',
    'location',
    'startsAt',
    'createdBy',
    'cancelledAt',
    'going',
    'myRsvp',
  };

  static BackendMeetup parse(Object? raw, {required String room}) {
    MeetupBackendUnavailable bad() =>
        const MeetupBackendUnavailable('Malformed meetup entry');
    if (raw is! Map) throw bad();
    final keys = raw.keys.map((k) => '$k').toSet();
    if (keys.length != raw.length ||
        keys.length != exactFields.length ||
        !keys.containsAll(exactFields)) {
      throw bad();
    }
    String reqId(String key) {
      final v = raw[key];
      if (v is! String ||
          v.isEmpty ||
          v.length > 128 ||
          v.trim() != v ||
          hasControlChars(v)) {
        throw bad();
      }
      return v;
    }

    String? optTrimmed(String key, int max) {
      final v = raw[key];
      if (v == null) return null;
      if (v is! String ||
          v.trim() != v ||
          v.length > max ||
          hasControlChars(v)) {
        throw bad();
      }
      return v;
    }

    if (raw['room'] != room) throw bad();
    final startsAt = raw['startsAt'];
    final parsedStart = startsAt is String
        ? parseStrictIsoStartsAt(startsAt)
        : null;
    if (parsedStart == null) throw bad();
    final cancelledRaw = raw['cancelledAt'];
    DateTime? cancelledAt;
    if (cancelledRaw != null) {
      if (cancelledRaw is! String) throw bad();
      cancelledAt = parseStrictIsoStartsAt(cancelledRaw);
      if (cancelledAt == null) throw bad();
    }
    final going = raw['going'];
    if (going is! int || going < 0) throw bad();
    final myRsvp = raw['myRsvp'];
    if (myRsvp != null && myRsvp is! bool) throw bad();
    return BackendMeetup(
      id: reqId('id'),
      room: room,
      startsAtUtc: parsedStart.toUtc(),
      title: optTrimmed('title', 120),
      location: optTrimmed('location', 200),
      creatorId: reqId('createdBy'),
      cancelledAtUtc: cancelledAt?.toUtc(),
      goingCount: going,
      myRsvpGoing: myRsvp as bool?,
    );
  }
}

/// Location-privacy projection, defence in depth on top of the
/// server rule (location never to non-members): even if a
/// payload wrongly carries a location, a non-member viewer
/// never sees it, and members still go through the existing
/// MA23 [visiblePlace] precision rules (exact place only for
/// organizer/confirmed attendees when the host chose exact).
String? visibleBackendLocation(
  BackendMeetup m, {
  required bool viewerIsMember,
  required String viewerId,
  PlaceSharing? sharing,
}) {
  if (!viewerIsMember) return null;
  if (m.location == null || m.location!.trim().isEmpty) return null;
  // No local precision choice recorded: contract default —
  // members may see the location the server sent them.
  if (sharing == null) return m.location!.trim();
  final plan = MeetupPlan(
    id: m.id,
    title: m.title ?? '',
    place: m.location!,
    startsAtUtc: m.startsAtUtc,
    organizerId: m.creatorId ?? '',
    inviteeIds: const [],
    rsvps: {if (m.myRsvpGoing == true) viewerId: RsvpState.going},
    cancelled: m.cancelled,
  );
  return visiblePlace(m: plan, sharing: sharing, viewerId: viewerId);
}

/// MB18 ops over the MA13 gateway. Exact contract payloads;
/// client-side validation mirrors the published limits so an
/// invalid request fails locally with a clear message instead
/// of a server round-trip. Validation never fabricates success.
class BackendMeetupRepository {
  final AddaRpcGateway gateway;
  final DateTime Function() clock;
  BackendMeetupRepository(this.gateway, {DateTime Function()? clock})
    : clock = clock ?? (() => DateTime.now().toUtc());

  static const maxTitleChars = 120;
  static const maxLocationChars = 200;

  void _requireId(String value, String what) {
    if (value.trim().isEmpty) {
      throw MeetupBackendUnavailable('Missing $what');
    }
  }

  Future<BackendMeetup> create({
    required String room,
    required DateTime startsAtUtc,
    String? title,
    String? location,
  }) async {
    _requireId(room, 'room');
    final now = clock();
    final start = startsAtUtc.toUtc();
    if (!start.isAfter(now)) {
      throw const MeetupBackendUnavailable(
        'Meetup start must be in the future',
      );
    }
    if (start.isAfter(now.add(const Duration(days: 366)))) {
      throw const MeetupBackendUnavailable(
        'Meetup start must be within one year',
      );
    }
    final t = title?.trim();
    if (t != null && hasControlChars(t)) {
      throw const MeetupBackendUnavailable(
        'Meetup title must not contain control characters',
      );
    }
    if (t != null && t.length > maxTitleChars) {
      throw const MeetupBackendUnavailable(
        'Meetup title must be at most 120 characters',
      );
    }
    final loc = location?.trim();
    if (loc != null && hasControlChars(loc)) {
      throw const MeetupBackendUnavailable(
        'Meetup location must not contain control characters',
      );
    }
    if (loc != null && loc.length > maxLocationChars) {
      throw const MeetupBackendUnavailable(
        'Meetup location must be at most 200 characters',
      );
    }
    final raw = await gateway.call('meetup_create', {
      'room': room,
      'startsAt': start.toIso8601String(),
      if (t != null && t.isNotEmpty) 'title': t,
      if (loc != null && loc.isNotEmpty) 'location': loc,
    });
    // MA37 exact: full meetup object, going:0, myRsvp:null,
    // cancelledAt:null. No id-only form is accepted.
    final created = BackendMeetup.parse(raw, room: room);
    if (created.goingCount != 0 ||
        created.myRsvpGoing != null ||
        created.cancelledAtUtc != null ||
        created.startsAtUtc != start) {
      throw const MeetupBackendUnavailable(
        'Malformed meetup create response — not treating it '
        'as created',
      );
    }
    return created;
  }

  Future<List<BackendMeetup>> list(String room) async {
    _requireId(room, 'room');
    final raw = await gateway.call('meetup_list', {
      'room': room,
    }, idempotent: true);
    // MA37 exact: bare array, max 100, upcoming non-cancelled,
    // startsAt ascending. A wrapped/past/cancelled/unordered
    // payload is a contract violation: fail closed.
    if (raw is! List || raw.length > 100) {
      throw const MeetupBackendUnavailable('Malformed meetup list response');
    }
    final now = clock();
    final meetups = [for (final e in raw) BackendMeetup.parse(e, room: room)];
    // MA41: duplicate ids make RSVP/cancel ambiguous.
    if (meetups.map((m) => m.id).toSet().length != meetups.length) {
      throw const MeetupBackendUnavailable('Malformed meetup list response');
    }
    for (var i = 0; i < meetups.length; i++) {
      final m = meetups[i];
      if (m.cancelled || !m.startsAtUtc.isAfter(now)) {
        throw const MeetupBackendUnavailable('Malformed meetup list response');
      }
      if (i > 0 && m.startsAtUtc.isBefore(meetups[i - 1].startsAtUtc)) {
        throw const MeetupBackendUnavailable('Malformed meetup list response');
      }
    }
    return meetups;
  }

  /// Result is ONLY {id, going} — exact. Counts are not in
  /// this response; callers refetch the list for counts.
  Future<bool> rsvp(String id, {required bool going}) async {
    _requireId(id, 'meetup id');
    final raw = await gateway.call('meetup_rsvp', {'id': id, 'going': going});
    if (raw is! Map ||
        raw.length != 2 ||
        raw['id'] != id ||
        raw['going'] != going) {
      throw const MeetupBackendUnavailable('Malformed meetup RSVP response');
    }
    return going;
  }

  /// Result: meetup object with cancelledAt set, but
  /// going/myRsvp NOT joined (always 0/null) — counts from
  /// this response must never be displayed.
  Future<BackendMeetup> cancel(String id, {required String room}) async {
    _requireId(id, 'meetup id');
    final raw = await gateway.call('meetup_cancel', {'id': id});
    final cancelled = BackendMeetup.parse(raw, room: room);
    if (cancelled.id != id ||
        cancelled.cancelledAtUtc == null ||
        cancelled.goingCount != 0 ||
        cancelled.myRsvpGoing != null) {
      throw const MeetupBackendUnavailable('Malformed meetup cancel response');
    }
    return cancelled;
  }
}

enum MeetupBackendState { disabled, unavailable, loading, ready, error }

/// UI-facing controller. Local list changes ONLY after the
/// server accepts an op; failures set [error] and leave state
/// untouched, so the UI can never show a created/RSVP'd/
/// cancelled meetup the server rejected.
class MeetupBackendController extends ChangeNotifier {
  final MeetupBackendFlags flags;
  final BackendMeetupRepository? repository;
  final String me;
  final DateTime Function() clock;

  /// Draft create-form text. Kept on a failed create so the
  /// user's typing is never lost; cleared only after the
  /// server accepts the meetup.
  String draftTitle = '';
  String draftLocation = '';

  MeetupBackendState state;
  String? error;
  String? room;
  List<BackendMeetup> meetups = const [];

  /// MA41: generation guard — a slow refresh for room A must
  /// never overwrite room B's list (meetup locations are
  /// member-only), and late completions after dispose must
  /// not notify a dead controller.
  int _generation = 0;
  bool _disposed = false;

  void _notify() {
    if (!_disposed) notifyListeners();
  }

  @override
  void dispose() {
    _generation++;
    _disposed = true;
    super.dispose();
  }

  MeetupBackendController({
    required this.me,
    this.flags = const MeetupBackendFlags(),
    this.repository,
    DateTime Function()? clock,
  }) : clock = clock ?? (() => DateTime.now().toUtc()),
       state = (!flags.effectiveBackendMeetups || repository == null)
           ? MeetupBackendState.disabled
           : MeetupBackendState.unavailable;

  bool get enabled => flags.effectiveBackendMeetups && repository != null;

  String get statusLabel => switch (state) {
    MeetupBackendState.disabled => syntheticMeetupBackendLabel,
    MeetupBackendState.unavailable => meetupBackendUnavailableLabel,
    MeetupBackendState.loading => 'Loading backend meetups…',
    MeetupBackendState.ready => 'Backend meetups (lab/synthetic server)',
    MeetupBackendState.error =>
      'Backend meetups failed — nothing was changed on the server',
  };

  Future<bool> refresh(String roomId) async {
    if (!enabled) {
      state = MeetupBackendState.disabled;
      _notify();
      return false;
    }
    final generation = ++_generation;
    room = roomId;
    state = MeetupBackendState.loading;
    error = null;
    _notify();
    try {
      final now = clock();
      final list = (await repository!.list(
        roomId,
      )).where((m) => !m.cancelled && m.startsAtUtc.isAfter(now)).toList();
      if (generation != _generation || _disposed) return false;
      meetups = list;
      state = MeetupBackendState.ready;
      _notify();
      return true;
    } catch (e) {
      if (generation != _generation || _disposed) return false;
      state = MeetupBackendState.error;
      error = e.toString();
      _notify();
      return false;
    }
  }

  Future<BackendMeetup?> create({
    required String roomId,
    required DateTime startsAtUtc,
    String? title,
    String? location,
  }) async {
    if (!enabled) return null;
    // Remember the draft before the RPC; a failure below
    // leaves it intact for retry/editing.
    if (title != null) draftTitle = title;
    if (location != null) draftLocation = location;
    final generation = _generation;
    try {
      final created = await repository!.create(
        room: roomId,
        startsAtUtc: startsAtUtc,
        title: title,
        location: location,
      );
      if (room == roomId) {
        meetups = [...meetups, created]
          ..sort((a, b) => a.startsAtUtc.compareTo(b.startsAtUtc));
      }
      if (generation == _generation && !_disposed) {
        draftTitle = '';
        draftLocation = '';
        error = null;
      }
      _notify();
      return created;
    } catch (e) {
      if (generation == _generation && !_disposed) {
        error = e.toString();
      }
      _notify();
      return null;
    }
  }

  Future<bool> rsvp(BackendMeetup m, {required bool going}) async {
    if (!enabled || m.cancelled) return false;
    try {
      await repository!.rsvp(m.id, going: going);
      // Counts are not in the RSVP result: refetch list.
      if (room == m.room) await refresh(m.room);
      if (_disposed) return true;
      if (room == m.room) {
        meetups = [
          for (final x in meetups)
            if (x.id == m.id) x.copyWith(myRsvpGoing: going) else x,
        ];
      }
      error = null;
      _notify();
      return true;
    } catch (e) {
      error = e.toString();
      _notify();
      return false;
    }
  }

  Future<bool> cancel(BackendMeetup m) async {
    if (!enabled || m.cancelled) return false;
    try {
      await repository!.cancel(m.id, room: m.room);
      // REV-01 server list semantics: cancelled meetups are
      // not listed, so it leaves the local list too (it does
      // not stay behind marked cancelled). MA41: only when
      // still viewing that room — another room's list must
      // not be mutated by a late completion.
      if (room == m.room) {
        meetups = [
          for (final x in meetups)
            if (x.id != m.id) x,
        ];
      }
      error = null;
      _notify();
      return true;
    } catch (e) {
      error = e.toString();
      _notify();
      return false;
    }
  }
}

/// Backend meetup panel for a group room. Renders the honest
/// status label in every state; action buttons exist only when
/// the flag is on, a repository is wired, and the server list
/// loaded. Location goes through [visibleBackendLocation].
class BackendMeetupPanel extends StatelessWidget {
  final MeetupBackendController controller;
  final String? roomId;
  final bool viewerIsMember;
  const BackendMeetupPanel({
    super.key,
    required this.controller,
    required this.roomId,
    this.viewerIsMember = false,
  });

  @override
  Widget build(BuildContext context) {
    final c = controller;
    return AnimatedBuilder(
      animation: c,
      builder: (context, _) {
        return Card(
          child: Padding(
            padding: const EdgeInsets.all(14),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                const Text(
                  'Backend meetups',
                  style: TextStyle(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 4),
                Text(c.statusLabel, key: const Key('a-ui-01-status')),
                if (c.error != null)
                  Text(
                    c.error!,
                    key: const Key('a-ui-01-error'),
                    style: const TextStyle(fontSize: 12),
                  ),
                if (c.enabled && roomId != null) ...[
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    key: const Key('a-ui-01-refresh'),
                    onPressed: () => c.refresh(roomId!),
                    icon: const Icon(Icons.refresh),
                    label: const Text('Load backend meetups'),
                  ),
                  for (final m in c.meetups)
                    ListTile(
                      contentPadding: EdgeInsets.zero,
                      title: Text(m.title ?? 'Meetup'),
                      subtitle: Text(
                        [
                          m.startsAtUtc.toIso8601String(),
                          if (m.cancelled) 'Cancelled',
                          if (m.goingCount != null) '${m.goingCount} going',
                          if (visibleBackendLocation(
                                m,
                                viewerIsMember: viewerIsMember,
                                viewerId: c.me,
                              ) !=
                              null)
                            'Place: ${visibleBackendLocation(m, viewerIsMember: viewerIsMember, viewerId: c.me)}',
                        ].join(' · '),
                      ),
                      trailing: m.cancelled
                          ? null
                          : Wrap(
                              spacing: 4,
                              children: [
                                OutlinedButton(
                                  onPressed: () => c.rsvp(m, going: true),
                                  child: const Text('Going'),
                                ),
                                OutlinedButton(
                                  onPressed: () => c.rsvp(m, going: false),
                                  child: const Text('Not going'),
                                ),
                                if (m.creatorId == c.me)
                                  OutlinedButton(
                                    onPressed: () => c.cancel(m),
                                    child: const Text('Cancel'),
                                  ),
                              ],
                            ),
                    ),
                ],
              ],
            ),
          ),
        );
      },
    );
  }
}
