import 'dart:async';

import 'package:flutter/material.dart';

import 'chrome_l10n.dart';
import 'core/l10n.dart';
import 'core/performance.dart';
import 'network_ui.dart';

/// B03/B04 call screens: signalling only.
///
/// There is no WebRTC, audio or video media in this build, the
/// camera is always off, and video calls require explicit consent
/// (default answer: No) before an invite is sent or accepted.
///
/// Network Lab polls for incoming signals. The local Live demo is synthetic.
// MA82: byte-identical to chrome_l10n callFullHonestyLabel —
// signalling-only, no media, no TURN, encryption not active,
// camera/microphone off by default, explicit camera consent.
const callSignallingLabel =
    'Signalling only — no audio/video media and no TURN in '
    'this build. Call encryption is not active. '
    'Camera and microphone are off by default; '
    'camera needs your explicit consent.';
const callSignallingLabelBn =
    'শুধু সিগন্যালিং — এই বিল্ডে অডিও/ভিডিও মিডিয়া ও TURN নেই। '
    'কল এনক্রিপশন সক্রিয় নয়। '
    'ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ; '
    'ক্যামেরার জন্য আপনার স্পষ্ট সম্মতি লাগবে।';

/// Start an outgoing call. Video first asks for explicit camera
/// consent; declining (or dismissing) places no call at all.
Future<void> startOutgoingCall(
  BuildContext context, {
  required NetworkUiController controller,
  required String calleeId,
  required String calleeName,
  required bool video,
  Widget? avatar,
}) async {
  if (video) {
    final consent =
        await showDialog<bool>(
          context: context,
          builder: (d) => AlertDialog(
            scrollable: true,
            title: Text(
              chrome(context, 'Start a video call?', 'ভিডিও কল শুরু করবেন?'),
            ),
            content: Text(
              chrome(
                context,
                'Your camera and microphone stay off in this build — '
                    'this only sends a video-call signal. No TURN or '
                    'call encryption is active. Allow video signalling?',
                'এই বিল্ডে আপনার ক্যামেরা ও মাইক্রোফোন বন্ধ থাকে — এটি '
                    'শুধু ভিডিও-কল সংকেত পাঠায়। TURN বা কল এনক্রিপশন '
                    'সক্রিয় নয়। ভিডিও সিগন্যালিং অনুমোদন করবেন?',
              ),
            ),
            actions: [
              TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                autofocus: true,
                onPressed: () => Navigator.pop(d, false),
                child: Text(chrome(context, 'No', 'না')),
              ),
              FilledButton(
                style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: () => Navigator.pop(d, true),
                child: Text(
                  chrome(
                    context,
                    'Yes, signal video',
                    'হ্যাঁ, ভিডিও সংকেত পাঠান',
                  ),
                ),
              ),
            ],
          ),
        ) ??
        false;
    if (!consent || !context.mounted) return;
  }
  await Navigator.push(
    context,
    MaterialPageRoute<void>(
      builder: (_) => OutgoingCallScreen(
        controller: controller,
        calleeId: calleeId,
        calleeName: calleeName,
        video: video,
        avatar: avatar,
      ),
    ),
  );
}

