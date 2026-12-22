import 'package:flutter/material.dart';

import 'spaces.dart';

/// MA11 Phase-3 unique-feature prototypes.
///
/// Roadmap source: ADDA_DEVELOPMENT_PLAN.md "Phase 3 — Adda's unique
/// features" (one-line intended experience + original gates per
/// feature). Where the roadmap gives no detail, these are conservative
/// local/synthetic interpretations, documented in MA11_INTEGRATION.md.
///
/// Honesty rules: every flag defaults OFF, every screen is labelled
/// Prototype with its backend status, and nothing here claims real
/// privacy, encryption, live media, or accurate translation.
enum Phase3Feature {
  doubleLock('Double Lock', 'CP07–08', 'Backend not available'),
  parallelChat('Parallel Chat', 'CP07–08', 'Backend not available'),
  soundTables('Sound Tables', 'G02', 'Backend not available'),
  parallelWatching('Parallel Watching', 'CP09–11', 'Backend not available'),
  ghostMessages('Ghost Messages', 'CP12–13', 'Backend not available'),
  friendshipMemory(
    'Friendship Memory Engine',
    'CP14–15',
    'Backend not available',
  ),
  liveTranslation('Live Translation', 'CP14–15', 'Backend not available'),
  friendshipVault('Friendship Vault', 'CP16–17', 'Backend not available'),
  bluffMeter('Bluff Meter', 'X03', 'Backend not available'),
  fairMeet('Fair Meet', 'G01', 'Local suggestion only');

  const Phase3Feature(this.title, this.gate, this.backendStatus);
  final String title;
  final String gate;
  final String backendStatus;
}

/// All Phase-3 flags default OFF. The hub entry point is shown only
/// when at least one flag is explicitly enabled (dev/preview builds).
class Phase3Flags {
  final bool doubleLock;
  final bool parallelChat;
  final bool soundTables;
  final bool parallelWatching;
  final bool ghostMessages;
  final bool friendshipMemory;
  final bool liveTranslation;
  final bool friendshipVault;
  final bool bluffMeter;
  final bool fairMeet;

  const Phase3Flags({
    this.doubleLock = false,
    this.parallelChat = false,
    this.soundTables = false,
    this.parallelWatching = false,
    this.ghostMessages = false,
    this.friendshipMemory = false,
    this.liveTranslation = false,
    this.friendshipVault = false,
    this.bluffMeter = false,
    this.fairMeet = false,
  });

  const Phase3Flags.allEnabled()
    : doubleLock = true,
      parallelChat = true,
      soundTables = true,
      parallelWatching = true,
      ghostMessages = true,
      friendshipMemory = true,
      liveTranslation = true,
      friendshipVault = true,
      bluffMeter = true,
      fairMeet = true;

  bool isEnabled(Phase3Feature f) => switch (f) {
    Phase3Feature.doubleLock => doubleLock,
    Phase3Feature.parallelChat => parallelChat,
    Phase3Feature.soundTables => soundTables,
    Phase3Feature.parallelWatching => parallelWatching,
    Phase3Feature.ghostMessages => ghostMessages,
    Phase3Feature.friendshipMemory => friendshipMemory,
    Phase3Feature.liveTranslation => liveTranslation,
    Phase3Feature.friendshipVault => friendshipVault,
    Phase3Feature.bluffMeter => bluffMeter,
    Phase3Feature.fairMeet => fairMeet,
  };

  int get enabledCount => Phase3Feature.values.where(isEnabled).length;
  bool get anyEnabled => enabledCount > 0;
}

// ---------------------------------------------------------------------------
// 2. Double Lock — mutually protected conversations, explicit opt-in.
// A second local gate for selected chats. This is NOT encryption and
// does not protect data if the device/account is compromised.
// ---------------------------------------------------------------------------
class DoubleLockController {
  DoubleLockController({this.maxAttempts = 3});
  final int maxAttempts;
  int? _pinHash;
  bool locked = true;
  bool mutualOptIn = false;
  int failedAttempts = 0;
  DateTime? lockoutUntil;

  bool get isSet => _pinHash != null;
  static int _hash(String pin) =>
      pin.codeUnits.fold(7, (a, c) => (a * 31 + c) & 0x7fffffff);

