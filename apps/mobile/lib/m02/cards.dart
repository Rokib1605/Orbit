import 'package:flutter/material.dart';

import '../chrome_l10n.dart';
import 'theme.dart';

/// Compact introduction at the top of a short direct chat.
/// Shows only what is known: avatar, name, and an honest subtitle
/// (e.g. "Local preview · Sample friend"). No invented presence.
class FriendIntroCard extends StatelessWidget {
  final Widget avatar;
  final String name;
  final String subtitle;
  const FriendIntroCard({
    super.key,
    required this.avatar,
    required this.name,
    required this.subtitle,
  });

  @override
  // MA67: one announcement (name + subtitle); avatar decorative.
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(12, 18, 12, 14),
    child: Column(
      children: [
        ExcludeSemantics(child: avatar),
        const SizedBox(height: 10),
        Semantics(
          container: true,
          header: true,
          label: '$name, $subtitle',
          child: ExcludeSemantics(
            child: Column(
              children: [
                Text(
                  name,
                  style: const TextStyle(
                    fontSize: 20,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  subtitle,
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: M02Colors.muted, fontSize: 13),
                ),
              ],
            ),
          ),
        ),
      ],
    ),
  );
}

/// One meetup attendee: avatar widget + display name.
class Attendee {
  final Widget avatar;
  final String name;
  final bool isMe;
  const Attendee({required this.avatar, required this.name, this.isMe = false});
}

/// Expandable meetup card with attendee avatars and RSVP.
/// Collapsed: title, time, going count, Join/Going button.
/// Expanded: attendee list with names. Expansion respects
/// reduced-motion settings.
class MeetupCard extends StatefulWidget {
  final String title;
  final String timeLabel;
  final List<Attendee> attendees;
  final bool joined;
  final String? actionLabel;
  final VoidCallback onToggleRsvp;
  const MeetupCard({
    super.key,
    required this.title,
    required this.timeLabel,
    required this.attendees,
    required this.joined,
    this.actionLabel,
    required this.onToggleRsvp,
  });

  @override
  State<MeetupCard> createState() => _MeetupCardState();
}

class _MeetupCardState extends State<MeetupCard> {
  bool _open = false;

