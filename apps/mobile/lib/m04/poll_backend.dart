import '../core/network.dart';

/// MA51 (poll addendum) — Backend poll adapter, flag `b05`.
///
/// Contract source: Muse 1 message shape (project head,
/// 2026-12-26), pending delta check against contract docs on a
/// pushed head. Until that check lands, treat every shape here
/// as provisional and re-verify before enabling.
///
/// - `poll_get` data exactly `{poll: <uuid v4>}`.
/// - Result identical for `poll_create` / `poll_vote` /
///   `poll_close` / `poll_get`, no extra fields:
///   `{id, room, rev, question, options, counts, myVote,
///   closed, closesAt}`.
/// - `myVote` is the calling account's option index or null
///   (never voted); changing a vote updates it and it stays
///   after close. Post-minimization (180 days after close)
///   `question:null, options:[], counts:[], closed:true`, but
///   `myVote` may still be non-null — it is bounds-checked
///   against the 2–8 option range, never rendered as an option.
/// - `question` null only post-minimization; otherwise
///   ≤300 chars, options 2–8 × ≤80 chars, counts same length.
/// - `closesAt` ISO string or null in responses (create
///   requests send epoch-ms int). Effectively closed when
///   `closed` is true OR `closesAt` has passed.
/// - Errors: `unavailable` (403) is indistinguishable for
///   flag-off / unknown / non-member / removed / closed room /
///   roster changed — the client must not try to tell them
///   apart. It propagates as the gateway's [ApiException].
///
/// HONESTY: flag `b05` default off; staging additionally needs
/// the synthetic-data acknowledgement, production forced off.
/// MA66 (Muse 1): meetups share this exact `b05` rule and
/// the same indistinguishable-`unavailable` semantics; the
/// client flag mirror is never authority over the server.
/// Poll question/options are server-readable plaintext in a
/// group room — preview/synthetic labelling stays, never E2EE.
/// No UI is wired to this adapter yet (local synthetic polls in
/// spaces.dart are unchanged).
/// - `poll_close` data exactly `{poll: <uuid v4>}` (creator/
///   owner, else indistinguishable `unavailable`; idempotent;
///   rate 20/min server-side), result is the poll shape above.
/// - `poll_convert` data exactly `{poll, option, startsAt}`
///   with `startsAt` epoch-ms int, future ≤90 days (creator/
///   owner, closed non-minimized poll, winning option count>0,
///   ties any; rate 20/min). Result exactly `{id, room, poll,
///   option, startsAt, duplicate}`: meetup/room/poll UUIDs,
///   `startsAt` ISO string, `duplicate` bool — idempotent per
///   poll, identical retry `duplicate:true`, differing retry
///   server `id_conflict`.

const pollBackendOffLabel =
    'Backend polls are off in this build — nothing was sent '
    'or saved on the server';
const pollBackendPreviewLabel =
    'Backend polls: preview (synthetic/lab only). Poll text '
    'is not end-to-end encrypted.';

class PollBackendFlags {
  final bool backendPolls;
  final AddaEnvironment environment;

  /// Staging synthetic-data acknowledgement mirror
  /// (`ADDA_SYNTHETIC_DATA=1`); without it staging stays off
  /// even when [backendPolls] is requested.
  final bool syntheticAck;
  const PollBackendFlags({
    this.backendPolls = false,
    this.environment = AddaEnvironment.lab,
    this.syntheticAck = false,
  });

  factory PollBackendFlags.forEnvironment(
    EnvironmentConfig config, {
    bool requested = false,
    bool syntheticAck = false,
  }) => PollBackendFlags(
    backendPolls: requested,
    environment: config.environment,
    syntheticAck: syntheticAck,
  );

  bool get effectiveBackendPolls =>
      prototypeEnabled(environment, backendPolls) &&
      (environment != AddaEnvironment.staging || syntheticAck);
}

class PollBackendUnavailable implements Exception {
  final String message;
  const PollBackendUnavailable(this.message);
  @override
  String toString() => message;
}

final _uuidV4 = RegExp(
  r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-4[0-9a-fA-F]{3}'
  r'-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$',
);