  void setPin(String pin, {required bool partnerOptedIn}) {
    if (pin.length < 4) throw ArgumentError('PIN must be 4+ digits');
    _pinHash = _hash(pin);
    mutualOptIn = partnerOptedIn;
    locked = true;
    failedAttempts = 0;
    lockoutUntil = null;
  }

  bool isLockedOut(DateTime now) =>
      lockoutUntil != null && now.isBefore(lockoutUntil!);

  /// Returns true only on correct PIN outside lockout. Biometric gate
  /// is an abstraction: [biometricPassed] is supplied by the platform
  /// layer in a real build; the prototype never fakes a biometric.
  bool unlock(String pin, DateTime now, {bool biometricPassed = false}) {
    if (!isSet || isLockedOut(now)) return false;
    if (_hash(pin) == _pinHash && biometricPassed) {
      locked = false;
      failedAttempts = 0;
      return true;
    }
    failedAttempts++;
    if (failedAttempts >= maxAttempts) {
      lockoutUntil = now.add(const Duration(minutes: 5));
      failedAttempts = 0;
    }
    return false;
  }

  void lock() => locked = true;
  static const honestyCopy =
      'Double Lock is a local gate only — it is not encryption and '
      'does not protect messages if this device is compromised.';
}

// ---------------------------------------------------------------------------
// 3. Parallel Chat — multiple conversation threads within a chat.
// ---------------------------------------------------------------------------
class ParallelLane {
  ParallelLane(this.id, this.title);
  final String id;
  final String title;
  final List<String> messages = [];
  int unread = 0;
}

class ParallelChatController {
  ParallelChatController() {
    lanes.add(ParallelLane('main', 'Main'));
    activeLaneId = 'main';
  }
  final List<ParallelLane> lanes = [];
  late String activeLaneId;

  ParallelLane get active => lanes.firstWhere((l) => l.id == activeLaneId);

  ParallelLane addLane(String title) {
    final lane = ParallelLane('lane-${lanes.length}', title);
    lanes.add(lane);
    return lane;
  }

  void switchLane(String id) {
    activeLaneId = id;
    active.unread = 0;
  }

  void post(String laneId, String text, {bool mine = true}) {
    final lane = lanes.firstWhere((l) => l.id == laneId);
    lane.messages.add(text);
    if (!mine && laneId != activeLaneId) lane.unread++;
  }

  /// Merge-back prototype: returns lane messages for the main thread
  /// and removes the lane. Server ordering is a backend requirement.
  List<String> mergeBack(String laneId) {
    if (laneId == 'main') return const [];
    final lane = lanes.firstWhere((l) => l.id == laneId);
    final out = List<String>.of(lane.messages);
    lanes.remove(lane);
    if (activeLaneId == laneId) activeLaneId = 'main';
    lanes.first.messages.addAll(out);
    return out;
  }
}

// ---------------------------------------------------------------------------
// 4. Ghost Messages — conditional/disappearing, defined expiry.
// ---------------------------------------------------------------------------
class GhostMessage {
  GhostMessage(this.text, {required this.sentAt, required this.ttl});
  final String text;
  final DateTime sentAt;
  final Duration ttl;
  DateTime get expiresAt => sentAt.add(ttl);
  bool isExpired(DateTime now) => !now.isBefore(expiresAt);
  String displayText(DateTime now) =>
      isExpired(now) ? 'Ghost message expired' : text;
  String countdownLabel(DateTime now) {
    final left = expiresAt.difference(now);
    if (left.isNegative) return 'expired';
    if (left.inHours >= 1) return '${left.inHours}h left';
    if (left.inMinutes >= 1) return '${left.inMinutes}m left';
    return '${left.inSeconds}s left';
  }

  static const honestyCopy =
      'Expiry removes this copy only. Screenshots, photos of the '
      'screen, and copies on other devices are not prevented.';
  static const ttlOptions = <Duration>[
    Duration(minutes: 5),
    Duration(hours: 1),
    Duration(hours: 24),
    Duration(days: 7),
  ];
}

// ---------------------------------------------------------------------------
// 5. Friendship Vault — protected shared memories, reviewed recovery.
// Removal of shared items needs both friends' consent (prototype).
// ---------------------------------------------------------------------------
class VaultItem {
  VaultItem(this.id, this.title, this.kind, {required this.addedBy});
  final String id;
  final String title;
  final String kind; // note / photo-placeholder / saved
  final String addedBy;
  final Set<String> removalConsents = {};
}

