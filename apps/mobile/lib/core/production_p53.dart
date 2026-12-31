// P53–P56 message-action logic. Pure and bounded; no
// server delivery or media outcome is claimed.

/// P53 — forward policy. Bounded destinations, disappearing
/// messages cannot be forwarded, forwarded label kept.
class ForwardPolicy {
  static const maxDestinations = 5;
  bool mayForward({
    required bool disappearing,
    required int destinationCount,
  }) =>
      !disappearing &&
      destinationCount >= 1 &&
      destinationCount <= maxDestinations;
  String label(bool bangla) => bangla ? 'ফরোয়ার্ড করা' : 'Forwarded';
}

/// P54 — disappearing-message timer. Fixed choices only;
/// expiry computed locally, deletion not claimed here.
class DisappearingTimer {
  static const choices = <Duration?>[
    null,
    Duration(hours: 24),
    Duration(days: 7),
    Duration(days: 90),
  ];
  DateTime? expiry(Duration? timer, DateTime sentAt) =>
      (timer == null || !choices.contains(timer)) ? null : sentAt.add(timer);
  bool isValid(Duration? timer) => choices.contains(timer);
  String label(bool bangla) => bangla
      ? 'বার্তা নির্দিষ্ট সময় পর মুছে যাবে'
      : 'Messages disappear after the chosen time';
}

/// P55 — voice-note playback. Speed choices and a bounded
/// resume position; playback itself is the platform's.
class VoicePlaybackPolicy {
  static const speeds = [0.5, 1.0, 1.5, 2.0];
  double speed(double requested) =>
      speeds.contains(requested) ? requested : 1.0;
  Duration resume(Duration position, Duration total) {
    if (total <= Duration.zero || position <= Duration.zero) {
      return Duration.zero;
    }
    // Restart when nearly finished.
    if (total - position < const Duration(seconds: 2)) {
      return Duration.zero;
    }
    return position > total ? Duration.zero : position;
  }
}

/// P56 — media caption and alt text. Bounded, control
/// characters stripped, alt text encouraged not required.
class CaptionPolicy {
  static const maxCaptionRunes = 1024;
  static const maxAltRunes = 256;
  String? clean(String? text, int maxRunes) {
    if (text == null) return null;
    final stripped = text.replaceAll(RegExp(r'[\x00-\x08\x0B-\x1F\x7F]'), '');
    final runes = stripped.trim().runes;
    if (runes.isEmpty) return null;
    return String.fromCharCodes(runes.take(maxRunes));
  }

  String? caption(String? text) => clean(text, maxCaptionRunes);
  String? altText(String? text) => clean(text, maxAltRunes);
}