  @override
  Widget build(BuildContext context) {
    final w = widget;
    // MA49: at large text the Join action stacks below the
    // title instead of squeezing it off a 360dp card.
    final largeText = MediaQuery.textScalerOf(context).scale(1) > 1.6;
    // MA67: Join/Going names the meetup and carries the
    // joined state; bare "Join" is ambiguous in traversal.
    final joinButton = Semantics(
      container: true,
      button: true,
      selected: w.joined,
      label: w.joined
          ? chrome(context, 'Going to ${w.title}', '${w.title}-এ যাচ্ছি')
          : chrome(context, 'Join ${w.title}', '${w.title}-এ যোগ দিন'),
      onTap: w.onToggleRsvp,
      child: ExcludeSemantics(
        child: TextButton(
          style: TextButton.styleFrom(
            foregroundColor: M02Colors.mint,
            minimumSize: const Size(48, 48),
          ),
          onPressed: w.onToggleRsvp,
          child: Text(
            w.actionLabel ??
                (w.joined
                    ? chrome(context, 'Going ✓', 'যাচ্ছি ✓')
                    : chrome(context, 'Join', 'যোগ দিন')),
          ),
        ),
      ),
    );
    return Container(
      padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(18),
        gradient: const LinearGradient(
          colors: [Color(0xff2c2844), Color(0xff1e3137)],
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(Icons.wb_twilight, color: M02Colors.gold),
              const SizedBox(width: 10),
              Expanded(
                // MA67: title + time/going as one announcement.
                child: Semantics(
                  container: true,
                  label:
                      '${w.title}, ${chrome(context, '${w.timeLabel}  ·  ${w.attendees.length} going', '${w.timeLabel}  ·  ${localizedDigits(context, w.attendees.length)} জন যাচ্ছে')}',
                  child: ExcludeSemantics(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          w.title,
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w700,
                            color: Colors.white,
                          ),
                        ),
                        Text(
                          chrome(
                            context,
                            '${w.timeLabel}  ·  ${w.attendees.length} going',
                            '${w.timeLabel}  ·  ${localizedDigits(context, w.attendees.length)} জন যাচ্ছে',
                          ),
                          style: const TextStyle(
                            color: M02Colors.muted,
                            fontSize: 13,
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
              ),
              // Keep the title and action readable on smaller screens.
              if (MediaQuery.sizeOf(context).width >= 410 &&
                  MediaQuery.textScalerOf(context).scale(14) <= 17)
                SizedBox(
                  width: 22.0 * (w.attendees.length.clamp(0, 4)) + 6,
                  height: 28,
                  child: Stack(
                    children: [
                      for (var i = 0; i < w.attendees.length && i < 4; i++)
                        Positioned(
                          left: 22.0 * i,
                          child: SizedBox.square(
                            dimension: 28,
                            child: w.attendees[i].avatar,
                          ),
                        ),
                    ],
                  ),
                ),
              if (!largeText) joinButton,
              // MA67: expanded/collapsed state for TalkBack.
              Semantics(
                container: true,
                button: true,
                expanded: _open,
                label: _open
                    ? chrome(context, 'Hide attendees', 'অংশগ্রহণকারী লুকান')
                    : chrome(context, 'Show attendees', 'অংশগ্রহণকারী দেখুন'),
                onTap: () => setState(() => _open = !_open),
                child: ExcludeSemantics(
                  child: IconButton(
                    tooltip: _open
                        ? chrome(
                            context,
                            'Hide attendees',
                            'অংশগ্রহণকারী লুকান',
                          )
                        : chrome(
                            context,
                            'Show attendees',
                            'অংশগ্রহণকারী দেখুন',
                          ),
                    // MA49: no compact density — keep >=48dp target.
                    constraints: const BoxConstraints.tightFor(
                      width: 48,
                      height: 48,
                    ),
                    onPressed: () => setState(() => _open = !_open),
                    icon: Icon(
                      _open ? Icons.expand_less : Icons.expand_more,
                      color: Colors.white,
                    ),
                  ),
                ),
              ),
            ],
          ),
          if (largeText)
            Align(alignment: Alignment.centerRight, child: joinButton),
          AnimatedCrossFade(
            duration: reducedMotion(context)
                ? Duration.zero
                : const Duration(milliseconds: 200),
            crossFadeState: _open
                ? CrossFadeState.showSecond
                : CrossFadeState.showFirst,
            firstChild: const SizedBox.shrink(),
            secondChild: Padding(
              padding: const EdgeInsets.only(top: 8, left: 34),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 112),
                child: SingleChildScrollView(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final a in w.attendees)
                        Padding(
                          padding: const EdgeInsets.symmetric(vertical: 3),
                          child: Row(
                            children: [
                              SizedBox.square(
                                dimension: 24,
                                child: ExcludeSemantics(child: a.avatar),
                              ),
                              const SizedBox(width: 8),
                              Flexible(
                                child: Text(
                                  a.isMe
                                      ? '${a.name} ${chrome(context, '(you)', '(আপনি)')}'
                                      : a.name,
                                  overflow: TextOverflow.ellipsis,
                                  style: const TextStyle(color: Colors.white),
                                ),
                              ),
                              const SizedBox(width: 8),
                              const Icon(
                                Icons.check_circle,
                                size: 16,
                                color: M02Colors.mint,
                              ),
                            ],
                          ),
                        ),
                      if (w.attendees.isEmpty)
                        Text(
                          chrome(
                            context,
                            'No one has joined yet.',
                            'এখনো কেউ যোগ দেয়নি।',
                          ),
                          style: TextStyle(
                            color: M02Colors.muted,
                            fontSize: 13,
                          ),
                        ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}