class FriendshipVault {
  FriendshipVault({required this.me, required this.friend});
  final String me;
  final String friend;
  final List<VaultItem> items = [];

  VaultItem add(String title, String kind, {String? by}) {
    final item = VaultItem('v${items.length}', title, kind, addedBy: by ?? me);
    items.add(item);
    return item;
  }

  /// Returns true when the item was actually removed (both consented).
  bool consentRemoval(String itemId, String who) {
    final item = items.firstWhere((i) => i.id == itemId);
    item.removalConsents.add(who);
    if (item.removalConsents.contains(me) &&
        item.removalConsents.contains(friend)) {
      items.remove(item);
      return true;
    }
    return false;
  }
}

// ---------------------------------------------------------------------------
// 6. Friendship Memory Engine — shared memories with consent.
// Rule-based only; no AI claim. Opt-in, with privacy controls.
// ---------------------------------------------------------------------------
class MemoryMoment {
  const MemoryMoment(this.title, this.date, {this.people = const []});
  final String title;
  final DateTime date;
  final List<String> people;
}

class MemoryEngine {
  MemoryEngine(this.moments);
  final List<MemoryMoment> moments;
  bool optedIn = false;
  bool shareWithFriend = false;

  List<MemoryMoment> onThisDay(DateTime day) {
    if (!optedIn) return const [];
    return moments
        .where((m) => m.date.month == day.month && m.date.day == day.day)
        .toList();
  }

  List<MemoryMoment> milestones() {
    if (!optedIn) return const [];
    final sorted = [...moments]..sort((a, b) => a.date.compareTo(b.date));
    return sorted;
  }

  static const honestyCopy =
      'Rule-based dates only — no AI analysis. Nothing is shared '
      'unless you turn sharing on.';
}

// ---------------------------------------------------------------------------
// 7. Sound Tables — shared social audio experience (no real audio).
// ---------------------------------------------------------------------------
class SoundTable {
  SoundTable({required this.hostId});
  final String hostId;
  final List<String> queue = [];
  String? nowPlaying;
  bool playing = false;

  bool get _isHostControl => true; // checked per-call below
  bool add(String track) {
    queue.add(track);
    nowPlaying ??= track;
    return true;
  }

  /// Host-only controls; returns false for non-hosts.
  bool skip(String who) {
    if (who != hostId || !_isHostControl) return false;
    if (queue.isNotEmpty) queue.removeAt(0);
    nowPlaying = queue.isEmpty ? null : queue.first;
    return true;
  }

  bool setPlaying(String who, bool value) {
    if (who != hostId) return false;
    playing = value;
    return true;
  }

  static const honestyCopy =
      'Prototype queue only — no real audio plays or syncs yet.';
}

// ---------------------------------------------------------------------------
// 8. Parallel Watching — watch together, synchronized playback state.
// ---------------------------------------------------------------------------
class WatchRoom {
  WatchRoom({required this.hostId});
  final String hostId;
  bool playing = false;
  Duration position = Duration.zero;
  int syncRevision = 0;

  bool setPlaying(String who, bool value, {Duration? at}) {
    if (who != hostId) return false;
    playing = value;
    if (at != null) position = at;
    syncRevision++;
    return true;
  }

  String get syncLabel =>
      '${playing ? 'Playing' : 'Paused'} at ${position.inMinutes}:'
      '${(position.inSeconds % 60).toString().padLeft(2, '0')} '
      '(sync rev $syncRevision)';
  static const honestyCopy =
      'Playback state prototype — no real video streams yet.';
}

// ---------------------------------------------------------------------------
// 9. Live Translation — Bangla and multilingual conversations.
// Synthetic dictionary only; original always visible.
// ---------------------------------------------------------------------------
class TranslationResult {
  const TranslationResult(this.original, this.translated, this.direction);
  final String original;
  final String translated;
  final String direction;
  static const label =
      'Prototype dictionary translation — may be inaccurate. '
      'Original text is always shown.';
}

