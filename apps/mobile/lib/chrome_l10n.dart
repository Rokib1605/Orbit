import 'package:flutter/material.dart';

import 'core/l10n.dart';

/// MA49 — Bangla chrome helpers beyond the MA26 string table.
///
/// The table in `core/l10n.dart` covers nav/banner/common keys;
/// this file carries the remaining chrome (filter chips, section
/// headers, dialog/tooltip labels, counts) so bn locale does not
/// silently fall back to English on the main surfaces. Deeper
/// screens still contain English copy — nothing here claims
/// full-app translation (see `languageWorking` string).

const _bnDigits = ['০', '১', '২', '৩', '৪', '৫', '৬', '৭', '৮', '৯'];

/// Convert ASCII digits in [value] to Bengali digits, leaving
/// all other characters (names, punctuation, units) untouched.
String bnDigits(String value) => value.replaceAllMapped(
  RegExp(r'[0-9]'),
  (m) => _bnDigits[int.parse(m.group(0)!)],
);

/// Digits in [value] localized for the current chrome language.
String localizedDigits(BuildContext context, Object value) =>
    context.appLanguage.usesBanglaChrome ? bnDigits('$value') : '$value';

/// Pick Bangla chrome copy in bn/mixed locale, English otherwise.
String chrome(BuildContext context, String en, String bn) =>
    context.appLanguage.usesBanglaChrome ? bn : en;

/// Same pick without a [BuildContext] (projections, formatters).
String chromeFor(bool bangla, String en, String bn) => bangla ? bn : en;
