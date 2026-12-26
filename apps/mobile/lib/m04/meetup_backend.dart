import 'dart:math';

import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import '../core/l10n.dart';
import '../core/network.dart';
import 'meetups.dart' show PlaceSharing, visiblePlace;
import 'spaces.dart' show MeetupPlan, RsvpState, dhakaLabel;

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
/// backend flag (MA66 Muse 1 decision: meetups and polls
/// share one b05 rule — staging requires the synthetic-data
/// acknowledgement, production forced off, server
/// `unavailable` indistinguishable); title/
/// location are server-readable plaintext — preview/synthetic
/// labelling stays, never E2EE.
///
/// REV-04: `meetup_create` accepts optional `clientId` for
/// idempotent create. The controller mints one clientId per
/// draft (room+startsAt+title+location) and reuses it on every
/// retry of that unchanged draft, so a lost response retried
/// returns the same meetup instead of creating a second one;
/// editing the draft mints a new clientId. Meetups retire on
/// roster revision change server-side (they simply stop
/// appearing in `meetup_list`); no revision field is invented
/// client-side.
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
  /// (central resolver in core/network.dart). MA66: staging
  /// additionally requires [syntheticAck], exactly like
  /// `PollBackendFlags` — one `b05` rule for meetups+polls.
  final bool backendMeetups;
  final AddaEnvironment environment;

  /// Staging synthetic-data acknowledgement mirror
  /// (`ADDA_SYNTHETIC_DATA=1`); without it staging stays off
  /// even when [backendMeetups] is requested. Default false.
  final bool syntheticAck;
  const MeetupBackendFlags({
    this.backendMeetups = false,
    this.environment = AddaEnvironment.lab,
    this.syntheticAck = false,
  });

  factory MeetupBackendFlags.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
    bool syntheticAck = false,
  }) => MeetupBackendFlags(
    backendMeetups: requested,
    environment: config.environment,
    syntheticAck: syntheticAck,
  );

  bool get effectiveBackendMeetups =>
      prototypeEnabled(environment, backendMeetups) &&
      (environment != AddaEnvironment.staging || syntheticAck);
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
/// MA62 (Muse 1): meetup `startsAt` wire form is `.sssZ`
/// (millisecond precision). Truncate sub-millisecond input —
/// never round — so the sent instant, the server echo and the
/// local comparison are the same instant.
DateTime truncateStartsAtUtc(DateTime value) =>
    DateTime.fromMillisecondsSinceEpoch(
      value.toUtc().millisecondsSinceEpoch,
      isUtc: true,
    );

/// `.sssZ` wire form of [value] after truncation.
String formatStartsAtUtc(DateTime value) {
  final t = truncateStartsAtUtc(value);
  String two(int v) => v.toString().padLeft(2, '0');
  return '${t.year.toString().padLeft(4, '0')}-${two(t.month)}-'
      '${two(t.day)}T${two(t.hour)}:${two(t.minute)}:${two(t.second)}.'
      '${t.millisecond.toString().padLeft(3, '0')}Z';
}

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
          v.isEmpty ||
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
    if (going is! int || going < 0 || going > 2147483647) throw bad();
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
///
/// MA66: gated exactly like `BackendPollRepository` — [flags]
/// default off and every op throws
/// [syntheticMeetupBackendLabel] before any transport call
/// while `b05` is not effective (off / staging without the
/// synthetic ack / production). Integrators must pass the
/// same flags to the repository and the controller; a
/// mismatch fails closed, never open. A server
/// `unavailable` propagates unchanged and indistinguishable:
/// local flags/mirror can never widen it.
class BackendMeetupRepository {
  final AddaRpcGateway gateway;
  final MeetupBackendFlags flags;
  final DateTime Function() clock;
  BackendMeetupRepository(
    this.gateway, {
    this.flags = const MeetupBackendFlags(),
    DateTime Function()? clock,
  }) : clock = clock ?? (() => DateTime.now().toUtc());

  static const maxTitleChars = 120;
  static const maxLocationChars = 200;

  void _requireEnabled() {
    if (!flags.effectiveBackendMeetups) {
      throw const MeetupBackendUnavailable(syntheticMeetupBackendLabel);
    }
  }

  void _requireId(String value, String what) {
    if (value.trim().isEmpty ||
        value.trim() != value ||
        value.length > 128 ||
        hasControlChars(value)) {
      throw MeetupBackendUnavailable('Missing $what');
    }
  }

