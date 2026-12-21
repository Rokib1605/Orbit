import 'dart:async';

import 'package:flutter/material.dart';

import 'network_ui.dart';

/// B03/B04 call screens: signalling only.
///
/// There is no WebRTC, audio or video media in this build, the
/// camera is always off, and video calls require explicit consent
/// (default answer: No) before an invite is sent or accepted.
///
/// Network Lab polls for incoming signals. The local Live demo is synthetic.
const callSignallingLabel =
    'Signalling only — no audio/video media in this build. Camera is off.';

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
            title: const Text('Start a video call?'),
            content: const Text(
              'Your camera stays off in this build — this only sends '
              'a video-call signal. Allow video signalling?',
            ),
            actions: [
              TextButton(
                autofocus: true,
                onPressed: () => Navigator.pop(d, false),
                child: const Text('No'),
              ),
              FilledButton(
                onPressed: () => Navigator.pop(d, true),
                child: const Text('Yes, signal video'),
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
              Center(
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
              const SizedBox(height: 20),
              Text(
                name,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontSize: 28,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                status,
                textAlign: TextAlign.center,
                style: TextStyle(color: colors.onSurfaceVariant),
              ),
              if (video) ...[
                const SizedBox(height: 12),
                const Center(
                  child: Chip(
                    avatar: Icon(Icons.videocam_off_outlined, size: 18),
                    label: Text('Video call · camera off'),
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
              const Text(
                callSignallingLabel,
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
      ),
      onPressed: onPressed,
      child: Icon(icon, size: 28, semanticLabel: label),
    ),
    const SizedBox(height: 6),
    ExcludeSemantics(child: Text(label)),
  ],
);

String _statusText(CallView? view, {required bool outgoing}) {
  if (view == null) return outgoing ? 'Calling…' : 'Incoming call';
  return switch (view.state) {
    'inviting' => 'Calling…',
    'ringing' => outgoing ? 'Ringing…' : 'Incoming call',
    'accepted' => 'Connected (signalling only — no audio or video is flowing)',
    'ended' => switch (view.endReason) {
      'declined' => 'Call declined',
      'busy' => 'Busy — they are on another call',
      'timeout' => 'No answer (timed out)',
      'cancelled' => 'Call cancelled',
      _ => 'Call ended',
    },
    _ => view.state,
  };
}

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
      _poll = Timer.periodic(const Duration(seconds: 2), (_) async {
        final next = await widget.controller.fetchCallState(view.id);
        if (!mounted || next == null || (_view?.ended ?? false)) return;
        if (_view?.state == 'accepted' && next.state == 'ringing') return;
        setState(() => _view = next);
        if (next.ended) _poll?.cancel();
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
    final local = widget.controller.isLocal;
    final ended = _endedLocally || (_view?.ended ?? false);
    final failed = !local && _view == null && widget.controller.error != null;
    return _CallLayout(
      name: widget.calleeName,
      video: widget.video,
      avatar: widget.avatar,
      status: local
          ? _endedLocally
                ? 'Call ended (local preview)'
                : 'Outgoing ${widget.video ? 'video ' : ''}call '
                      '(local preview — no call was placed)'
          : failed
          ? widget.controller.error!
          : _statusText(_view, outgoing: true),
      actions: [
        if (!ended && !failed)
          _roundAction(
            icon: Icons.call_end,
            label: _view?.state == 'accepted' ? 'End call' : 'Cancel call',
            background: const Color(0xffc62828),
            onPressed: _hangup,
          )
        else
          FilledButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Close'),
          ),
      ],
    );
  }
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
  String? _localStatus;

  bool get _synthetic => widget.synthetic || widget.controller.isLocal;

  @override
  void initState() {
    super.initState();
    final id = widget.callId;
    if (!_synthetic && id != null) {
      _poll = Timer.periodic(const Duration(seconds: 2), (_) async {
        final next = await widget.controller.fetchCallState(id);
        if (!mounted || next == null || (_view?.ended ?? false)) return;
        if (_view?.state == 'accepted' && next.state == 'ringing') return;
        setState(() => _view = next);
        if (next.ended) _poll?.cancel();
      });
    }
  }

  Future<void> _accept() async {
    if (_synthetic || widget.callId == null) {
      setState(
        () => _localStatus = 'Accepted (synthetic demo — no media is flowing)',
      );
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
    _poll?.cancel();
    if (_synthetic || widget.callId == null) {
      setState(() => _localStatus = 'Declined (synthetic demo)');
      return;
    }
    final view = await widget.controller.declineCall(widget.callId!);
    if (!mounted) return;
    setState(() => _view = view);
  }

  Future<void> _hangup() async {
    _poll?.cancel();
    if (_synthetic || widget.callId == null) {
      setState(() => _localStatus = 'Call ended (synthetic demo)');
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
    final accepted =
        _view?.state == 'accepted' ||
        (_localStatus?.startsWith('Accepted') ?? false);
    final ended =
        (_view?.ended ?? false) || (_localStatus != null && !accepted);
    final canAccept = !widget.video || _cameraConsent;
    return _CallLayout(
      name: widget.callerName,
      video: widget.video,
      avatar: widget.avatar,
      status:
          _localStatus ??
          (_view != null
              ? _statusText(_view, outgoing: false)
              : 'Incoming ${widget.video ? 'video ' : ''}call'
                    '${widget.synthetic ? ' (synthetic demo)' : ''}'),
      extra: widget.video && !accepted && !ended
          ? CheckboxListTile(
              value: _cameraConsent,
              onChanged: (v) => setState(() => _cameraConsent = v ?? false),
              title: const Text('Allow my camera for this video call'),
              subtitle: const Text(
                'Required to accept a video call. Your camera still '
                'stays off in this build.',
              ),
              controlAffinity: ListTileControlAffinity.leading,
            )
          : null,
      actions: [
        if (accepted)
          _roundAction(
            icon: Icons.call_end,
            label: 'End call',
            background: const Color(0xffc62828),
            onPressed: _hangup,
          )
        else if (ended)
          FilledButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Close'),
          )
        else ...[
          _roundAction(
            icon: Icons.call_end,
            label: 'Decline',
            background: const Color(0xffc62828),
            onPressed: _decline,
          ),
          _roundAction(
            icon: widget.video ? Icons.videocam_outlined : Icons.call,
            label: 'Accept',
            background: const Color(0xff2e7d32),
            onPressed: canAccept ? _accept : null,
          ),
        ],
      ],
    );
  }
}