class SyntheticTranslator {
  static const _bnToEn = <String, String>{
    'আসসালামু আলাইকুম': 'Peace be upon you',
    'কেমন আছো': 'How are you?',
    'ধন্যবাদ': 'Thank you',
    'আজ দেখা হবে': 'See you today',
    'ভালো আছি': 'I am well',
  };
  static const _enToBn = <String, String>{
    'how are you': 'কেমন আছো',
    'thank you': 'ধন্যবাদ',
    'see you today': 'আজ দেখা হবে',
    'i am well': 'ভালো আছি',
  };

  TranslationResult translate(String text, {required bool toEnglish}) {
    final key = text.trim().toLowerCase();
    final hit = toEnglish ? _bnToEn[text.trim()] : _enToBn[key];
    return TranslationResult(
      text,
      hit ?? '(no prototype translation — original kept)',
      toEnglish ? 'Bangla to English' : 'English to Bangla',
    );
  }
}

// ---------------------------------------------------------------------------
// 10. Bluff Meter — interactive social game, reveal and voting.
// Entertainment only; never a deception-detection claim.
// ---------------------------------------------------------------------------
class BluffRound {
  BluffRound(this.statement, {required this.isBluff});
  final String statement;
  final bool isBluff;
  final Map<String, bool> votes = {}; // voter -> guessed bluff?
  bool revealed = false;

  void vote(String voter, bool guessedBluff) {
    if (!revealed) votes[voter] = guessedBluff;
  }

  Map<String, int> reveal() {
    revealed = true;
    return {for (final e in votes.entries) e.key: e.value == isBluff ? 10 : 0};
  }

  static const honestyCopy =
      'A party game only — Bluff Meter cannot detect lying.';
}

// ---------------------------------------------------------------------------
// 11. Fair Meet — group planning and meetup coordination.
// ---------------------------------------------------------------------------
class FairMeetCandidate {
  const FairMeetCandidate(this.place, this.travelMinutes, this.startLabel);
  final String place;
  final Map<String, int> travelMinutes; // person -> minutes
  final String startLabel;

  int get spread {
    final v = travelMinutes.values.toList()..sort();
    return v.isEmpty ? 0 : v.last - v.first;
  }

  double get average => travelMinutes.isEmpty
      ? 0
      : travelMinutes.values.reduce((a, b) => a + b) / travelMinutes.length;

  /// 100 = perfectly even and short. Spread is penalised hardest so
  /// one person is not left with a much longer journey.
  int get fairnessScore =>
      (100 - spread * 1.5 - average * 0.5).round().clamp(0, 100);

  String get explanation =>
      'Average ${average.round()} min, longest–shortest spread '
      '$spread min. Lower spread ranks higher so nobody travels '
      'much further than the rest.';
}

List<FairMeetCandidate> rankFairMeet(List<FairMeetCandidate> candidates) {
  final sorted = [...candidates]
    ..sort((a, b) => b.fairnessScore.compareTo(a.fairnessScore));
  return sorted;
}

// ---------------------------------------------------------------------------
// UI — prototype hub + screens. All labelled, synthetic data only.
// ---------------------------------------------------------------------------
class PrototypeBanner extends StatelessWidget {
  const PrototypeBanner({super.key, required this.feature});
  final Phase3Feature feature;
  @override
  Widget build(BuildContext context) => Card(
    color: Theme.of(context).colorScheme.secondaryContainer,
    child: ListTile(
      leading: const Icon(Icons.science_outlined),
      title: Text('Prototype · ${feature.title}'),
      subtitle: Text(
        '${feature.backendStatus} · roadmap gate ${feature.gate} · '
        'synthetic data only',
      ),
    ),
  );
}

class Phase3HubScreen extends StatelessWidget {
  const Phase3HubScreen({super.key, this.flags = const Phase3Flags()});
  final Phase3Flags flags;

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Phase 3 prototypes')),
      body: !flags.anyEnabled
          ? const Center(
              child: Padding(
                padding: EdgeInsets.all(24),
                child: Text(
                  'Phase 3 prototypes are feature-flagged off in this '
                  'build. Enable a flag in a dev/preview build to '
                  'explore them. Nothing here is in the release path.',
                  textAlign: TextAlign.center,
                ),
              ),
            )
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                const Text(
                  'Prototype hub — synthetic data, backend not '
                  'available unless stated. No privacy, live-media, '
                  'encryption or translation-accuracy claims.',
                ),
                const SizedBox(height: 12),
                for (final f in Phase3Feature.values)
                  ListTile(
                    leading: Icon(
                      flags.isEnabled(f)
                          ? Icons.science_outlined
                          : Icons.lock_outline,
                    ),
                    title: Text(f.title),
                    subtitle: Text(
                      flags.isEnabled(f)
                          ? 'Prototype · ${f.backendStatus}'
                          : 'Feature-flagged off',
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: flags.isEnabled(f)
                        ? () => Navigator.push(
                            context,
                            MaterialPageRoute<void>(
                              builder: (_) => phase3ScreenFor(f),
                            ),
                          )
                        : null,
                  ),
              ],
            ),
    );
  }
}