/// Strict UUID v4 (version nibble 4, variant 8/9/a/b).
bool isPollUuidV4(String value) => _uuidV4.hasMatch(value);

/// Control, bidi-control and other format (Cf) characters are
/// rejected in poll text: they are a UI/log spoofing vector.
/// (NFC normalization is server-side; the client rejects the
/// dangerous classes rather than guessing a normalization.)
bool _hasUnsafeTextChars(String value) =>
    hasControlChars(value) ||
    value.runes.any(
      (r) =>
          r == 0x00ad || // soft hyphen
          r == 0x061c || // arabic letter mark
          r == 0x180e || // mongolian vowel separator
          r == 0x200b || // ZWSP (ZWNJ/ZWJ stay: Bangla needs them)
          r == 0x200e ||
          r == 0x200f || // LRM/RLM
          (r >= 0x202a && r <= 0x202e) || // bidi embeddings/overrides
          (r >= 0x2060 && r <= 0x2064) || // word joiner..invisible plus
          (r >= 0x2066 && r <= 0x206f) || // bidi isolates/deprecated
          r == 0xfeff || // BOM / ZWNBSP
          (r >= 0xfff0 && r <= 0xfffb) || // specials/annotation
          (r >= 0x13430 && r <= 0x13438) || // Egyptian format
          (r >= 0x1bca0 && r <= 0x1bca3) || // shorthand format
          (r >= 0x1d173 && r <= 0x1d182) || // musical format
          r == 0xe0001 || // language tag
          (r >= 0xe0020 && r <= 0xe007f), // tag characters
    );

/// One backend poll as parsed from any poll op result.
class BackendPoll {
  final String id;
  final String room;

  /// Roster revision the poll is bound to.
  final int rev;

  /// Null only post-minimization.
  final String? question;
  final List<String> options;
  final List<int> counts;

  /// Calling account's vote index, or null if never voted.
  /// May be non-null post-minimization when [options] is empty.
  final int? myVote;
  final bool closed;
  final DateTime? closesAtUtc;

  const BackendPoll({
    required this.id,
    required this.room,
    required this.rev,
    required this.question,
    required this.options,
    required this.counts,
    required this.myVote,
    required this.closed,
    required this.closesAtUtc,
  });

  bool get minimized => question == null;

  /// Closed explicitly or by `closesAt` having passed.
  bool isClosedAt(DateTime nowUtc) =>
      closed || (closesAtUtc != null && !nowUtc.toUtc().isBefore(closesAtUtc!));

  /// Null post-minimization: totals are not served minimized,
  /// and an empty counts list must not read as "0 votes".
  int? get totalVotes =>
      minimized ? null : counts.fold<int>(0, (a, b) => a + b);

  /// The option text the caller voted for, when it is still
  /// served; null if never voted or post-minimization.
  String? get myVoteOption =>
      (myVote != null && myVote! >= 0 && myVote! < options.length)
      ? options[myVote!]
      : null;

  static const exactFields = {
    'id',
    'room',
    'rev',
    'question',
    'options',
    'counts',
    'myVote',
    'closed',
    'closesAt',
  };
  static const maxQuestionChars = 300;
  static const maxOptionChars = 80;
  static const minOptions = 2;
  static const maxOptions = 8;