  Future<BackendMeetup> create({
    required String room,
    required DateTime startsAtUtc,
    String? title,
    String? location,
    String? clientId,
  }) async {
    _requireEnabled();
    _requireId(room, 'room');
    // REV-04 idempotency key: bounded, control-free, untrimmed
    // values rejected rather than silently altered (altering
    // it would break retry dedupe).
    if (clientId != null &&
        (clientId.isEmpty ||
            clientId.length > 128 ||
            clientId.trim() != clientId ||
            hasControlChars(clientId))) {
      throw const MeetupBackendUnavailable('Invalid meetup clientId');
    }
    final now = clock();
    final start = truncateStartsAtUtc(startsAtUtc);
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
      'startsAt': formatStartsAtUtc(start),
      if (t != null && t.isNotEmpty) 'title': t,
      if (loc != null && loc.isNotEmpty) 'location': loc,
      if (clientId != null) 'clientId': clientId,
    }, idempotent: clientId != null);
    // MA37 exact: full meetup object. No id-only form is
    // accepted, and the returned draft fields must match what
    // was sent (a mismatched echo is not our meetup).
    final created = BackendMeetup.parse(raw, room: room);
    if (created.startsAtUtc != start ||
        created.title != (t == null || t.isEmpty ? null : t) ||
        created.location != (loc == null || loc.isEmpty ? null : loc)) {
      throw const MeetupBackendUnavailable(
        'Malformed meetup create response — not treating it '
        'as created',
      );
    }
    if (clientId == null &&
        (created.goingCount != 0 ||
            created.myRsvpGoing != null ||
            created.cancelledAtUtc != null)) {
      // Without an idempotency key this must be a fresh
      // meetup: going:0, myRsvp:null, cancelledAt:null.
      throw const MeetupBackendUnavailable(
        'Malformed meetup create response — not treating it '
        'as created',
      );
    }
    // With clientId, an idempotent replay may legitimately
    // return the earlier meetup with RSVPs already joined
    // (going/myRsvp set) or since cancelled; the caller
    // dedupes by id and never lists a cancelled replay.
    return created;
  }

  Future<List<BackendMeetup>> list(String room) async {
    _requireEnabled();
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
    _requireEnabled();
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
    _requireEnabled();
    _requireId(id, 'meetup id');
    _requireId(room, 'room');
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

  /// Mints draft clientIds; injectable for tests. Default is
  /// unique per mint (clock + counter), never derived from
  /// draft content (content-derived ids would collide across
  /// two intentional identical meetups).
  final String Function()? clientIdFactory;
  int _clientIdCounter = 0;

  /// REV-04: clientId bound to the current unchanged draft.
  /// Kept across failed creates (retry reuses it); cleared on
  /// success or when the draft content changes.
  String? _draftClientId;
  String? _draftFingerprint;

  String _clientIdForDraft(String fingerprint) {
    if (_draftClientId == null || _draftFingerprint != fingerprint) {
      // MA53: mint BEFORE recording the fingerprint — a
      // throwing factory must not bind the previous draft's
      // clientId to this draft. Default ids are secure-random:
      // clock+counter collides across restarts/controllers
      // (and a reset clock), suppressing a distinct meetup.
      final minted =
          clientIdFactory?.call() ??
          'meetup-${List.generate(16, (_) => _secureRandom.nextInt(256).toRadixString(16).padLeft(2, '0')).join()}-${_clientIdCounter++}';
      _draftFingerprint = fingerprint;
      _draftClientId = minted;
    }
    return _draftClientId!;
  }

  static final _secureRandom = Random.secure();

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
    this.clientIdFactory,
    DateTime Function()? clock,
  }) : clock = clock ?? (() => DateTime.now().toUtc()),
       state = (!flags.effectiveBackendMeetups || repository == null)
           ? MeetupBackendState.disabled
           : MeetupBackendState.unavailable;

  bool get enabled => flags.effectiveBackendMeetups && repository != null;

  /// MA88: status copy picked at display time; English is
  /// byte-identical to the previous [statusLabel] (chrome_l10n
  /// `meetupBackendStatusLabel`, pinned by MA88 tests).
  String statusLabelFor({bool bangla = false}) =>
      meetupBackendStatusLabel(state.name, bangla: bangla);

  String get statusLabel => statusLabelFor();

  /// MA53: controller errors are rendered; never interpolate
  /// an arbitrary exception (it may carry server detail).
  /// MA66: a server `unavailable` is indistinguishable by
  /// design (flag off / unknown / non-member / removed /
  /// closed room / roster changed) and surfaces with the
  /// one unavailable label — the same semantics as polls.
  /// Local flags/mirror never widen it or guess its cause.
  static bool _isServerUnavailable(Object e) =>
      e is ApiException && e.code == 'unavailable';

  static String _safeError(Object e) => switch (e) {
    MeetupBackendUnavailable(:final message) => message,
    ApiException(code: 'unavailable') => meetupBackendUnavailableLabel,
    // MA62: generic only; never raw code/server text.
    ApiException() => 'Backend meetups failed — nothing was changed',
    _ => 'Backend meetups failed — nothing was changed',
  };

  Future<bool> refresh(String roomId) async {
    if (!enabled) {
      state = MeetupBackendState.disabled;
      _notify();
      return false;
    }
    final generation = ++_generation;
    // MA53: never show the previous room's meetups (incl.
    // member-only locations) under the new room while loading
    // or after an error.
    if (room != roomId) meetups = const [];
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
      if (_isServerUnavailable(e)) {
        // MA66: server wins over any local flag/mirror. The
        // stale list (incl. member-only locations) must not
        // keep rendering under an unavailable server answer.
        state = MeetupBackendState.unavailable;
        meetups = const [];
        error = null;
      } else {
        state = MeetupBackendState.error;
        error = _safeError(e);
      }
      _notify();
      return false;
    }
  }

  Future<BackendMeetup?> create({
    required String roomId,
    required DateTime startsAtUtc,
    String? title,
    String? location,
    String? clientId,
  }) async {
    if (!enabled) return null;
    // Remember the draft before the RPC; a failure below
    // leaves it intact for retry/editing.
    if (title != null) draftTitle = title;
    if (location != null) draftLocation = location;
    // REV-04: one stable clientId per unchanged draft, reused
    // on retry; an explicit caller clientId wins.
    final fingerprint =
        '$roomId\u0000${formatStartsAtUtc(startsAtUtc)}'
        '\u0000${title?.trim() ?? ''}\u0000${location?.trim() ?? ''}';
    final effectiveClientId = clientId ?? _clientIdForDraft(fingerprint);
    final generation = _generation;
    try {
      final created = await repository!.create(
        room: roomId,
        startsAtUtc: startsAtUtc,
        title: title,
        location: location,
        clientId: effectiveClientId,
      );
      if (room == roomId) {
        // Idempotent replay returns the same id: replace, never
        // duplicate. A cancelled replay leaves the list.
        meetups = [
          for (final x in meetups)
            if (x.id != created.id) x,
          if (!created.cancelled) created,
        ]..sort((a, b) => a.startsAtUtc.compareTo(b.startsAtUtc));
      }
      // MA53: a concurrent create of a different draft owns
      // the draft slot now; clearing it would force a new
      // clientId on its retry and duplicate the meetup.
      if (generation == _generation &&
          !_disposed &&
          _draftFingerprint == fingerprint &&
          _draftClientId == effectiveClientId) {
        draftTitle = '';
        draftLocation = '';
        _draftClientId = null;
        _draftFingerprint = null;
        error = null;
      }
      _notify();
      return created;
    } catch (e) {
      if (generation == _generation && !_disposed) {
        error = _safeError(e);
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
      if (room == m.room && !_disposed) error = _safeError(e);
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
      if (room == m.room) error = null;
      _notify();
      return true;
    } catch (e) {
      if (room == m.room && !_disposed) error = _safeError(e);
      _notify();
      return false;
    }
  }
}