Widget phase3ScreenFor(Phase3Feature f) => switch (f) {
  Phase3Feature.doubleLock => const DoubleLockScreen(),
  Phase3Feature.parallelChat => const ParallelChatScreen(),
  Phase3Feature.soundTables => const SoundTableScreen(),
  Phase3Feature.parallelWatching => const WatchRoomScreen(),
  Phase3Feature.ghostMessages => const GhostMessageScreen(),
  Phase3Feature.friendshipMemory => const MemoryEngineScreen(),
  Phase3Feature.liveTranslation => const LiveTranslationScreen(),
  Phase3Feature.friendshipVault => const FriendshipVaultScreen(),
  Phase3Feature.bluffMeter => const BluffMeterScreen(),
  Phase3Feature.fairMeet => const FairMeetScreen(),
};

class _ProtoScaffold extends StatelessWidget {
  const _ProtoScaffold(this.feature, this.children);
  final Phase3Feature feature;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(feature.title)),
    body: ListView(
      padding: const EdgeInsets.all(16),
      children: [
        PrototypeBanner(feature: feature),
        const SizedBox(height: 12),
        ...children,
      ],
    ),
  );
}

class DoubleLockScreen extends StatefulWidget {
  const DoubleLockScreen({super.key});
  @override
  State<DoubleLockScreen> createState() => _DoubleLockState();
}

class _DoubleLockState extends State<DoubleLockScreen> {
  final c = DoubleLockController();
  final pin = TextEditingController();
  String status = 'No PIN set for this chat yet.';
  @override
  Widget build(BuildContext context) =>
      _ProtoScaffold(Phase3Feature.doubleLock, [
        const Text(DoubleLockController.honestyCopy),
        const SizedBox(height: 12),
        TextField(
          controller: pin,
          obscureText: true,
          keyboardType: TextInputType.number,
          decoration: const InputDecoration(
            labelText: 'Second PIN (4+ digits)',
          ),
        ),
        const SizedBox(height: 12),
        FilledButton(
          onPressed: () => setState(() {
            try {
              c.setPin(pin.text, partnerOptedIn: true);
              status = 'Double Lock set (mutual opt-in recorded). Chat locked.';
            } on ArgumentError catch (e) {
              status = e.message;
            }
          }),
          child: const Text('Set Double Lock'),
        ),
        OutlinedButton(
          onPressed: () => setState(() {
            // Prototype: biometric step is simulated by an explicit
            // confirmation in a real build; here PIN alone is shown as
            // insufficient so no biometric success is faked.
            final ok = c.unlock(pin.text, DateTime.now());
            status = ok
                ? 'Unlocked.'
                : 'Not unlocked — PIN + platform biometric step required '
                      '(biometric not available in prototype).';
          }),
          child: const Text('Try unlock'),
        ),
        const SizedBox(height: 12),
        Text(status),
        Text(c.locked ? 'State: locked' : 'State: unlocked'),
      ]);
}

class ParallelChatScreen extends StatefulWidget {
  const ParallelChatScreen({super.key});
  @override
  State<ParallelChatScreen> createState() => _ParallelChatState();
}

class _ParallelChatState extends State<ParallelChatScreen> {
  final c = ParallelChatController();
  @override
  void initState() {
    super.initState();
    final trip = c.addLane('Trip planning');
    c.post(trip.id, 'Train or bus?', mine: false);
    c.post('main', 'Assalamu alaikum everyone');
  }