  /// Exact-shape parse: exactly the contract fields and types,
  /// minimized and live forms mutually exclusive, `myVote`
  /// bounds-checked. Anything else fails closed.
  static BackendPoll parse(
    Object? raw, {
    String? expectedId,
    String? expectedRoom,
  }) {
    PollBackendUnavailable bad() =>
        const PollBackendUnavailable('Malformed poll response');
    if (raw is! Map) throw bad();
    final keys = raw.keys.map((k) => '$k').toSet();
    if (keys.length != raw.length ||
        keys.length != exactFields.length ||
        !keys.containsAll(exactFields)) {
      throw bad();
    }
    final id = raw['id'];
    final room = raw['room'];
    if (id is! String || !isPollUuidV4(id)) throw bad();
    if (room is! String || !isPollUuidV4(room)) throw bad();
    if (expectedId != null && id != expectedId) throw bad();
    if (expectedRoom != null && room != expectedRoom) throw bad();
    final rev = raw['rev'];
    if (rev is! int || rev < 0 || rev > 2147483647) throw bad();
    final closed = raw['closed'];
    if (closed is! bool) throw bad();
    final closesRaw = raw['closesAt'];
    DateTime? closesAt;
    if (closesRaw != null) {
      if (closesRaw is! String) throw bad();
      closesAt = parseStrictIso8601(closesRaw);
      if (closesAt == null) throw bad();
    }
    final optionsRaw = raw['options'];
    final countsRaw = raw['counts'];
    if (optionsRaw is! List || countsRaw is! List) throw bad();
    final questionRaw = raw['question'];
    final String? question;
    final options = <String>[];
    final counts = <int>[];
    if (questionRaw == null) {
      // Post-minimization retained stub: nothing else served.
      question = null;
      if (optionsRaw.isNotEmpty || countsRaw.isNotEmpty || !closed) {
        throw bad();
      }
    } else {
      if (questionRaw is! String ||
          questionRaw.trim() != questionRaw ||
          questionRaw.isEmpty ||
          questionRaw.runes.length > maxQuestionChars ||
          _hasUnsafeTextChars(questionRaw)) {
        throw bad();
      }
      question = questionRaw;
      if (optionsRaw.length < minOptions ||
          optionsRaw.length > maxOptions ||
          countsRaw.length != optionsRaw.length) {
        throw bad();
      }
      final seen = <String>{};
      for (final o in optionsRaw) {
        if (o is! String ||
            o.trim() != o ||
            o.isEmpty ||
            o.runes.length > maxOptionChars ||
            _hasUnsafeTextChars(o) ||
            !seen.add(o.toLowerCase())) {
          throw bad();
        }
        options.add(o);
      }
      for (final c in countsRaw) {
        if (c is! int || c < 0 || c > 2147483647) throw bad();
        counts.add(c);
      }
    }
    final myVote = raw['myVote'];
    if (myVote != null) {
      // Live: index into served options. Minimized: original
      // option count is gone, so bound by the 2–8 contract max.
      final bound = options.isNotEmpty ? options.length : maxOptions;
      if (myVote is! int || myVote < 0 || myVote >= bound) throw bad();
    }
    return BackendPoll(
      id: id,
      room: room,
      rev: rev,
      question: question,
      options: List.unmodifiable(options),
      counts: List.unmodifiable(counts),
      myVote: myVote as int?,
      closed: closed,
      closesAtUtc: closesAt,
    );
  }
}

/// Result of `poll_convert`: the meetup created from a closed
/// poll's winning option. Exact shape, no extra fields.
class BackendPollConversion {
  /// Meetup id.
  final String id;
  final String room;
  final String poll;
  final int option;
  final DateTime startsAtUtc;

  /// True when this identical convert was already applied
  /// (idempotent retry), not a second meetup.
  final bool duplicate;

  const BackendPollConversion({
    required this.id,
    required this.room,
    required this.poll,
    required this.option,
    required this.startsAtUtc,
    required this.duplicate,
  });

  static const exactFields = {
    'id',
    'room',
    'poll',
    'option',
    'startsAt',
    'duplicate',
  };