/// Backend meetup panel for a group room. Renders the honest
/// status label in every state; action buttons exist only when
/// the flag is on, a repository is wired, and the server list
/// loaded. Location goes through [visibleBackendLocation].
///
/// MA88: every chrome string is picked at display time
/// (EN byte-identical, BN real) — the flag-off state shipped
/// English-only before. The honesty line under the status
/// says preview/not-shared while the flag is off and keeps
/// the member-only location + server-readable boundary when
/// lab-enabled. Header/live-region semantics, >=48dp targets,
/// and stacked meetup actions so 360dp at large text wraps
/// instead of squeezing a trailing button row.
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
        final bangla = context.appLanguage.usesBanglaChrome;
        final buttonStyle = OutlinedButton.styleFrom(
          minimumSize: const Size(48, 48),
        );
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
                    chrome(context, 'Backend meetups', 'ব্যাকএন্ড মিটআপ'),
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
                const SizedBox(height: 4),
                Semantics(
                  liveRegion: true,
                  child: Text(
                    c.statusLabelFor(bangla: bangla),
                    key: const Key('a-ui-01-status'),
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  meetupBackendHonestyLabel(bangla: bangla, enabled: c.enabled),
                  key: const Key('a-ui-01-honesty'),
                  style: const TextStyle(fontSize: 12),
                ),
                if (c.error != null) ...[
                  const SizedBox(height: 4),
                  Semantics(
                    liveRegion: true,
                    child: Text(
                      // MA88: retained English error mapped at
                      // display time; unknown never echoed raw.
                      meetupBackendErrorLabel(c.error, bangla: bangla),
                      key: const Key('a-ui-01-error'),
                      style: TextStyle(
                        fontSize: 12,
                        color: Theme.of(context).colorScheme.error,
                      ),
                    ),
                  ),
                ],
                if (c.enabled && roomId != null) ...[
                  const SizedBox(height: 8),
                  OutlinedButton.icon(
                    key: const Key('a-ui-01-refresh'),
                    style: buttonStyle,
                    onPressed: () => c.refresh(roomId!),
                    icon: const Icon(Icons.refresh),
                    label: Text(
                      chrome(
                        context,
                        'Load backend meetups',
                        'ব্যাকএন্ড মিটআপ লোড করুন',
                      ),
                    ),
                  ),
                  if (c.state == MeetupBackendState.ready &&
                      c.meetups.isEmpty) ...[
                    const SizedBox(height: 8),
                    Text(
                      chrome(
                        context,
                        'No upcoming backend meetups.',
                        'আসন্ন কোনো ব্যাকএন্ড মিটআপ নেই।',
                      ),
                      key: const Key('a-ui-01-empty'),
                    ),
                  ],
                  for (final m in c.meetups) _meetupRow(context, c, m, bangla),
                ],
              ],
            ),
          ),
        );
      },
    );
  }

  Widget _meetupRow(
    BuildContext context,
    MeetupBackendController c,
    BackendMeetup m,
    bool bangla,
  ) {
    // User-authored title/place render as written; only the
    // chrome around them localizes.
    final title = m.title ?? chrome(context, 'Meetup', 'মিটআপ');
    final place = visibleBackendLocation(
      m,
      viewerIsMember: viewerIsMember,
      viewerId: c.me,
    );
    final buttonStyle = OutlinedButton.styleFrom(
      minimumSize: const Size(48, 48),
    );
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Semantics(
            container: true,
            header: true,
            child: Text(
              title,
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
          ),
          const SizedBox(height: 2),
          // Dhaka wall time, labelled as such (MA85 dhakaLabel);
          // the raw UTC ISO string said neither zone nor locale.
          Text(dhakaLabel(m.startsAtUtc, bangla: bangla)),
          if (m.cancelled)
            Text(chrome(context, 'Cancelled', 'বাতিল করা হয়েছে')),
          if (m.goingCount != null)
            Text(
              bangla
                  ? '${bnDigits('${m.goingCount}')} জন যাচ্ছেন'
                  : '${m.goingCount} going',
            ),
          // Own RSVP as text, not button colour alone; null
          // means the server did not report one — say nothing.
          if (m.myRsvpGoing != null)
            Text(
              m.myRsvpGoing!
                  ? chrome(context, 'Your RSVP: Going', 'আপনার উত্তর: যাচ্ছি')
                  : chrome(
                      context,
                      'Your RSVP: Not going',
                      'আপনার উত্তর: যাচ্ছি না',
                    ),
            ),
          if (place != null)
            Text('${chrome(context, 'Place', 'জায়গা')}: $place'),
          if (!m.cancelled) ...[
            const SizedBox(height: 6),
            // Stacked below the details, not trailing: at 360dp
            // with large text a trailing row squeezes the title
            // and drops targets under 48dp.
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                OutlinedButton(
                  style: buttonStyle,
                  onPressed: () => c.rsvp(m, going: true),
                  child: Text(chrome(context, 'Going', 'যাচ্ছি')),
                ),
                OutlinedButton(
                  style: buttonStyle,
                  onPressed: () => c.rsvp(m, going: false),
                  child: Text(chrome(context, 'Not going', 'যাচ্ছি না')),
                ),
                if (m.creatorId == c.me)
                  OutlinedButton(
                    style: buttonStyle,
                    onPressed: () => c.cancel(m),
                    child: Text(chrome(context, 'Cancel', 'বাতিল করুন')),
                  ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}