  @override
  Widget build(BuildContext context) => _ProtoScaffold(
    Phase3Feature.parallelChat,
    [
      Wrap(
        spacing: 8,
        children: [
          for (final lane in c.lanes)
            ChoiceChip(
              label: Text(
                lane.unread > 0 ? '${lane.title} (${lane.unread})' : lane.title,
              ),
              selected: c.activeLaneId == lane.id,
              onSelected: (_) => setState(() => c.switchLane(lane.id)),
            ),
          ActionChip(
            label: const Text('+ Lane'),
            onPressed: () => setState(() => c.addLane('New topic')),
          ),
        ],
      ),
      const SizedBox(height: 12),
      for (final m in c.active.messages) ListTile(title: Text(m)),
      if (c.activeLaneId != 'main')
        OutlinedButton(
          onPressed: () => setState(() => c.mergeBack(c.activeLaneId)),
          child: const Text('Merge lane back to Main (prototype)'),
        ),
    ],
  );
}

class GhostMessageScreen extends StatefulWidget {
  const GhostMessageScreen({super.key});
  @override
  State<GhostMessageScreen> createState() => _GhostState();
}

class _GhostState extends State<GhostMessageScreen> {
  Duration ttl = GhostMessage.ttlOptions[1];
  late GhostMessage msg = GhostMessage(
    'Meet at the usual place',
    sentAt: DateTime.now(),
    ttl: ttl,
  );
  @override
  Widget build(BuildContext context) {
    final now = DateTime.now();
    return _ProtoScaffold(Phase3Feature.ghostMessages, [
      const Text(GhostMessage.honestyCopy),
      const SizedBox(height: 12),
      Wrap(
        spacing: 8,
        children: [
          for (final t in GhostMessage.ttlOptions)
            ChoiceChip(
              label: Text(
                t.inDays >= 1
                    ? '${t.inDays}d'
                    : t.inHours >= 1
                    ? '${t.inHours}h'
                    : '${t.inMinutes}m',
              ),
              selected: ttl == t,
              onSelected: (_) => setState(() {
                ttl = t;
                msg = GhostMessage(msg.text, sentAt: DateTime.now(), ttl: t);
              }),
            ),
        ],
      ),
      const SizedBox(height: 12),
      ListTile(
        leading: const Icon(Icons.timer_outlined),
        title: Text(msg.displayText(now)),
        subtitle: Text('Expires: ${msg.countdownLabel(now)}'),
      ),
      OutlinedButton(
        onPressed: () => setState(
          () =>
              msg = GhostMessage(msg.text, sentAt: now.subtract(ttl), ttl: ttl),
        ),
        child: const Text('Simulate expiry'),
      ),
    ]);
  }
}

class FriendshipVaultScreen extends StatefulWidget {
  const FriendshipVaultScreen({super.key});
  @override
  State<FriendshipVaultScreen> createState() => _VaultState();
}

class _VaultState extends State<FriendshipVaultScreen> {
  final vault = FriendshipVault(me: 'You', friend: 'Nila');
  String status = 'Shared items need both friends to agree to removal.';
  @override
  void initState() {
    super.initState();
    vault.add('Cox\'s Bazar trip note', 'note');
    vault.add('Photo placeholder — adda at Dhanmondi', 'photo-placeholder');
  }

  @override
  Widget build(BuildContext context) =>
      _ProtoScaffold(Phase3Feature.friendshipVault, [
        Text(status),
        const SizedBox(height: 8),
        for (final item in vault.items)
          ListTile(
            leading: const Icon(Icons.lock_outline),
            title: Text(item.title),
            subtitle: Text(
              '${item.kind} · added by ${item.addedBy} · removal '
              'consents: ${item.removalConsents.length}/2',
            ),
            trailing: TextButton(
              onPressed: () => setState(() {
                final removed = vault.consentRemoval(item.id, 'You');
                status = removed
                    ? 'Removed with both consents.'
                    : 'Your consent recorded — waiting for Nila.';
              }),
              child: const Text('Remove'),
            ),
          ),
        OutlinedButton(
          onPressed: () => setState(() => vault.add('New shared note', 'note')),
          child: const Text('Add note'),
        ),
        const Text(
          'Prototype only — vault contents are not encrypted or '
          'backed up yet; reviewed recovery is a backend requirement.',
        ),
      ]);
}