  /// Exact-shape parse with echo validation against the
  /// request: a result for another poll/option/instant is
  /// never adopted as ours. Anything else fails closed.
  static BackendPollConversion parse(
    Object? raw, {
    String? expectedPoll,
    String? expectedRoom,
    int? expectedOption,
    DateTime? expectedStartsAtUtc,
  }) {
    PollBackendUnavailable bad() =>
        const PollBackendUnavailable('Malformed poll convert response');
    if (raw is! Map) throw bad();
    final keys = raw.keys.map((k) => '$k').toSet();
    if (keys.length != raw.length ||
        keys.length != exactFields.length ||
        !keys.containsAll(exactFields)) {
      throw bad();
    }
    final id = raw['id'];
    final room = raw['room'];
    final poll = raw['poll'];
    if (id is! String || !isPollUuidV4(id)) throw bad();
    if (room is! String || !isPollUuidV4(room)) throw bad();
    if (poll is! String || !isPollUuidV4(poll)) throw bad();
    if (expectedPoll != null && poll != expectedPoll) throw bad();
    // MA62 (Muse 1): a convert result in another room than the
    // poll's known room is bad_response, never adopted. The
    // result shape carries `room`; callers pass the known poll
    // room in so the check does not trust the result alone.
    if (expectedRoom != null && room != expectedRoom) {
      throw const PollBackendUnavailable('bad_response');
    }
    final option = raw['option'];
    if (option is! int || option < 0 || option >= BackendPoll.maxOptions) {
      throw bad();
    }
    if (expectedOption != null && option != expectedOption) throw bad();
    final startsRaw = raw['startsAt'];
    if (startsRaw is! String) throw bad();
    final startsAt = parseStrictIso8601(startsRaw);
    if (startsAt == null) throw bad();
    if (expectedStartsAtUtc != null &&
        startsAt.millisecondsSinceEpoch !=
            expectedStartsAtUtc.toUtc().millisecondsSinceEpoch) {
      throw bad();
    }
    final duplicate = raw['duplicate'];
    if (duplicate is! bool) throw bad();
    return BackendPollConversion(
      id: id,
      room: room,
      poll: poll,
      option: option,
      startsAtUtc: startsAt,
      duplicate: duplicate,
    );
  }
}

class BackendPollRepository {
  final AddaRpcGateway gateway;
  final PollBackendFlags flags;
  final DateTime Function() clock;
  BackendPollRepository(
    this.gateway, {
    this.flags = const PollBackendFlags(),
    DateTime Function()? clock,
  }) : clock = clock ?? (() => DateTime.now().toUtc());

  void _requireEnabled() {
    if (!flags.effectiveBackendPolls) {
      throw const PollBackendUnavailable(pollBackendOffLabel);
    }
  }

  void _requirePollId(String pollId) {
    if (!isPollUuidV4(pollId)) {
      throw const PollBackendUnavailable('Invalid poll id');
    }
  }

  /// Idempotent read. `unavailable` from the server is
  /// indistinguishable by design and propagates unchanged.
  Future<BackendPoll> get(String pollId) async {
    _requireEnabled();
    _requirePollId(pollId);
    final raw = await gateway.call('poll_get', {'poll': pollId});
    return BackendPoll.parse(raw, expectedId: pollId);
  }

  /// Upsert the caller's vote; result carries the new
  /// `myVote`. Closed/minimized polls return `unavailable`.
  Future<BackendPoll> vote(String pollId, int option) async {
    _requireEnabled();
    _requirePollId(pollId);
    if (option < 0 || option >= BackendPoll.maxOptions) {
      throw const PollBackendUnavailable('Invalid poll option');
    }
    final raw = await gateway.call('poll_vote', {
      'poll': pollId,
      'option': option,
    });
    final poll = BackendPoll.parse(raw, expectedId: pollId);
    // The server echoes the caller's vote; a mismatch means
    // the response is not for this vote — fail closed rather
    // than render someone else's state as ours.
    if (poll.minimized || poll.myVote != option) {
      throw const PollBackendUnavailable('Malformed poll response');
    }
    return poll;
  }