class _CallLayout extends StatelessWidget {
  final String name;
  final String status;
  final bool video;
  final Widget? avatar;
  final List<Widget> actions;
  final Widget? extra;
  const _CallLayout({
    required this.name,
    required this.status,
    required this.video,
    required this.actions,
    this.avatar,
    this.extra,
  });

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 32, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // MA75: decorative avatar/initial; the name below
              // is the single announcement.
              Center(
                child: ExcludeSemantics(
                  child:
                      avatar ??
                      CircleAvatar(
                        radius: 52,
                        backgroundColor: colors.primaryContainer,
                        child: Text(
                          name.isEmpty ? '?' : name.characters.first,
                          style: TextStyle(
                            fontSize: 40,
                            fontWeight: FontWeight.bold,
                            color: colors.onPrimaryContainer,
                          ),
                        ),
                      ),
                ),
              ),
              const SizedBox(height: 20),
              Text(
                name.isEmpty
                    ? chrome(context, 'Unknown caller', 'অজানা কলার')
                    : name,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 28,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 8),
              // MA75: announce ringing -> accepted/ended/error
              // transitions without moving TalkBack focus.
              Semantics(
                container: true,
                liveRegion: true,
                label: status,
                child: ExcludeSemantics(
                  child: Text(
                    status,
                    textAlign: TextAlign.center,
                    style: TextStyle(color: colors.onSurfaceVariant),
                  ),
                ),
              ),
              if (video) ...[
                const SizedBox(height: 12),
                Center(
                  child: ConstrainedBox(
                    constraints: BoxConstraints(
                      maxWidth: MediaQuery.sizeOf(context).width - 48,
                    ),
                    child: Chip(
                      avatar: const Icon(Icons.videocam_off_outlined, size: 18),
                      label: Text(
                        chrome(
                          context,
                          'Video call · camera off',
                          'ভিডিও কল · ক্যামেরা বন্ধ',
                        ),
                        // MA75: wrap at 2.5x instead of truncating
                        // the honest camera-off copy.
                        textAlign: TextAlign.center,
                      ),
                    ),
                  ),
                ),
              ],
              if (extra != null) ...[const SizedBox(height: 16), extra!],
              const SizedBox(height: 32),
              Wrap(
                alignment: WrapAlignment.center,
                spacing: 16,
                runSpacing: 12,
                children: actions,
              ),
              const SizedBox(height: 32),
              Text(
                callFullHonestyLabel(
                  bangla: context.appLanguage.usesBanglaChrome,
                ),
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 13),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

Widget _roundAction({
  required IconData icon,
  required String label,
  required Color background,
  required VoidCallback? onPressed,
}) => Column(
  mainAxisSize: MainAxisSize.min,
  children: [
    FilledButton(
      style: FilledButton.styleFrom(
        backgroundColor: background,
        foregroundColor: Colors.white,
        shape: const CircleBorder(),
        padding: const EdgeInsets.all(20),
        minimumSize: const Size.square(68),
      ),
      onPressed: onPressed,
      child: Icon(icon, size: 28, semanticLabel: label),
    ),
    const SizedBox(height: 6),
    // MA53: long Bangla labels at large text scale must wrap
    // inside the Wrap item, not overflow the screen.
    ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 140),
      child: ExcludeSemantics(child: Text(label, textAlign: TextAlign.center)),
    ),
  ],
);

String _statusText(
  CallView? view, {
  required bool outgoing,
  bool bangla = false,
}) {
  String pick(String en, String bn) => chromeFor(bangla, en, bn);
  if (view == null) {
    return outgoing
        ? pick('Calling…', 'কল করা হচ্ছে…')
        : pick('Incoming call', 'আগত কল');
  }
  return switch (view.state) {
    'inviting' => pick('Calling…', 'কল করা হচ্ছে…'),
    'ringing' =>
      outgoing
          ? pick('Ringing…', 'রিং হচ্ছে…')
          : pick('Incoming call', 'আগত কল'),
    'accepted' => pick(
      'Connected (signalling only — no audio or video is flowing)',
      'সংযুক্ত (শুধু সিগন্যালিং — কোনো অডিও বা ভিডিও যাচ্ছে না)',
    ),
    'ended' => switch (view.endReason) {
      'declined' => pick('Call declined', 'কল প্রত্যাখ্যান করা হয়েছে'),
      'busy' => pick(
        'Busy — they are on another call',
        'ব্যস্ত — তিনি অন্য কলে আছেন',
      ),
      'timeout' => pick('No answer (timed out)', 'উত্তর নেই (সময় শেষ)'),
      'cancelled' => pick('Call cancelled', 'কল বাতিল করা হয়েছে'),
      _ => pick('Call ended', 'কল শেষ হয়েছে'),
    },
    // MA53: never render a raw server state string.
    _ => pick('Call update…', 'কলের অবস্থা হালনাগাদ হচ্ছে…'),
  };
}

/// MA52: whether a polled call view differs observably from
/// the one already shown, so unchanged polls skip setState.
bool _callChanged(CallView? a, CallView? b) =>
    a?.id != b?.id || a?.state != b?.state || a?.endReason != b?.endReason;

class OutgoingCallScreen extends StatefulWidget {
  final NetworkUiController controller;
  final String calleeId;
  final String calleeName;
  final bool video;
  final Widget? avatar;
  const OutgoingCallScreen({
    super.key,
    required this.controller,
    required this.calleeId,
    required this.calleeName,
    this.video = false,
    this.avatar,
  });

  @override
  State<OutgoingCallScreen> createState() => _OutgoingCallScreenState();
}

class _OutgoingCallScreenState extends State<OutgoingCallScreen> {
  CallView? _view;
  Timer? _poll;
  bool _polling = false;
  bool _endedLocally = false;

  @override
  void initState() {
    super.initState();
    if (!widget.controller.isLocal) _invite();
  }

