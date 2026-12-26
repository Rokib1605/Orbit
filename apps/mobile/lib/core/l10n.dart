import 'dart:math' as math;

import 'package:flutter/material.dart';

/// MA26 — Bangla/English localisation + accessibility helpers.
///
/// Honest scope: the string table covers app chrome (navigation,
/// banner, common actions, settings, status labels). Deeper
/// screens still contain English copy; [AppLanguage.mixed] means
/// Bangla chrome with English where a screen is not translated
/// yet. Nothing here claims full-app translation. Headless test
/// screenshots render Bangla as tofu (missing font in harness);
/// string tables/logic are unit-tested instead.
enum AppLanguage {
  english('English', Locale('en')),
  bangla('বাংলা', Locale('bn')),
  mixed('English + বাংলা', Locale('bn'));

  const AppLanguage(this.label, this.locale);
  final String label;
  final Locale locale;

  static AppLanguage fromPreference(String? value) => switch (value) {
    'বাংলা' => AppLanguage.bangla,
    'English + বাংলা' => AppLanguage.mixed,
    _ => AppLanguage.english,
  };

  bool get usesBanglaChrome => this != AppLanguage.english;
}

/// Every key must exist in both tables (tested for completeness).
abstract final class AddaStrings {
  static const en = <String, String>{
    'chats': 'Chats',
    'live': 'Live',
    'moments': 'Moments',
    'spaces': 'Spaces',
    'profile': 'Profile',
    'syncNow': 'Sync now',
    'newChat': 'New chat',
    'newGroup': 'New group',
    'storageError': 'Storage error · Changes may be lost',
    'localPreview': 'Local preview · Sample friends on this phone',
    'fictionalData': 'Fictional data only',
    'search': 'Search',
    'cancel': 'Cancel',
    'save': 'Save',
    'delete': 'Delete',
    'back': 'Back',
    'settings': 'Settings',
    'language': 'Language',
    'notifications': 'Notifications',
    'privacy': 'Privacy',
    'appearance': 'Appearance',
    'blocked': 'Blocked users',
    'helpAbout': 'Help & about',
    'yourData': 'Your data',
    'connected': 'Connected',
    'connecting': 'Connecting',
    'reconnecting': 'Reconnecting',
    'offline': 'Offline',
    'unreadMessages': 'unread messages',
    'draft': 'Draft',
    'queued': 'Queued — will retry',
    'sending': 'Sending',
    'accepted': 'Accepted by server. Not yet confirmed delivered.',
    'delivered': 'Delivered',
    'read': 'Read',
    'failed': 'Failed to send',
    'muted': 'Muted',
    'pinned': 'Pinned',
    'archived': 'Archived',
    'languageWorking': 'English/বাংলা app chrome; some screens still English',
    'reducedMotion': 'Reduced motion',
    'textSize': 'Text size',
    'appLock': 'App lock',
    'meetups': 'Meetups',
    'scheduled': 'Scheduled',
    'callHistory': 'Call history',
    'voiceMessage': 'Voice message',
    'photo': 'Photo',
    'file': 'File',
    'searchChats': 'Search chats and messages',
    'messageHint': 'Message',
    'send': 'Send',
    'today': 'Today',
    'yesterday': 'Yesterday',
  };