  /// Idempotent on the client-minted [pollId] UUID: retrying
  /// the identical create returns the same poll; differing
  /// content under the same id is a server `id_conflict`.
  Future<BackendPoll> create({
    required String pollId,
    required String room,
    required int rev,
    required String question,
    required List<String> options,
    DateTime? closesAtUtc,
  }) async {
    _requireEnabled();
    _requirePollId(pollId);
    if (!isPollUuidV4(room)) {
      throw const PollBackendUnavailable('Invalid room id');
    }
    if (rev < 0) {
      throw const PollBackendUnavailable('Invalid roster revision');
    }
    final q = question.trim();
    if (q.isEmpty ||
        q.runes.length > BackendPoll.maxQuestionChars ||
        _hasUnsafeTextChars(q)) {
      throw const PollBackendUnavailable(
        'Poll question must be 1–300 characters',
      );
    }
    final opts = [for (final o in options) o.trim()];
    if (opts.length < BackendPoll.minOptions ||
        opts.length > BackendPoll.maxOptions ||
        opts.any(
          (o) =>
              o.isEmpty ||
              o.runes.length > BackendPoll.maxOptionChars ||
              _hasUnsafeTextChars(o),
        ) ||
        opts.map((o) => o.toLowerCase()).toSet().length != opts.length) {
      throw const PollBackendUnavailable(
        'Poll needs 2–8 unique options of at most 80 characters',
      );
    }
    int? closesAtMs;
    if (closesAtUtc != null) {
      final closes = closesAtUtc.toUtc();
      final now = clock();
      if (!closes.isAfter(now) ||
          closes.isAfter(now.add(const Duration(days: 90)))) {
        throw const PollBackendUnavailable(
          'Poll close time must be within 90 days',
        );
      }
      closesAtMs = closes.millisecondsSinceEpoch;
    }
    final raw = await gateway.call('poll_create', {
      'poll': pollId,
      'room': room,
      'rev': rev,
      'question': q,
      'options': opts,
      if (closesAtMs != null) 'closesAt': closesAtMs,
    });
    final poll = BackendPoll.parse(raw, expectedId: pollId, expectedRoom: room);
    // Echo validation: an idempotent replay of a *different*
    // poll under this id must not be adopted as ours.
    if (poll.rev != rev ||
        poll.closesAtUtc?.millisecondsSinceEpoch != closesAtMs ||
        poll.question != q ||
        poll.options.length != opts.length ||
        !List.generate(
          opts.length,
          (i) => poll.options[i] == opts[i],
        ).every((e) => e)) {
      throw const PollBackendUnavailable('Malformed poll response');
    }
    return poll;
  }

  /// Close a poll (creator/owner; anyone else gets the
  /// indistinguishable `unavailable`). Idempotent: closing an
  /// already-closed poll returns the same poll shape. A result
  /// that is not effectively closed is not a close result —
  /// fail closed rather than render it as closed.
  Future<BackendPoll> close(String pollId) async {
    _requireEnabled();
    _requirePollId(pollId);
    final raw = await gateway.call('poll_close', {'poll': pollId});
    final poll = BackendPoll.parse(raw, expectedId: pollId);
    if (!poll.isClosedAt(clock())) {
      throw const PollBackendUnavailable('Malformed poll response');
    }
    return poll;
  }

  /// Convert a closed, non-minimized poll's winning [option]
  /// into a meetup starting at [startsAtUtc] (future, ≤90
  /// days; sent as epoch-ms int). Idempotent per poll: an
  /// identical retry returns `duplicate:true` with the same
  /// meetup; a differing retry is a server `id_conflict` and
  /// propagates unchanged.
  Future<BackendPollConversion> convert(
    String pollId, {
    required int option,
    required DateTime startsAtUtc,
    String? expectedRoom,
  }) async {
    if (expectedRoom != null && !isPollUuidV4(expectedRoom)) {
      throw const PollBackendUnavailable('Invalid room id');
    }
    _requireEnabled();
    _requirePollId(pollId);
    if (option < 0 || option >= BackendPoll.maxOptions) {
      throw const PollBackendUnavailable('Invalid poll option');
    }
    // MA62: truncate (never round) to milliseconds — the wire
    // instant is epoch-ms / .sssZ, so sub-ms input must not
    // round up into a different instant on echo comparison.
    final starts = DateTime.fromMillisecondsSinceEpoch(
      startsAtUtc.toUtc().millisecondsSinceEpoch,
      isUtc: true,
    );
    final now = clock();
    if (!starts.isAfter(now) ||
        starts.isAfter(now.add(const Duration(days: 90)))) {
      throw const PollBackendUnavailable('Meetup start must be within 90 days');
    }
    final raw = await gateway.call('poll_convert', {
      'poll': pollId,
      'option': option,
      'startsAt': starts.millisecondsSinceEpoch,
    });
    return BackendPollConversion.parse(
      raw,
      expectedPoll: pollId,
      expectedRoom: expectedRoom,
      expectedOption: option,
      expectedStartsAtUtc: starts,
    );
  }
}