  Future<void> _invite() async {
    final controller = widget.controller;
    final view = await controller.inviteCall(
      widget.calleeId,
      video: widget.video,
    );
    if (!mounted || _endedLocally) {
      if (view != null && !view.ended) await controller.hangupCall(view.id);
      return;
    }
    setState(() => _view = view);
    if (view != null && !view.ended) {
      _poll = Timer.periodic(callStatePollInterval, (_) async {
        // MA52: never overlap polls; skip unchanged rebuilds.
        if (_polling) return;
        _polling = true;
        try {
          final next = await widget.controller.fetchCallState(view.id);
          if (!mounted || next == null || (_view?.ended ?? false)) return;
          if (_view?.state == 'accepted' && next.state == 'ringing') return;
          if (_callChanged(_view, next)) setState(() => _view = next);
          if (next.ended) _poll?.cancel();
        } finally {
          _polling = false;
        }
      });
    }
  }

  Future<void> _hangup() async {
    _poll?.cancel();
    final view = _view;
    if (view != null && !view.ended) {
      final next = await widget.controller.hangupCall(view.id);
      if (!mounted) return;
      setState(() => _view = next ?? view);
    } else {
      setState(() => _endedLocally = true);
    }
  }

  @override
  void dispose() {
    _poll?.cancel();
    final view = _view;
    if (view != null && !view.ended) {
      unawaited(widget.controller.hangupCall(view.id));
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bangla = context.appLanguage.usesBanglaChrome;
    final local = widget.controller.isLocal;
    final ended = _endedLocally || (_view?.ended ?? false);
    final failed = !local && _view == null && widget.controller.error != null;
    return _CallLayout(
      name: widget.calleeName,
      video: widget.video,
      avatar: widget.avatar,
      status: local
          ? _endedLocally
                ? chrome(
                    context,
                    'Call ended (local preview)',
                    'কল শেষ হয়েছে (লোকাল প্রিভিউ)',
                  )
                : chrome(
                    context,
                    'Outgoing ${widget.video ? 'video ' : ''}call '
                        '(local preview — no call was placed)',
                    'বহির্গামী ${widget.video ? 'ভিডিও ' : ''}কল '
                        '(লোকাল প্রিভিউ — কোনো কল করা হয়নি)',
                  )
          : failed
          ? widget.controller.displayError(bangla: bangla) ??
                widget.controller.error!
          : _statusText(_view, outgoing: true, bangla: bangla),
      actions: [
        if (!ended && !failed)
          _roundAction(
            icon: Icons.call_end,
            label: _view?.state == 'accepted'
                ? chrome(context, 'End call', 'কল শেষ করুন')
                : chrome(context, 'Cancel call', 'কল বাতিল করুন'),
            background: const Color(0xffc62828),
            onPressed: _hangup,
          )
        else
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(context),
            child: Text(chrome(context, 'Close', 'বন্ধ করুন')),
          ),
      ],
    );
  }
}

enum _LocalCallStatus {
  accepted,
  declined,
  ended;

  String labelFor({required bool bangla}) => switch (this) {
    _LocalCallStatus.accepted => chromeFor(
      bangla,
      'Accepted (synthetic demo — no media is flowing)',
      'গৃহীত (কৃত্রিম ডেমো — কোনো মিডিয়া যাচ্ছে না)',
    ),
    _LocalCallStatus.declined => chromeFor(
      bangla,
      'Declined (synthetic demo)',
      'প্রত্যাখ্যাত (কৃত্রিম ডেমো)',
    ),
    _LocalCallStatus.ended => chromeFor(
      bangla,
      'Call ended (synthetic demo)',
      'কল শেষ হয়েছে (কৃত্রিম ডেমো)',
    ),
  };
}

class IncomingCallScreen extends StatefulWidget {
  final NetworkUiController controller;

  /// Server call id in Network Lab, null in the synthetic demo.
  final String? callId;
  final String callerName;
  final bool video;
  final bool synthetic;
  final Widget? avatar;
  const IncomingCallScreen({
    super.key,
    required this.controller,
    required this.callerName,
    this.callId,
    this.video = false,
    this.synthetic = false,
    this.avatar,
  });

  @override
  State<IncomingCallScreen> createState() => _IncomingCallScreenState();
}

class _IncomingCallScreenState extends State<IncomingCallScreen> {
  bool _cameraConsent = false;
  CallView? _view;
  Timer? _poll;
  bool _polling = false;
  // MA82: retain the local outcome, not a finished sentence,
  // so a language switch re-renders it at display time
  // (MA61 pattern; was capture-time chrome()).
  _LocalCallStatus? _localStatus;

  bool _acceptedLocally = false;

  bool get _synthetic => widget.synthetic || widget.controller.isLocal;