class MemoryEngineScreen extends StatefulWidget {
  const MemoryEngineScreen({super.key});
  @override
  State<MemoryEngineScreen> createState() => _MemoryState();
}

class _MemoryState extends State<MemoryEngineScreen> {
  final engine = MemoryEngine([
    MemoryMoment('First adda together', DateTime(2024, 12, 22)),
    MemoryMoment('Eid adda at home', DateTime(2025, 3, 31)),
    MemoryMoment('River trip', DateTime(2025, 12, 22)),
  ]);
  @override
  Widget build(BuildContext context) {
    final today = DateTime(2026, 12, 22);
    return _ProtoScaffold(Phase3Feature.friendshipMemory, [
      const Text(MemoryEngine.honestyCopy),
      SwitchListTile(
        title: const Text('Opt in to memories'),
        value: engine.optedIn,
        onChanged: (v) => setState(() => engine.optedIn = v),
      ),
      SwitchListTile(
        title: const Text('Share memories with friend'),
        value: engine.shareWithFriend,
        onChanged: engine.optedIn
            ? (v) => setState(() => engine.shareWithFriend = v)
            : null,
      ),
      const Text('On this day', style: TextStyle(fontWeight: FontWeight.w800)),
      if (!engine.optedIn) const Text('Turn opt-in on to see memories.'),
      for (final m in engine.onThisDay(today))
        ListTile(
          leading: const Icon(Icons.auto_awesome_outlined),
          title: Text(m.title),
          subtitle: Text('${m.date.year}'),
        ),
    ]);
  }
}

class SoundTableScreen extends StatefulWidget {
  const SoundTableScreen({super.key});
  @override
  State<SoundTableScreen> createState() => _SoundState();
}

class _SoundState extends State<SoundTableScreen> {
  final table = SoundTable(hostId: 'You');
  @override
  void initState() {
    super.initState();
    table.add('Synthetic track A');
    table.add('Synthetic track B');
  }

  @override
  Widget build(BuildContext context) =>
      _ProtoScaffold(Phase3Feature.soundTables, [
        const Text(SoundTable.honestyCopy),
        ListTile(
          leading: Icon(table.playing ? Icons.pause : Icons.play_arrow),
          title: Text(table.nowPlaying ?? 'Queue empty'),
          subtitle: Text('Host: You · queue ${table.queue.length}'),
        ),
        Row(
          children: [
            FilledButton(
              onPressed: () =>
                  setState(() => table.setPlaying('You', !table.playing)),
              child: Text(table.playing ? 'Pause (host)' : 'Play (host)'),
            ),
            const SizedBox(width: 8),
            OutlinedButton(
              onPressed: () => setState(() => table.skip('You')),
              child: const Text('Skip (host)'),
            ),
          ],
        ),
        for (final t in table.queue) ListTile(title: Text(t)),
      ]);
}

class WatchRoomScreen extends StatefulWidget {
  const WatchRoomScreen({super.key});
  @override
  State<WatchRoomScreen> createState() => _WatchState();
}

class _WatchState extends State<WatchRoomScreen> {
  final room = WatchRoom(hostId: 'You');
  @override
  Widget build(BuildContext context) => _ProtoScaffold(
    Phase3Feature.parallelWatching,
    [
      const Text(WatchRoom.honestyCopy),
      AspectRatio(
        aspectRatio: 16 / 9,
        child: Card(
          child: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                const Icon(Icons.movie_outlined, size: 40),
                Text(room.syncLabel),
              ],
            ),
          ),
        ),
      ),
      FilledButton(
        onPressed: () => setState(
          () => room.setPlaying(
            'You',
            !room.playing,
            at: room.position + const Duration(minutes: 12),
          ),
        ),
        child: Text(room.playing ? 'Pause for everyone' : 'Play for everyone'),
      ),
      const ListTile(
        leading: Icon(Icons.chat_bubble_outline),
        title: Text('Watch chat (prototype)'),
        subtitle: Text('Nila: this part is great'),
      ),
    ],
  );
}

class LiveTranslationScreen extends StatefulWidget {
  const LiveTranslationScreen({super.key});
  @override
  State<LiveTranslationScreen> createState() => _TranslationState();
}