  static const bn = <String, String>{
    'chats': 'চ্যাট',
    'live': 'লাইভ',
    'moments': 'মুহূর্ত',
    'spaces': 'স্পেস',
    'profile': 'প্রোফাইল',
    'syncNow': 'এখনই সিঙ্ক করুন',
    'newChat': 'নতুন চ্যাট',
    'newGroup': 'নতুন গ্রুপ',
    'storageError': 'স্টোরেজ ত্রুটি · পরিবর্তন হারিয়ে যেতে পারে',
    'localPreview': 'লোকাল প্রিভিউ · এই ফোনে নমুনা বন্ধুরা',
    'fictionalData': 'শুধু কাল্পনিক ডেটা',
    'search': 'খুঁজুন',
    'cancel': 'বাতিল',
    'save': 'সংরক্ষণ',
    'delete': 'মুছুন',
    'back': 'পেছনে',
    'settings': 'সেটিংস',
    'language': 'ভাষা',
    'notifications': 'বিজ্ঞপ্তি',
    'privacy': 'গোপনীয়তা',
    'appearance': 'রূপ',
    'blocked': 'ব্লক করা ব্যবহারকারী',
    'helpAbout': 'সাহায্য ও পরিচিতি',
    'yourData': 'আপনার ডেটা',
    'connected': 'সংযুক্ত',
    'connecting': 'সংযোগ হচ্ছে',
    'reconnecting': 'আবার সংযোগ হচ্ছে',
    'offline': 'অফলাইন',
    'unreadMessages': 'অপঠিত বার্তা',
    'draft': 'খসড়া',
    'queued': 'সারিতে — আবার চেষ্টা হবে',
    'sending': 'পাঠানো হচ্ছে',
    'accepted': 'সার্ভার গ্রহণ করেছে। পৌঁছেছে কিনা নিশ্চিত নয়।',
    'delivered': 'পৌঁছেছে',
    'read': 'পড়া হয়েছে',
    'failed': 'পাঠানো যায়নি',
    'muted': 'নীরব',
    'pinned': 'পিন করা',
    'archived': 'আর্কাইভ করা',
    'languageWorking': 'ইংরেজি/বাংলা অ্যাপ ক্রোম; কিছু স্ক্রিন এখনো ইংরেজি',
    'reducedMotion': 'কম মোশন',
    'textSize': 'লেখার আকার',
    'appLock': 'অ্যাপ লক',
    'meetups': 'মিটআপ',
    'scheduled': 'নির্ধারিত',
    'callHistory': 'কলের ইতিহাস',
    'voiceMessage': 'ভয়েস বার্তা',
    'photo': 'ছবি',
    'file': 'ফাইল',
    'searchChats': 'চ্যাট ও বার্তা খুঁজুন',
    'messageHint': 'বার্তা লিখুন',
    'send': 'পাঠান',
    'today': 'আজ',
    'yesterday': 'গতকাল',
  };

  static String get(AppLanguage language, String key) =>
      (language.usesBanglaChrome ? bn[key] : en[key]) ?? en[key] ?? key;

  static List<String> navLabels(AppLanguage language) => [
    for (final k in ['chats', 'live', 'moments', 'spaces', 'profile'])
      get(language, k),
  ];
}

class AddaStringsScope extends InheritedWidget {
  final AppLanguage language;
  const AddaStringsScope({
    super.key,
    required this.language,
    required super.child,
  });

  static AppLanguage of(BuildContext context) =>
      context
          .dependOnInheritedWidgetOfExactType<AddaStringsScope>()
          ?.language ??
      AppLanguage.english;

  @override
  bool updateShouldNotify(AddaStringsScope old) => old.language != language;
}

extension AddaL10n on BuildContext {
  AppLanguage get appLanguage => AddaStringsScope.of(this);
  String tr(String key) => AddaStrings.get(appLanguage, key);
}

/// WCAG 2.x contrast ratio between two opaque colours.
double contrastRatio(Color a, Color b) {
  double lum(Color c) {
    double ch(double v) => v <= 0.03928
        ? v / 12.92
        : math.pow((v + 0.055) / 1.055, 2.4).toDouble();
    return 0.2126 * ch(c.r) + 0.7152 * ch(c.g) + 0.0722 * ch(c.b);
  }

  final la = lum(a), lb = lum(b);
  final hi = math.max(la, lb), lo = math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/// AA for normal text (4.5:1); large text/UI components use 3:1.
bool meetsWcagAA(Color fg, Color bg, {bool largeText = false}) =>
    contrastRatio(fg, bg) >= (largeText ? 3.0 : 4.5);

/// Status is never colour-alone: every state carries icon + label.
class StatusDescriptor {
  final IconData icon;
  final String labelKey;
  const StatusDescriptor(this.icon, this.labelKey);
}

const connectionStatusDescriptors = <String, StatusDescriptor>{
  'connected': StatusDescriptor(Icons.cloud_done_outlined, 'connected'),
  'connecting': StatusDescriptor(Icons.sync, 'connecting'),
  'reconnecting': StatusDescriptor(Icons.sync_problem, 'reconnecting'),
  'offline': StatusDescriptor(Icons.cloud_off_outlined, 'offline'),
};

/// Minimum 48dp touch target wrapper (Material guideline).
class MinTouchTarget extends StatelessWidget {
  final Widget child;
  const MinTouchTarget({super.key, required this.child});
  @override
  Widget build(BuildContext context) => ConstrainedBox(
    constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
    child: child,
  );
}