  @override
  void initState() {
    super.initState();
    final id = widget.callId;
    if (!_synthetic && id != null) {
      _poll = Timer.periodic(callStatePollInterval, (_) async {
        if (_polling) return;
        _polling = true;
        try {
          final next = await widget.controller.fetchCallState(id);
          if (!mounted || next == null || (_view?.ended ?? false)) return;
          if (_view?.state == 'accepted' && next.state == 'ringing') return;
          if (_callChanged(_view, next)) setState(() => _view = next);
          if (next.ended) _poll?.cancel();
        } finally {
          _polling = false;
        }
      });
    }
  }

  Future<void> _accept() async {
    if (_synthetic || widget.callId == null) {
      _acceptedLocally = true;
      setState(() => _localStatus = _LocalCallStatus.accepted);
      return;
    }
    final view = await widget.controller.acceptCall(
      widget.callId!,
      cameraConsent: widget.video && _cameraConsent,
    );
    if (!mounted) return;
    if (view != null && !(_view?.ended ?? false)) {
      setState(() => _view = view);
    }
  }

  Future<void> _decline() async {
    _acceptedLocally = false;
    _poll?.cancel();
    if (_synthetic || widget.callId == null) {
      setState(() => _localStatus = _LocalCallStatus.declined);
      return;
    }
    final view = await widget.controller.declineCall(widget.callId!);
    if (!mounted) return;
    setState(() => _view = view);
  }

  Future<void> _hangup() async {
    _acceptedLocally = false;
    _poll?.cancel();
    if (_synthetic || widget.callId == null) {
      setState(() => _localStatus = _LocalCallStatus.ended);
      return;
    }
    final view = await widget.controller.hangupCall(widget.callId!);
    if (!mounted) return;
    setState(() => _view = view);
  }

  @override
  void dispose() {
    _poll?.cancel();
    final view = _view;
    if (view != null && !view.ended) {
      unawaited(widget.controller.hangupCall(view.id));
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final bangla = context.appLanguage.usesBanglaChrome;
    final accepted = _view?.state == 'accepted' || _acceptedLocally;
    final ended =
        (_view?.ended ?? false) || (_localStatus != null && !accepted);
    final canAccept = !widget.video || _cameraConsent;
    return _CallLayout(
      name: widget.callerName,
      video: widget.video,
      avatar: widget.avatar,
      status:
          _localStatus?.labelFor(bangla: bangla) ??
          (_view != null
              ? _statusText(_view, outgoing: false, bangla: bangla)
              : chrome(
                  context,
                  'Incoming ${widget.video ? 'video ' : ''}call'
                      '${widget.synthetic ? ' (synthetic demo)' : ''}',
                  'আগত ${widget.video ? 'ভিডিও ' : ''}কল'
                      '${widget.synthetic ? ' (কৃত্রিম ডেমো)' : ''}',
                )),
      extra: widget.video && !accepted && !ended
          ? CheckboxListTile(
              value: _cameraConsent,
              onChanged: (v) => setState(() => _cameraConsent = v ?? false),
              title: Text(
                chrome(
                  context,
                  'Allow my camera for this video call',
                  'এই ভিডিও কলের জন্য আমার ক্যামেরা অনুমোদন করুন',
                ),
              ),
              subtitle: Text(
                chrome(
                  context,
                  'Required to accept a video call. Your camera and '
                      'microphone still stay off in this build.',
                  'ভিডিও কল গ্রহণ করতে প্রয়োজন। এই বিল্ডে আপনার ক্যামেরা '
                      'ও মাইক্রোফোন তবু বন্ধ থাকে।',
                ),
              ),
              controlAffinity: ListTileControlAffinity.leading,
            )
          : null,
      actions: [
        if (accepted)
          _roundAction(
            icon: Icons.call_end,
            label: chrome(context, 'End call', 'কল শেষ করুন'),
            background: const Color(0xffc62828),
            onPressed: _hangup,
          )
        else if (ended)
          FilledButton(
            style: FilledButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => Navigator.pop(context),
            child: Text(chrome(context, 'Close', 'বন্ধ করুন')),
          )
        else ...[
          _roundAction(
            icon: Icons.call_end,
            label: chrome(context, 'Decline', 'প্রত্যাখ্যান করুন'),
            background: const Color(0xffc62828),
            onPressed: _decline,
          ),
          _roundAction(
            icon: widget.video ? Icons.videocam_outlined : Icons.call,
            label: chrome(context, 'Accept', 'গ্রহণ করুন'),
            background: const Color(0xff2e7d32),
            onPressed: canAccept ? _accept : null,
          ),
        ],
      ],
    );
  }
}
