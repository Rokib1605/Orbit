/// MA70 — shared search-text normalization for inbox, message,
/// in-thread and saved-message search.
///
/// Every search surface must compare [normalizeForSearch] output
/// on both sides; comparing raw `toLowerCase()` strings made
/// canonically-equivalent Bangla miss (e.g. কো U+0995 U+09CB vs
/// কো U+0995 U+09C7 U+09BE, precomposed ড় U+09DC vs ড+়),
/// made ZWJ/ZWNJ variants miss (র‍্য vs র্য, ক্‌ষ vs ক্ষ), and
/// made Bengali digits miss ASCII digits (৫টা vs 5টা).
///
/// Scope, honestly: Dart core has no Unicode normalization and
/// no package is bundled for it, so this implements canonical
/// decomposition for the Bengali block and Latin-1 (the scripts
/// this app's names/messages use), plus case folding, digit
/// folding and punctuation/whitespace folding below. It is not
/// a full Unicode NFC/NFD implementation for other scripts.
String normalizeForSearch(String input) {
  final out = <int>[];
  var pendingSpace = false;
  void emit(int rune) {
    if (pendingSpace && out.isNotEmpty) out.add(0x20);
    pendingSpace = false;
    out.add(rune);
  }

  for (final rune in input.toLowerCase().runes) {
    // Zero-width / format characters carry rendering intent
    // (conjunct shaping) but must not change search identity.
    if (rune == 0x200B || // ZWSP
        rune == 0x200C || // ZWNJ
        rune == 0x200D || // ZWJ
        rune == 0x2060 || // word joiner
        rune == 0xFEFF || // BOM / ZWNBSP
        rune == 0x00AD) {
      // soft hyphen
      continue;
    }
    if (_isSpace(rune)) {
      pendingSpace = true;
      continue;
    }
    // Bengali digits ০-৯ fold to ASCII so ৫টা matches 5টা and
    // vice versa (both sides are normalized).
    if (rune >= 0x09E6 && rune <= 0x09EF) {
      emit(0x30 + rune - 0x09E6);
      continue;
    }
    // Case-fold leftovers Dart's toLowerCase does not expand.
    switch (rune) {
      case 0x00DF: // ß
        emit(0x73);
        emit(0x73);
        continue;
      case 0x03C2: // final sigma ς -> σ
        emit(0x03C3);
        continue;
      case 0xFB00:
        emit(0x66);
        emit(0x66);
        continue;
      case 0xFB01:
        emit(0x66);
        emit(0x69);
        continue;
      case 0xFB02:
        emit(0x66);
        emit(0x6C);
        continue;
      case 0xFB03:
        emit(0x66);
        emit(0x66);
        emit(0x69);
        continue;
      case 0xFB04:
        emit(0x66);
        emit(0x66);
        emit(0x6C);
        continue;
      // Curly punctuation typed by keyboards vs ASCII in queries
      // (seed text has “I’ll”; users type "i'll").
      case 0x2018:
      case 0x2019:
      case 0x02BC:
        emit(0x27);
        continue;
      case 0x201C:
      case 0x201D:
        emit(0x22);
        continue;
      case 0x2013:
      case 0x2014:
        emit(0x2D);
        continue;
    }
    final decomposed = _decompose(rune);
    if (decomposed != null) {
      for (final r in decomposed) {
        emit(r);
      }
    } else {
      emit(rune);
    }
  }
  _canonicalOrder(out);
  return String.fromCharCodes(out);
}

bool _isSpace(int rune) =>
    rune == 0x20 ||
    rune == 0x09 ||
    rune == 0x0A ||
    rune == 0x0D ||
    rune == 0x00A0 ||
    (rune >= 0x2000 && rune <= 0x200A) ||
    rune == 0x202F ||
    rune == 0x205F ||
    rune == 0x3000;

/// Canonical decomposition (NFD direction) for Bengali and
/// Latin-1 lowercase precomposed characters. Input is already
/// lowercased, so only lowercase forms are listed.
List<int>? _decompose(int rune) {
  switch (rune) {
    // Bengali: ড় ঢ় য় are composition-excluded (NFC keeps the
    // sequence), and ো/ৌ split into ে + া/ৗ.
    case 0x09DC:
      return const [0x09A1, 0x09BC];
    case 0x09DD:
      return const [0x09A2, 0x09BC];
    case 0x09DF:
      return const [0x09AF, 0x09BC];
    case 0x09CB:
      return const [0x09C7, 0x09BE];
    case 0x09CC:
      return const [0x09C7, 0x09D7];
    case 0x00E7: // ç
      return const [0x63, 0x0327];
    case 0x00F1: // ñ
      return const [0x6E, 0x0303];
    case 0x00FD: // ý
      return const [0x79, 0x0301];
    case 0x00FF: // ÿ
      return const [0x79, 0x0308];
  }
  // Latin-1 vowel ranges: à-å è-ë ì-ï ò-ö ù-ü map to the base
  // vowel plus grave/acute/circumflex/tilde/diaeresis/ring.
  const ranges = <(int, int, int)>[
    (0x00E0, 0x00E5, 0x61), // à-å -> a
    (0x00E8, 0x00EB, 0x65), // è-ë -> e
    (0x00EC, 0x00EF, 0x69), // ì-ï -> i
    (0x00F2, 0x00F6, 0x6F), // ò-ö -> o
    (0x00F9, 0x00FC, 0x75), // ù-ü -> u
  ];
  for (final (lo, hi, base) in ranges) {
    if (rune >= lo && rune <= hi) {
      return [base, 0x0300 + rune - lo];
    }
  }
  return null;
}

/// Combining class for the marks that can be reordered by
/// canonical ordering here; 0 means "starts a new cluster"
/// (including Bengali vowel signs, which are spacing marks).
int _combiningClass(int rune) {
  if (rune == 0x09BC) return 7; // nukta
  if (rune == 0x09CD) return 9; // virama
  if (rune >= 0x0300 && rune <= 0x036F) {
    // Below-base marks sort before above-base marks.
    if (rune == 0x0327 || rune == 0x0328) return 202;
    if (rune >= 0x0316 && rune <= 0x0333) return 220;
    return 230;
  }
  return 0;
}

/// Stable canonical ordering: within a run of combining marks,
/// lower combining class first (e.g. ড + ঁ-order variants and
/// a + acute + cedilla vs a + cedilla + acute converge).
void _canonicalOrder(List<int> runes) {
  var i = 0;
  while (i < runes.length) {
    if (_combiningClass(runes[i]) == 0) {
      i++;
      continue;
    }
    var j = i;
    while (j < runes.length && _combiningClass(runes[j]) != 0) {
      j++;
    }
    // Insertion sort: runs are a handful of marks.
    for (var a = i + 1; a < j; a++) {
      final value = runes[a];
      var b = a - 1;
      while (b >= i && _combiningClass(runes[b]) > _combiningClass(value)) {
        runes[b + 1] = runes[b];
        b--;
      }
      runes[b + 1] = value;
    }
    i = j;
  }
}

/// True when [haystack] contains the already-normalized
/// [normalizedQuery]. An empty normalized query (blank,
/// whitespace-only or zero-width-only input) matches nothing;
/// callers that treat empty as "no filter" check that first.
bool searchContains(String haystack, String normalizedQuery) =>
    normalizedQuery.isNotEmpty &&
    normalizeForSearch(haystack).contains(normalizedQuery);