class _TranslationState extends State<LiveTranslationScreen> {
  bool toEnglish = true;
  final input = TextEditingController(text: 'কেমন আছো');
  TranslationResult? result;
  @override
  Widget build(BuildContext context) =>
      _ProtoScaffold(Phase3Feature.liveTranslation, [
        const Text(TranslationResult.label),
        const SizedBox(height: 12),
        SegmentedButton<bool>(
          segments: const [
            ButtonSegment(value: true, label: Text('Bangla to English')),
            ButtonSegment(value: false, label: Text('English to Bangla')),
          ],
          selected: {toEnglish},
          onSelectionChanged: (s) => setState(() => toEnglish = s.first),
        ),
        TextField(
          controller: input,
          decoration: const InputDecoration(labelText: 'Message'),
        ),
        const SizedBox(height: 12),
        FilledButton(
          onPressed: () => setState(
            () => result = SyntheticTranslator().translate(
              input.text,
              toEnglish: toEnglish,
            ),
          ),
          child: const Text('Translate (prototype)'),
        ),
        if (result != null) ...[
          const SizedBox(height: 12),
          Text('Original: ${result!.original}'),
          Text('Translation: ${result!.translated}'),
        ],
      ]);
}

class BluffMeterScreen extends StatefulWidget {
  const BluffMeterScreen({super.key});
  @override
  State<BluffMeterScreen> createState() => _BluffState();
}

class _BluffState extends State<BluffMeterScreen> {
  final round = BluffRound('I once ate 12 fuchka in one minute', isBluff: true);
  Map<String, int>? scores;
  @override
  Widget build(BuildContext context) =>
      _ProtoScaffold(Phase3Feature.bluffMeter, [
        const Text(BluffRound.honestyCopy),
        const SizedBox(height: 12),
        Text(
          '"${round.statement}"',
          style: Theme.of(context).textTheme.titleMedium,
        ),
        const SizedBox(height: 12),
        Row(
          children: [
            FilledButton(
              onPressed: () => setState(() => round.vote('You', false)),
              child: const Text('Truth'),
            ),
            const SizedBox(width: 8),
            FilledButton.tonal(
              onPressed: () => setState(() => round.vote('You', true)),
              child: const Text('Bluff'),
            ),
            const SizedBox(width: 8),
            OutlinedButton(
              onPressed: () => setState(() => scores = round.reveal()),
              child: const Text('Reveal'),
            ),
          ],
        ),
        if (scores != null)
          Text(
            'It was a ${round.isBluff ? 'bluff' : 'truth'}! '
            'Your score: ${scores!['You'] ?? 0}',
          ),
      ]);
}

class FairMeetScreen extends StatelessWidget {
  const FairMeetScreen({super.key});

  static final candidates = rankFairMeet(const [
    FairMeetCandidate('Dhanmondi Lake', {
      'You': 18,
      'Nila': 22,
      'Arif': 26,
    }, 'Fri 4:00 PM'),
    FairMeetCandidate('Uttara', {
      'You': 55,
      'Nila': 15,
      'Arif': 20,
    }, 'Fri 4:00 PM'),
    FairMeetCandidate('Banani', {
      'You': 35,
      'Nila': 30,
      'Arif': 28,
    }, 'Sat 11:00 AM'),
  ]);

  @override
  Widget build(BuildContext context) => _ProtoScaffold(Phase3Feature.fairMeet, [
    const Text(
      'Synthetic travel times. Fairness favours an even journey '
      'for everyone over the shortest average.',
    ),
    const SizedBox(height: 12),
    for (final c in candidates)
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  CircleAvatar(child: Text('${c.fairnessScore}')),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      '${c.place} · ${c.startLabel}',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 8),
              Text(c.explanation),
              Align(
                alignment: Alignment.centerRight,
                child: TextButton(
                  onPressed: () {
                    final controller = SpacesController(
                      me: 'you',
                      names: const {
                        'you': 'You',
                        'nila': 'Nila',
                        'arif': 'Arif',
                      },
                    );
                    Navigator.push(
                      context,
                      MaterialPageRoute<void>(
                        builder: (_) => CreateMeetupScreen(
                          controller: controller,
                          initialTitle: 'Fair Meet adda',
                          initialPlace: c.place,
                        ),
                      ),
                    );
                  },
                  child: const Text('Plan meetup'),
                ),
              ),
            ],
          ),
        ),
      ),
  ]);
}
