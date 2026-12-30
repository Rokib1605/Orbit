// P57–P60 profile and contacts logic. Pure and bounded;
// no server or upload outcome is claimed.

/// P57 — display name and bio validation.
class ProfileTextPolicy {
  static const maxNameRunes = 64;
  static const maxBioRunes = 160;
  bool validName(String name) {
    final t = name.trim();
    return t.isNotEmpty &&
        t.runes.length <= maxNameRunes &&
        !RegExp(r'[\x00-\x1F\x7F]').hasMatch(t);
  }

  bool validBio(String bio) =>
      bio.trim().runes.length <= maxBioRunes &&
      !RegExp(r'[\x00-\x08\x0B-\x1F\x7F]').hasMatch(bio);
}

/// P58 — username validation. Lowercase, bounded, reserved
/// names refused; availability is a server question.
class UsernamePolicy {
  static const reserved = {'adda', 'admin', 'support', 'system', 'orbit'};
  bool valid(String username) =>
      RegExp(r'^[a-z][a-z0-9_]{2,23}$').hasMatch(username) &&
      !reserved.contains(username);
  String label(bool bangla) => bangla
      ? 'ছোট হাতের অক্ষর, সংখ্যা ও আন্ডারস্কোর'
      : 'Lowercase letters, numbers and underscores';
}

/// P59 — avatar crop plan. Square crop inside the source,
/// never upscale, bounded output sizes.
class AvatarCropPlan {
  const AvatarCropPlan(this.side, this.outputs);
  final int side;
  final List<int> outputs;
  static AvatarCropPlan? plan(int width, int height) {
    if (width < 64 || height < 64) return null;
    final side = width < height ? width : height;
    final outputs = [512, 256, 128].where((s) => s <= side).toList();
    return AvatarCropPlan(side, outputs.isEmpty ? [side] : outputs);
  }
}

/// P60 — contact discovery consent. Opt-in only, raw numbers
/// are never uploaded by this policy; matching needs a
/// reviewed server contract before it can activate.
class ContactDiscoveryPolicy {
  bool mayStart({required bool optedIn, required bool contractReviewed}) =>
      optedIn && contractReviewed;
  String label(bool bangla) => bangla
      ? 'আপনার অনুমতি ছাড়া যোগাযোগ আপলোড হয় না'
      : 'Contacts are not uploaded without your permission';
}
