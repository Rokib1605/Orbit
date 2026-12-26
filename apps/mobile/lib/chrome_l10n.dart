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

/// MA52: Bangla form of an already-formatted clock label such
/// as `4:05 PM` (bubble `TimeOfDay.format` output): Bengali
/// digits plus পূর্বাহ্ণ/অপরাহ্ণ for AM/PM. Any other text is
/// left untouched, so names/units inside a label survive.
String bnClockLabel(String formatted) => bnDigits(
  // MA53: standalone AM/PM token only — a name containing
  // those letters (e.g. "CAM") must survive untouched.
  formatted
      .replaceAll(RegExp(r'\bAM\b'), 'পূর্বাহ্ণ')
      .replaceAll(RegExp(r'\bPM\b'), 'অপরাহ্ণ'),
);

/// Clock label localized for the current chrome language.
/// English is returned byte-identical.
String localizedClockLabel(BuildContext context, String formatted) =>
    context.appLanguage.usesBanglaChrome ? bnClockLabel(formatted) : formatted;

/// MA61 — common error/empty copy, rendered at display time.
///
/// MA53 unfixed #10 (partial): several surfaces stored an English
/// error string at capture time, so switching to Bangla (or being
/// in Bangla at all) still showed English. The helpers below take
/// the retained error *code* and pick copy when the widget builds,
/// so a language switch re-renders correctly. English entries are
/// byte-identical to the copy those surfaces already showed;
/// MA62 (Muse 1): unknown codes render generic copy only —
/// the raw code/server text is never disclosed to the user.

/// Sending-paused copy (MLS-suspended / `unavailable` send).
/// English matches `MultiRoomController.sendingPausedLabel`.
String sendingPausedMessage({bool bangla = false}) => chromeFor(
  bangla,
  'Sending paused — your message is kept and will retry. '
      'It has not been delivered.',
  'পাঠানো থামানো হয়েছে — আপনার বার্তা রাখা আছে এবং আবার চেষ্টা হবে। '
      'এটি এখনো পৌঁছায়নি।',
);

/// Offline banner copy shared by inbox surfaces.
String offlineMessage({bool bangla = false, bool connected = true}) =>
    chromeFor(
      bangla,
      connected
          ? 'Offline — showing chats already on this phone. '
                'New messages will appear after reconnecting.'
          : 'Offline (local preview) — showing sample chats '
                'stored on this phone.',
      connected
          ? 'অফলাইন — এই ফোনে থাকা চ্যাট দেখানো হচ্ছে। '
                'আবার সংযোগ হলে নতুন বার্তা আসবে।'
          : 'অফলাইন (লোকাল প্রিভিউ) — এই ফোনে থাকা '
                'নমুনা চ্যাট দেখানো হচ্ছে।',
    );

/// Retry action label (≥48dp target is the caller's widget duty;
/// see AddaStatePanel/OrbitEmptyState/InboxStateBanner).
String retryLabel({bool bangla = false}) =>
    chromeFor(bangla, 'Retry', 'আবার চেষ্টা করুন');

/// User copy for a retained error [code], chosen at display time.
///
/// Covers the common codes the app actually produces (offline,
/// unavailable, session, busy/rate-limited, queue, invite/code,
/// group authorization, sync/cursor, storage). Callers with
/// surface-specific English (group permission, send failure) use
/// their own wrapper so English stays unchanged there.
String errorCodeMessage(String? code, {bool bangla = false}) {
  // MA77: parameterized pseudo-code, e.g. `scheduled_limit:50`.
  // Only a bounded integer suffix is rendered (localized digits);
  // a malformed suffix falls through to generic copy below and
  // the raw suffix is never echoed.
  final limit = RegExp(
    r'^scheduled_limit:([0-9]{1,6})$',
  ).firstMatch(code ?? '');
  if (limit != null) {
    final count = limit.group(1)!;
    return chromeFor(
      bangla,
      'You already have $count scheduled messages. Cancel one first.',
      'আপনার ইতিমধ্যে ${bnDigits(count)}টি নির্ধারিত বার্তা আছে। '
          'আগে একটি বাতিল করুন।',
    );
  }
  return switch (code) {
    'unavailable' || 'unsupported_operation' => chromeFor(
      bangla,
      'This feature is not available right now (it may be switched '
          'off on the server). Nothing was sent.',
      'এই সুবিধাটি এখন পাওয়া যাচ্ছে না (সার্ভারে বন্ধ থাকতে পারে)। '
          'কিছু পাঠানো হয়নি।',
    ),
    'offline' || 'network_unavailable' || 'network' => chromeFor(
      bangla,
      // MA118: queued is not delivered; retry on reconnect
      // is not a delivery promise (matches inbox banner).
      'You are offline. Queued messages are not delivered '
          'yet; they will retry when you reconnect.',
      'আপনি অফলাইন। সারিতে থাকা বার্তা এখনো পৌঁছায়নি; '
          'আবার সংযোগ হলে আবার চেষ্টা হবে।',
    ),
    'sign_in' || 'session_expired' || 'unauthorized' => chromeFor(
      bangla,
      'Your session has ended. Sign in again to continue.',
      'আপনার সেশন শেষ হয়েছে। চালিয়ে যেতে আবার সাইন ইন করুন।',
    ),
    'session_changed' => chromeFor(
      bangla,
      'Your session changed. Please try again.',
      'আপনার সেশন বদলে গেছে। আবার চেষ্টা করুন।',
    ),
    'busy' => chromeFor(
      bangla,
      'Busy right now. Please try again in a moment.',
      'এখন ব্যস্ত। একটু পরে আবার চেষ্টা করুন।',
    ),
    'rate_limited' => chromeFor(
      bangla,
      'Too many changes just now. Wait and try again.',
      'এখন অনেক পরিবর্তন হয়েছে। একটু অপেক্ষা করে আবার চেষ্টা করুন।',
    ),
    'version_conflict' || 'conflict' => chromeFor(
      bangla,
      'This changed on another device. The latest version was reloaded.',
      'এটি অন্য ডিভাইসে বদলে গেছে। সর্বশেষ সংস্করণ লোড করা হয়েছে।',
    ),
    'queue_full' => chromeFor(
      bangla,
      'Queue full. Sync or discard an older draft.',
      'সারি পূর্ণ। সিঙ্ক করুন বা পুরনো খসড়া ফেলে দিন।',
    ),
    'invite_unavailable' => chromeFor(
      bangla,
      'This invite is expired, used or unavailable.',
      'এই আমন্ত্রণটির মেয়াদ শেষ, ব্যবহৃত বা পাওয়া যাচ্ছে না।',
    ),
    'invalid_code' => chromeFor(
      bangla,
      'Invalid or expired code. Generate a new one.',
      'কোডটি ভুল বা মেয়াদ শেষ। নতুন একটি তৈরি করুন।',
    ),
    'roster_changed' => chromeFor(
      bangla,
      'The group changed before this finished. Check members and try again.',
      'এটি শেষ হওয়ার আগেই গ্রুপ বদলে গেছে। সদস্যদের দেখে আবার চেষ্টা করুন।',
    ),
    'room_full' => chromeFor(
      bangla,
      'This group is full.',
      'এই গ্রুপটি পূর্ণ।',
    ),
    'permission_denied' => chromeFor(
      bangla,
      'Permission was denied. Nothing was changed.',
      'অনুমতি দেওয়া হয়নি। কিছু বদলানো হয়নি।',
    ),
    'cursor_ahead' ||
    'cursor_reset' ||
    'sync_gap' ||
    'bad_response' => chromeFor(
      bangla,
      'Could not refresh chats. Showing what is already on this phone.',
      'চ্যাট রিফ্রেশ করা যায়নি। ফোনে যা আছে তাই দেখানো হচ্ছে।',
    ),
    'storage' || 'storage_error' || 'persist_failed' => chromeFor(
      bangla,
      'Storage error · Changes may be lost',
      'স্টোরেজ ত্রুটি · পরিবর্তন হারিয়ে যেতে পারে',
    ),
    // Local pseudo-codes for surfaces that previously stored a
    // finished English sentence instead of the failure code.
    'confirm_failed' => chromeFor(
      bangla,
      'Could not confirm the action. Refresh before trying again.',
      'কাজটি নিশ্চিত করা যায়নি। আবার চেষ্টার আগে রিফ্রেশ করুন।',
    ),
    'link_failed' => chromeFor(
      bangla,
      'Cannot link. Check the local server, USB forwarding and phone storage.',
      'লিঙ্ক করা যাচ্ছে না। লোকাল সার্ভার, USB ফরওয়ার্ডিং ও ফোনের স্টোরেজ দেখুন।',
    ),
    'phone_disconnected' => chromeFor(
      bangla,
      'Phone disconnected. Generate a new code in your browser.',
      'ফোনের সংযোগ বিচ্ছিন্ন হয়েছে। ব্রাউজারে নতুন কোড তৈরি করুন।',
    ),
    // MA77: remaining capture-time strings, now retained as
    // codes/keys and rendered here at display time. English is
    // byte-identical to the copy those surfaces already showed.
    'invalid_request' => chromeFor(
      bangla,
      'That request could not be completed. Please try again.',
      'অনুরোধটি সম্পন্ন করা যায়নি। আবার চেষ্টা করুন।',
    ),
    'session_ended' => chromeFor(
      bangla,
      'Your session has ended. Sign in again to continue.',
      'আপনার সেশন শেষ হয়েছে। চালিয়ে যেতে আবার সাইন ইন করুন।',
    ),
    'scheduled_length' => chromeFor(
      bangla,
      'Scheduled message must be 1–4000 characters.',
      'নির্ধারিত বার্তা ১–৪০০০ অক্ষরের মধ্যে হতে হবে।',
    ),
    'schedule_past' => chromeFor(
      bangla,
      'Choose a future time for the scheduled message.',
      'নির্ধারিত বার্তার জন্য ভবিষ্যতের সময় বাছুন।',
    ),
    'schedule_too_soon' => chromeFor(
      bangla,
      'Schedule at least 1 minute ahead so it can be registered in time.',
      'সময়মতো নিবন্ধনের জন্য অন্তত ১ মিনিট আগে নির্ধারণ করুন।',
    ),
    'schedule_too_far' => chromeFor(
      bangla,
      'Scheduled messages can be at most 1 year ahead.',
      'নির্ধারিত বার্তা সর্বোচ্চ ১ বছর আগে পর্যন্ত হতে পারে।',
    ),
    'schedule_queued_offline' => chromeFor(
      bangla,
      'Could not reach the server. Queued on this phone '
          'only — not scheduled yet, and it will not send while '
          'offline.',
      'সার্ভারে পৌঁছানো যায়নি। শুধু এই ফোনে সারিতে আছে — এখনো '
          'নির্ধারিত হয়নি, অফলাইনে থাকলে পাঠানো হবে না।',
    ),
    'schedule_stale_dropped' => chromeFor(
      bangla,
      'A queued scheduled message passed its time while '
          'offline and was not sent. Please schedule it again.',
      'সারিতে থাকা একটি নির্ধারিত বার্তার সময় অফলাইনে থাকতে '
          'পেরিয়ে গেছে, পাঠানো হয়নি। আবার নির্ধারণ করুন।',
    ),
    'schedule_not_found' => chromeFor(
      bangla,
      'That scheduled message is no longer here. Nothing was changed.',
      'সেই নির্ধারিত বার্তাটি আর এখানে নেই। কিছু বদলানো হয়নি।',
    ),
    'schedule_server_no_edit' => chromeFor(
      bangla,
      'Server scheduled messages cannot be edited in '
          'place (the server does not return the text). Cancel '
          'it and schedule a new one.',
      'সার্ভারের নির্ধারিত বার্তা সরাসরি সম্পাদনা করা যায় না '
          '(সার্ভার লেখা ফেরত দেয় না)। বাতিল করে নতুন করে নির্ধারণ করুন।',
    ),
    'auth_invalid_email' => chromeFor(
      bangla,
      'Enter a valid email address',
      'সঠিক ইমেইল ঠিকানা দিন',
    ),
    'auth_invalid_bd_phone' => chromeFor(
      bangla,
      'Enter a valid Bangladesh number (+8801…)',
      'সঠিক বাংলাদেশি নম্বর দিন (+৮৮০১…)',
    ),
    'auth_invalid_username' => chromeFor(
      bangla,
      '3–20 chars: lowercase letters, digits, underscore',
      '৩–২০ অক্ষর: ছোট হাতের অক্ষর, সংখ্যা, আন্ডারস্কোর',
    ),
    'auth_invalid_password' => chromeFor(
      bangla,
      'At least 8 characters',
      'অন্তত ৮ অক্ষর',
    ),
    'auth_invalid_otp' => chromeFor(
      bangla,
      'Enter the 6-digit code',
      '৬ সংখ্যার কোডটি দিন',
    ),
    'auth_enter_credentials' => chromeFor(
      bangla,
      'Enter your email/phone and password.',
      'আপনার ইমেইল/ফোন ও পাসওয়ার্ড দিন।',
    ),
    'auth_enter_identifier' => chromeFor(
      bangla,
      'Enter your email or phone.',
      'আপনার ইমেইল বা ফোন নম্বর দিন।',
    ),
    'auth_enter_display_name' => chromeFor(
      bangla,
      'Enter a display name.',
      'একটি প্রদর্শন নাম দিন।',
    ),
    'phone_disconnect_browser' => chromeFor(
      bangla,
      'Also disconnect this phone in the browser when back online.',
      'অনলাইনে ফিরলে ব্রাউজারেও এই ফোনের সংযোগ বিচ্ছিন্ন করুন।',
    ),
    'phone_new_chat_failed' => chromeFor(
      bangla,
      'Cannot start this chat. Check your connection and friends.',
      'এই চ্যাট শুরু করা যাচ্ছে না। সংযোগ ও বন্ধুদের দেখুন।',
    ),
    // MA62: unknown/stable-but-unmapped codes are generic —
    // never interpolate the raw code or server text.
    _ => chromeFor(
      bangla,
      'Something went wrong. Your text is kept here.',
      'কিছু একটা ভুল হয়েছে। আপনার লেখা এখানেই আছে।',
    ),
  };
}

/// [errorCodeMessage] for the current chrome language.
String localizedErrorCode(BuildContext context, String? code) =>
    errorCodeMessage(code, bangla: context.appLanguage.usesBanglaChrome);

/// Connected-send failure copy from the retained write-error
/// [code]. English is byte-identical to the previous inline copy;
/// `unavailable` is the sending-paused state, never "delivered".
String sendFailureMessage(String? code, {bool bangla = false}) =>
    code == 'unavailable'
    ? sendingPausedMessage(bangla: bangla)
    : chromeFor(
        bangla,
        // MA62: no raw code disclosure; generic copy only.
        code == null
            ? 'Send failed — tap Retry on the message.'
            : 'Send failed — your text is kept; '
                  'tap Retry on the message.',
        code == null
            ? 'পাঠানো যায়নি — বার্তায় আবার চেষ্টা করুন চাপুন।'
            : 'পাঠানো যায়নি — আপনার লেখা রাখা আছে; '
                  'বার্তায় আবার চেষ্টা করুন চাপুন।',
      );

/// Empty-state kinds with shared Bangla title + hint (+ action
/// label where the surface has a real action to offer).
enum EmptyKind {
  inbox,
  search,
  spaces,
  moments,
  saved,
  meetups,
  polls,
  friends,
  blocked,
  connectedRooms,
  noMessages,
  liveRooms,
}

/// Title/hint/action copy for an empty state, picked at build
/// time. English matches the existing surface copy; [action] is
/// null only where no honest action exists on that surface.
({String title, String hint, String? action}) emptyStateCopy(
  EmptyKind kind, {
  bool bangla = false,
}) => switch (kind) {
  EmptyKind.inbox => (
    title: chromeFor(bangla, 'No chats here', 'এখানে কোনো চ্যাট নেই'),
    hint: chromeFor(
      bangla,
      'Start a chat or try another filter.',
      'একটি চ্যাট শুরু করুন বা অন্য ফিল্টার দেখুন।',
    ),
    action: chromeFor(bangla, 'Show all chats', 'সব চ্যাট দেখুন'),
  ),
  EmptyKind.search => (
    title: chromeFor(bangla, 'No results', 'কোনো ফলাফল নেই'),
    hint: chromeFor(bangla, 'Try another search.', 'অন্য কিছু খুঁজুন।'),
    action: chromeFor(bangla, 'Clear search', 'খোঁজা মুছুন'),
  ),
  // MA74: Spaces/meetups/polls run on the local synthetic
  // controller (flags off, no live sync), so their empty hints
  // label the create actions as preview-only instead of
  // implying a shared space/plan/poll was created for friends.
  EmptyKind.spaces => (
    title: chromeFor(bangla, 'No spaces yet', 'এখনো কোনো স্পেস নেই'),
    hint: chromeFor(
      bangla,
      'Spaces group friends, meetups and polls. '
          'Preview only — a new space stays on this phone '
          'and is not shared yet.',
      'স্পেসে বন্ধু, মিটআপ ও পোল একসঙ্গে থাকে। '
          'শুধু প্রিভিউ — নতুন স্পেস এই ফোনেই থাকবে, '
          'এখনো শেয়ার হয়নি।',
    ),
    action: chromeFor(bangla, 'New space', 'নতুন স্পেস'),
  ),
  EmptyKind.moments => (
    title: chromeFor(bangla, 'Save a moment', 'একটি মুহূর্ত সংরক্ষণ করুন'),
    // MA79: saved moments are local preview state (flags off,
    // fake transport) — say they stay on this phone and are
    // not shared/uploaded, like the MA74 spaces/polls hints.
    hint: chromeFor(
      bangla,
      'Hold any message and choose Save. '
          'Saved messages will live here, on this phone '
          'only — not shared or uploaded.',
      'যেকোনো বার্তা চেপে ধরে সংরক্ষণ বেছে নিন। '
          'সংরক্ষিত বার্তা এখানে থাকবে, শুধু এই ফোনে — '
          'শেয়ার বা আপলোড হয় না।',
    ),
    action: chromeFor(bangla, 'Go to chats', 'চ্যাটে যান'),
  ),
  EmptyKind.saved => (
    title: chromeFor(bangla, 'No saved messages', 'কোনো সংরক্ষিত বার্তা নেই'),
    hint: chromeFor(
      bangla,
      'Heart or star a message and it will live here.',
      'বার্তায় হার্ট বা স্টার দিলে তা এখানে থাকবে।',
    ),
    action: chromeFor(bangla, 'Clear filters', 'ফিল্টার মুছুন'),
  ),
  EmptyKind.meetups => (
    title: chromeFor(bangla, 'No upcoming meetups', 'আসন্ন কোনো মিটআপ নেই'),
    hint: chromeFor(
      bangla,
      'Create a meetup or convert a poll. '
          'Preview only — plans stay on this phone '
          'and no invite is sent yet.',
      'একটি মিটআপ তৈরি করুন বা পোল থেকে বানান। '
          'শুধু প্রিভিউ — পরিকল্পনা এই ফোনেই থাকবে, '
          'এখনো কোনো আমন্ত্রণ পাঠানো হয়নি।',
    ),
    action: chromeFor(bangla, 'New meetup', 'নতুন মিটআপ'),
  ),
  EmptyKind.polls => (
    title: chromeFor(bangla, 'No polls yet.', 'এখনো কোনো পোল নেই।'),
    hint: chromeFor(
      bangla,
      'Create a poll to ask the group. '
          'Preview only — votes stay on this phone '
          'and are not shared yet.',
      'গ্রুপকে জিজ্ঞেস করতে একটি পোল তৈরি করুন। '
          'শুধু প্রিভিউ — ভোট এই ফোনেই থাকবে, '
          'এখনো শেয়ার হয়নি।',
    ),
    action: chromeFor(bangla, 'New poll', 'নতুন পোল'),
  ),
  EmptyKind.friends => (
    title: chromeFor(bangla, 'No friends yet', 'এখনো কোনো বন্ধু নেই'),
    hint: chromeFor(
      bangla,
      'Create a friend invite or accept one above.',
      'উপরে বন্ধুর আমন্ত্রণ তৈরি করুন বা গ্রহণ করুন।',
    ),
    action: null,
  ),
  EmptyKind.blocked => (
    title: chromeFor(bangla, 'No blocked friends', 'ব্লক করা কোনো বন্ধু নেই'),
    hint: chromeFor(
      bangla,
      'Blocked friends will live here.',
      'ব্লক করা বন্ধুরা এখানে থাকবেন।',
    ),
    action: null,
  ),
  EmptyKind.connectedRooms => (
    title: chromeFor(
      bangla,
      'No connected rooms loaded yet.',
      'এখনো কোনো সংযুক্ত রুম লোড হয়নি।',
    ),
    hint: chromeFor(
      bangla,
      'Load the inbox to sync synthetic rooms.',
      'সিন্থেটিক রুম সিঙ্ক করতে ইনবক্স লোড করুন।',
    ),
    action: retryLabel(bangla: bangla),
  ),
  EmptyKind.noMessages => (
    title: chromeFor(bangla, 'No messages yet', 'এখনো কোনো বার্তা নেই'),
    hint: chromeFor(
      bangla,
      'Say আসসালামু আলাইকুম 👋\nFictional test messages only.',
      'আসসালামু আলাইকুম বলুন 👋\nশুধু কাল্পনিক পরীক্ষার বার্তা।',
    ),
    action: null,
  ),
  EmptyKind.liveRooms => (
    title: chromeFor(bangla, 'No live rooms', 'কোনো লাইভ রুম নেই'),
    hint: chromeFor(
      bangla,
      'Voice and video are unavailable in the USB rehearsal.',
      'USB রিহার্সালে ভয়েস ও ভিডিও পাওয়া যাচ্ছে না।',
    ),
    action: null,
  ),
};

/// MA79 — media honesty labels (attachments / media / voice /
/// moments), picked at display time.
///
/// Flags are off and no byte transfer, reviewed encryption or
/// media delivery has landed, so every label here says
/// synthetic / local / not uploaded / not encrypted in both
/// languages. Before MA79 these labels were English-only
/// constants, so a Bangla user saw the honesty boundary in
/// English (or, for voice/file viewer states, not at all).
/// English entries are byte-identical to the existing
/// constants/getters (`syntheticTransferLabel`,
/// `AttachmentTransfer.stateLabel`, encryption label), which
/// stay as the non-UI source; unknown kind/state/code values
/// fall back to a generic synthetic label, never to a claim.
///
/// Synthetic transfer label; [download] for the fetch side.
String mediaSyntheticLabel({bool bangla = false, bool download = false}) =>
    chromeFor(
      bangla,
      download
          ? 'Synthetic download — no file fetched'
          : 'Synthetic transfer — not uploaded',
      download
          ? 'কৃত্রিম ডাউনলোড — কোনো ফাইল আনা হয়নি'
          : 'কৃত্রিম স্থানান্তর — আপলোড হয়নি',
    );

/// Synthetic/unencrypted label — the only encryption state
/// reachable today. The reserved reviewed label stays on
/// `AttachmentEncryptionState.label` (MA65 allowlist) and is
/// not duplicated here.
String mediaEncryptionLabel({bool bangla = false}) => chromeFor(
  bangla,
  'Not encrypted — synthetic data only',
  'এনক্রিপ্ট করা নয় — শুধু কৃত্রিম ডেটা',
);

/// Attachment kind name (`photo`/`video`/`file`/`voice`).
String attachmentKindLabel(String kind, {bool bangla = false}) =>
    switch (kind) {
      'photo' => chromeFor(bangla, 'Photo', 'ছবি'),
      'video' => chromeFor(bangla, 'Video', 'ভিডিও'),
      'voice' => chromeFor(
        bangla,
        'Voice note (synthetic)',
        'ভয়েস নোট (কৃত্রিম)',
      ),
      _ => chromeFor(bangla, 'File', 'ফাইল'),
    };

/// Transfer state label. [state] is the `TransferState` name,
/// [download] the direction, [percent] 0..100 progress.
/// English matches `AttachmentTransfer.stateLabel` exactly.
String transferStateLabel(
  String state, {
  bool bangla = false,
  bool download = false,
  int percent = 0,
}) {
  final pct = bangla ? bnDigits('$percent') : '$percent';
  return switch (state) {
    'queued' => chromeFor(bangla, 'Queued', 'সারিতে আছে'),
    'active' =>
      download
          ? chromeFor(
              bangla,
              'Downloading (synthetic) $pct%',
              'ডাউনলোড হচ্ছে (কৃত্রিম) $pct%',
            )
          : chromeFor(
              bangla,
              'Sending (synthetic) $pct%',
              'পাঠানো হচ্ছে (কৃত্রিম) $pct%',
            ),
    'paused' => chromeFor(bangla, 'Paused', 'থামানো আছে'),
    'failed' => chromeFor(
      bangla,
      'Failed — retry available',
      'ব্যর্থ — আবার চেষ্টা করা যাবে',
    ),
    'cancelled' => chromeFor(bangla, 'Cancelled', 'বাতিল করা হয়েছে'),
    'completed' =>
      download
          ? chromeFor(
              bangla,
              'Synthetic copy ready — no file was fetched',
              'কৃত্রিম কপি তৈরি — কোনো ফাইল আনা হয়নি',
            )
          : chromeFor(
              bangla,
              'Queued in synthetic outbox — not uploaded',
              'কৃত্রিম আউটবক্সে সারিতে আছে — আপলোড হয়নি',
            ),
    _ => mediaSyntheticLabel(bangla: bangla, download: download),
  };
}

/// Blocked/warning media-safety reason, by stable [code] from
/// `assessMediaSafety` (`hidden_chars`, `dangerous_ext:.apk`,
/// `double_ext`, `ext_mismatch:.jpg:image/png`, `archive`).
/// [fallback] is the English reason; it is returned unchanged
/// in English and for unknown codes, so a new reason can
/// never silently render as a different claim.
String mediaSafetyReasonLabel(
  String code,
  String fallback, {
  bool bangla = false,
}) {
  if (!bangla) return fallback;
  final parts = code.split(':');
  return switch (parts.first) {
    'hidden_chars' => 'ফাইলের নামে লুকানো অক্ষর আছে যা এর ধরন আড়াল করতে পারে',
    'dangerous_ext' =>
      'চালানো যায় এমন বা সক্রিয়-কন্টেন্ট ফাইল '
          '(${parts.length > 1 ? parts[1] : ''}) পাঠানো যাবে না',
    'double_ext' => 'দ্বৈত এক্সটেনশন চালানো যায় এমন ফাইল আড়াল করতে পারে',
    'ext_mismatch' =>
      'ফাইলের এক্সটেনশন (${parts.length > 1 ? parts[1] : ''}) '
          'এর ধরনের (${parts.length > 2 ? parts[2] : ''}) সঙ্গে মেলে না',
    'archive' =>
      'আর্কাইভ ফাইল — ভেতরের কন্টেন্ট যাচাই করা যায় না; '
          'প্রেরককে বিশ্বাস করলেই কেবল খুলুন',
    _ => fallback,
  };
}

/// Synthetic voice-note label (no microphone is opened).
String syntheticVoiceLabelFor({bool bangla = false}) => chromeFor(
  bangla,
  'Synthetic voice note — no microphone recording',
  'কৃত্রিম ভয়েস নোট — মাইক্রোফোনে রেকর্ড হয় না',
);

/// Synthetic playback label (no audio is emitted).
String syntheticPlaybackLabelFor({bool bangla = false}) =>
    chromeFor(bangla, 'Synthetic playback only', 'শুধু কৃত্রিম প্লেব্যাক');

/// MA82 — call honesty labels, picked at display time.
///
/// Flags are off and no WebRTC media, TURN relay or reviewed
/// call encryption has landed, so every call surface must say
/// signalling-only / no media / no TURN / encryption not
/// active, with camera and microphone off by default, in both
/// languages. Before MA82 the live call screen omitted TURN,
/// encryption and the microphone, and the synthetic scaffold
/// omitted TURN and the microphone. The EN/BN constants in
/// `call_screen.dart` / `m04/calls.dart` stay byte-identical
/// to these helpers (pinned by MA82 tests).
String callMediaHonestyLabel({bool bangla = false}) => chromeFor(
  bangla,
  'Signalling only — no audio/video media and no TURN in '
      'this build. Camera and microphone are off by default; '
      'camera needs your explicit consent.',
  'শুধু সিগন্যালিং — এই বিল্ডে অডিও/ভিডিও মিডিয়া ও TURN নেই। '
      'ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ; '
      'ক্যামেরার জন্য আপনার স্পষ্ট সম্মতি লাগবে।',
);

/// [callMediaHonestyLabel] plus the encryption boundary, for
/// surfaces with a single honesty footer line.
String callFullHonestyLabel({bool bangla = false}) => chromeFor(
  bangla,
  'Signalling only — no audio/video media and no TURN in '
      'this build. Call encryption is not active. '
      'Camera and microphone are off by default; '
      'camera needs your explicit consent.',
  'শুধু সিগন্যালিং — এই বিল্ডে অডিও/ভিডিও মিডিয়া ও TURN নেই। '
      'কল এনক্রিপশন সক্রিয় নয়। '
      'ক্যামেরা ও মাইক্রোফোন ডিফল্টভাবে বন্ধ; '
      'ক্যামেরার জন্য আপনার স্পষ্ট সম্মতি লাগবে।',
);

/// MA81 — inbox delivery labels, picked at display time.
///
/// The store's delivery strings are machine states (`Sent` =
/// server accepted, `Queued`, `Review required`); before MA81
/// the inbox row rendered them raw, so Bangla rows showed
/// English and an unknown string would have been announced
/// verbatim as a delivery claim. Only the three known states
/// render; anything else is no label at all (never an invented
/// delivered/read claim). English is byte-identical to the
/// store strings.
String? inboxDeliveryLabel(String? raw, {bool bangla = false}) => switch (raw) {
  'Sent' => chromeFor(bangla, 'Sent', 'পাঠানো হয়েছে'),
  'Queued' => chromeFor(bangla, 'Queued', 'সারিতে আছে'),
  'Review required' => chromeFor(bangla, 'Review required', 'পর্যালোচনা দরকার'),
  _ => null,
};

/// TalkBack wording for [inboxDeliveryLabel]: `Sent` alone
/// reads as delivered, so the announcement keeps the MB14
/// boundary (server accepted ≠ recipient delivery), matching
/// `lifecycleSemantics` in `m04/message_lifecycle.dart`.
String? inboxDeliverySemanticsLabel(String? raw, {bool bangla = false}) =>
    switch (raw) {
      'Sent' => chromeFor(
        bangla,
        'Sent — accepted by server, not yet confirmed delivered',
        'পাঠানো হয়েছে — সার্ভার গ্রহণ করেছে, '
            'পৌঁছানো এখনো নিশ্চিত নয়',
      ),
      'Queued' => chromeFor(
        bangla,
        'Queued on this phone, not yet sent',
        'এই ফোনে সারিতে আছে, এখনো পাঠানো হয়নি',
      ),
      'Review required' => chromeFor(
        bangla,
        'Review required — not sent yet',
        'পর্যালোচনা দরকার — এখনো পাঠানো হয়নি',
      ),
      _ => null,
    };

/// MA86 — scheduled-message state labels, picked at display time.
///
/// [state] is the `ScheduledState` name from `m04/scheduled.dart`
/// (passed as a string so this file does not import it — that
/// would cycle through attachments). English is byte-identical
/// to `scheduledStateLabel` (pinned by MA86 tests); an unknown
/// name renders the unknown-state copy, never the raw value and
/// never a sent/delivered claim. Before MA86 the scheduled list
/// rendered the English label even in Bangla chrome.
String scheduledStateLabelFor(String state, {bool bangla = false}) =>
    switch (state) {
      'pending' => chromeFor(
        bangla,
        'Scheduled on the server — not sent yet',
        'সার্ভারে নির্ধারিত — এখনো পাঠানো হয়নি',
      ),
      'dueAwaitingDispatch' => chromeFor(
        bangla,
        'Time reached — awaiting server dispatch, not yet delivered',
        'সময় হয়ে গেছে — সার্ভারের পাঠানোর অপেক্ষায়, এখনো পৌঁছায়নি',
      ),
      'dispatchedConfirmed' => chromeFor(
        bangla,
        'Dispatched by server (recipient delivery not confirmed)',
        'সার্ভার পাঠিয়েছে (প্রাপকের কাছে পৌঁছানো নিশ্চিত নয়)',
      ),
      'failed' => chromeFor(
        bangla,
        'Failed — not sent',
        'ব্যর্থ — পাঠানো হয়নি',
      ),
      'cancelled' => chromeFor(
        bangla,
        'Cancelled — will not send',
        'বাতিল — পাঠানো হবে না',
      ),
      'localPreviewPending' => chromeFor(
        bangla,
        'Local preview — on this phone only, not sent',
        'লোকাল প্রিভিউ — শুধু এই ফোনে, পাঠানো হয়নি',
      ),
      'localPreviewDue' => chromeFor(
        bangla,
        'Local preview time reached — nothing was sent',
        'লোকাল প্রিভিউয়ের সময় হয়ে গেছে — কিছু পাঠানো হয়নি',
      ),
      'queuedOffline' => chromeFor(
        bangla,
        'Queued on this phone — not scheduled on the server yet; '
            'it will not send while offline',
        'এই ফোনে সারিতে আছে — এখনো সার্ভারে নির্ধারিত হয়নি; '
            'অফলাইনে থাকলে পাঠানো হবে না',
      ),
      _ => chromeFor(
        bangla,
        'Status unknown — not confirmed sent',
        'অবস্থা অজানা — পাঠানো নিশ্চিত নয়',
      ),
    };

/// MA86 — which time zone scheduled times are shown in.
///
/// `formatWhen` renders device-local wall time; before MA86
/// neither the picker nor the list said so, so a Dhaka user
/// travelling (or a server UTC instant) was ambiguous. The
/// Dhaka name is claimed only when the device zone name says
/// Dhaka — a bare UTC+06:00 offset is not proof of Dhaka.
/// Digits are Bengali in Bangla chrome, including the offset.
String scheduledTimeZoneLabel({
  required Duration offset,
  String? zoneName,
  bool bangla = false,
}) {
  final sign = offset.isNegative ? '-' : '+';
  final abs = offset.abs();
  final hh = (abs.inHours).toString().padLeft(2, '0');
  final mm = (abs.inMinutes % 60).toString().padLeft(2, '0');
  final utc = 'UTC$sign$hh:$mm';
  final name = zoneName?.trim() ?? '';
  if (name.contains('Dhaka')) {
    return chromeFor(
      bangla,
      'Times shown in Asia/Dhaka ($utc)',
      'সময় এশিয়া/ঢাকা (${bnDigits(utc)}) অনুযায়ী দেখানো হচ্ছে',
    );
  }
  // Device zone names are OS-provided; still bound them so a
  // malformed name is never echoed into the UI.
  final safeName = RegExp(r'^[A-Za-z0-9_+\-/ ]{1,40}$').hasMatch(name)
      ? name
      : null;
  if (safeName == null) {
    return chromeFor(
      bangla,
      "Times shown in this phone's time zone ($utc)",
      'সময় এই ফোনের সময় অঞ্চল (${bnDigits(utc)}) অনুযায়ী দেখানো হচ্ছে',
    );
  }
  return chromeFor(
    bangla,
    "Times shown in this phone's time zone ($safeName, $utc)",
    'সময় এই ফোনের সময় অঞ্চল (${bnDigits(safeName)}, '
        '${bnDigits(utc)}) অনুযায়ী দেখানো হচ্ছে',
  );
}

/// MA88 — backend meetup panel labels, picked at display time.
///
/// The flag-off panel (the only state reachable in this build:
/// `b05` stays off) rendered English-only status/honesty copy,
/// so a Bangla user met the preview/not-shared boundary in
/// English — the MA85 gap. [state] is the `MeetupBackendState`
/// name (string, so this file does not import the backend
/// panel). English is byte-identical to
/// `syntheticMeetupBackendLabel` /
/// `meetupBackendUnavailableLabel` / the previous
/// `MeetupBackendController.statusLabel` (pinned by MA88
/// tests); an unknown state renders the generic failure copy,
/// never the raw value and never a shared/live claim.
String meetupBackendStatusLabel(String state, {bool bangla = false}) =>
    switch (state) {
      'disabled' => chromeFor(
        bangla,
        'Local synthetic meetups — backend meetup sync is off in '
            'this build',
        'লোকাল কৃত্রিম মিটআপ — এই বিল্ডে ব্যাকএন্ড মিটআপ সিঙ্ক বন্ধ আছে',
      ),
      'unavailable' => chromeFor(
        bangla,
        'Backend meetups unavailable — nothing was sent or saved '
            'on the server',
        'ব্যাকএন্ড মিটআপ পাওয়া যাচ্ছে না — সার্ভারে কিছু পাঠানো বা '
            'সংরক্ষণ হয়নি',
      ),
      'loading' => chromeFor(
        bangla,
        'Loading backend meetups…',
        'ব্যাকএন্ড মিটআপ লোড হচ্ছে…',
      ),
      'ready' => chromeFor(
        bangla,
        'Backend meetups (lab/synthetic server)',
        'ব্যাকএন্ড মিটআপ (ল্যাব/কৃত্রিম সার্ভার)',
      ),
      _ => chromeFor(
        bangla,
        'Backend meetups failed — nothing was changed on the server',
        'ব্যাকএন্ড মিটআপ ব্যর্থ হয়েছে — সার্ভারে কিছু বদলানো হয়নি',
      ),
    };

/// MA88 — panel honesty line under the status, both languages.
///
/// Flag-off ([enabled] false, the shipped state): preview-only
/// and not shared, matching the local synthetic meetups above
/// it. Lab-enabled: the meetups really are on the synthetic
/// server, so "not shared" would be a lie — instead the line
/// keeps the member-only location rule and the server-readable
/// (not encrypted) title/location boundary from the MB18
/// contract. Location is member-only in both variants.
String meetupBackendHonestyLabel({
  bool bangla = false,
  required bool enabled,
}) => enabled
    ? chromeFor(
        bangla,
        'Lab/synthetic preview — a meetup location is shown to '
            'group members only, and title and location are '
            'readable by the server and are not encrypted.',
        'ল্যাব/কৃত্রিম প্রিভিউ — মিটআপের অবস্থান শুধু গ্রুপের '
            'সদস্যদের দেখানো হয়, এবং শিরোনাম ও অবস্থান সার্ভার '
            'পড়তে পারে ও এনক্রিপ্ট করা নয়।',
      )
    : chromeFor(
        bangla,
        'Preview only — backend meetups are not shared in this '
            'build. A meetup location is shown to group members '
            'only.',
        'শুধু প্রিভিউ — এই বিল্ডে ব্যাকএন্ড মিটআপ শেয়ার হয় না। '
            'মিটআপের অবস্থান শুধু গ্রুপের সদস্যদের দেখানো হয়।',
      );

/// MA88 — retained backend-meetup error, rendered at display
/// time. The controller stores the English sentence at capture
/// time (`MeetupBackendUnavailable.message` / `_safeError`);
/// the known sentences map to Bangla here so a language switch
/// re-renders correctly. English is byte-identical for every
/// known sentence. Anything unknown — raw server text, a new
/// message, null — renders generic copy in BOTH languages:
/// the raw value is never echoed (MA62 rule).
String meetupBackendErrorLabel(String? error, {bool bangla = false}) {
  final bn = switch (error) {
    'Local synthetic meetups — backend meetup sync is off in '
        'this build' =>
      'লোকাল কৃত্রিম মিটআপ — এই বিল্ডে ব্যাকএন্ড মিটআপ সিঙ্ক বন্ধ আছে',
    'Backend meetups unavailable — nothing was sent or saved '
        'on the server' =>
      'ব্যাকএন্ড মিটআপ পাওয়া যাচ্ছে না — সার্ভারে কিছু পাঠানো বা '
          'সংরক্ষণ হয়নি',
    'Backend meetups failed — nothing was changed' =>
      'ব্যাকএন্ড মিটআপ ব্যর্থ হয়েছে — কিছু বদলানো হয়নি',
    'Backend meetups failed — nothing was changed on the server' =>
      'ব্যাকএন্ড মিটআপ ব্যর্থ হয়েছে — সার্ভারে কিছু বদলানো হয়নি',
    'Missing room' => 'রুম পাওয়া যায়নি — কিছু বদলানো হয়নি',
    'Missing meetup id' => 'মিটআপের পরিচয় পাওয়া যায়নি — কিছু বদলানো হয়নি',
    'Invalid meetup clientId' => 'মিটআপের অনুরোধটি ঠিক নয় — কিছু বদলানো হয়নি',
    'Meetup start must be in the future' => 'মিটআপের সময় ভবিষ্যতে হতে হবে',
    'Meetup start must be within one year' =>
      'মিটআপের সময় এক বছরের মধ্যে হতে হবে',
    'Meetup title must not contain control characters' =>
      'মিটআপের শিরোনামে নিয়ন্ত্রণ অক্ষর থাকা যাবে না',
    'Meetup title must be at most 120 characters' =>
      'মিটআপের শিরোনাম সর্বোচ্চ ১২০ অক্ষরের হতে হবে',
    'Meetup location must not contain control characters' =>
      'মিটআপের অবস্থানে নিয়ন্ত্রণ অক্ষর থাকা যাবে না',
    'Meetup location must be at most 200 characters' =>
      'মিটআপের অবস্থান সর্বোচ্চ ২০০ অক্ষরের হতে হবে',
    'Malformed meetup entry' =>
      'মিটআপের তথ্য ঠিকভাবে পড়া যায়নি — কিছু বদলানো হয়নি',
    'Malformed meetup create response — not treating it as created' =>
      'মিটআপ তৈরির উত্তর ঠিকভাবে পড়া যায়নি — তৈরি হয়েছে বলে '
          'ধরা হয়নি',
    'Malformed meetup list response' =>
      'মিটআপের তালিকা ঠিকভাবে পড়া যায়নি — কিছু বদলানো হয়নি',
    'Malformed meetup RSVP response' =>
      'মিটআপে যাওয়ার উত্তর ঠিকভাবে পড়া যায়নি — কিছু বদলানো হয়নি',
    'Malformed meetup cancel response' =>
      'মিটআপ বাতিলের উত্তর ঠিকভাবে পড়া যায়নি — কিছু বদলানো হয়নি',
    _ => null,
  };
  if (bn == null) {
    return chromeFor(
      bangla,
      'Backend meetups failed — nothing was changed',
      'ব্যাকএন্ড মিটআপ ব্যর্থ হয়েছে — কিছু বদলানো হয়নি',
    );
  }
  return bangla ? bn : error!;
}

/// MA91 — connected-menu + linked-plan labels, display time.
///
/// The connected conversation's "More features" menu used its
/// English label as the dispatch value, so Bangla chrome still
/// showed (and announced) English prototype names; the linked
/// meetup card (`linkedPlan`, USB alpha) rendered its state,
/// RSVP choices and reminder in English only. Menu/choice
/// dispatch now uses stable keys and the label is picked when
/// the widget builds. English is byte-identical to the copy
/// those surfaces already showed; an unknown key/reminder
/// renders generic copy and is never echoed (MA62 rule).
/// Honesty boundaries stay in both languages: menu entries are
/// prototypes/synthetic/no-media, and a proposed plan is never
/// rendered as confirmed.

/// Connected-menu entry label by stable [key] (`scheduled`,
/// `saved`, `availability`, `voice`, `attachment`, `call`).
String connectedMenuLabel(String key, {bool bangla = false}) => switch (key) {
  'scheduled' => chromeFor(
    bangla,
    'Scheduled messages (Experimental)',
    'নির্ধারিত বার্তা (পরীক্ষামূলক)',
  ),
  'saved' => chromeFor(
    bangla,
    'Saved messages & Moments',
    'সংরক্ষিত বার্তা ও মুহূর্ত',
  ),
  'availability' => chromeFor(
    bangla,
    'Availability & quiet hours',
    'উপলব্ধতা ও নীরব সময়',
  ),
  'voice' => chromeFor(bangla, 'Voice note (synthetic)', 'ভয়েস নোট (কৃত্রিম)'),
  'attachment' => chromeFor(
    bangla,
    'Attachment (synthetic, no upload)',
    'সংযুক্তি (কৃত্রিম, আপলোড হয় না)',
  ),
  'call' => chromeFor(
    bangla,
    'Call signalling (no media)',
    'কল সিগন্যালিং (মিডিয়া নেই)',
  ),
  _ => chromeFor(bangla, 'Prototype', 'প্রোটোটাইপ'),
};

/// Prototype-entry dialog body for connected-menu entries that
/// open no real surface. English is byte-identical.
String connectedMenuPrototypeDetail({bool bangla = false}) => chromeFor(
  bangla,
  'Prototype entry point. This capability is not '
      'simulated as real here; see the marathon report '
      'for its checkpoint.',
  'প্রোটোটাইপ প্রবেশপথ। এই সুবিধাটি এখানে আসল বলে '
      'দেখানো হয় না; এর চেকপয়েন্টের জন্য ম্যারাথন '
      'রিপোর্ট দেখুন।',
);

/// Linked-plan state label. [reminder] is the English sentence
/// from `Meetup.reminder` (alpha package, wire-adjacent — not
/// edited here); the known sentences map at display time and
/// an unknown non-empty reminder renders generic "starting
/// soon" copy, never the raw value. A due reminder implies a
/// confirmed plan (package rule), so it wins over [confirmed];
/// proposed is never upgraded to confirmed.
String linkedPlanStateLabel({
  required bool confirmed,
  String reminder = '',
  bool bangla = false,
}) {
  if (reminder.isNotEmpty) {
    return switch (reminder) {
      'Starting within 10 minutes' => chromeFor(
        bangla,
        'Starting within 10 minutes',
        '১০ মিনিটের মধ্যে শুরু হচ্ছে',
      ),
      'Starting within 30 minutes' => chromeFor(
        bangla,
        'Starting within 30 minutes',
        '৩০ মিনিটের মধ্যে শুরু হচ্ছে',
      ),
      _ => chromeFor(bangla, 'Starting soon', 'শীঘ্রই শুরু হচ্ছে'),
    };
  }
  return confirmed
      ? chromeFor(bangla, 'Confirmed', 'নিশ্চিত করা হয়েছে')
      : chromeFor(bangla, 'Proposed', 'প্রস্তাবিত');
}

/// Linked-plan RSVP choice label by wire key (`yes`/`maybe`/
/// `no`). English matches the alpha `choices` map exactly;
/// the wire keys themselves are unchanged.
String linkedPlanChoiceLabel(String choice, {bool bangla = false}) =>
    switch (choice) {
      'yes' => chromeFor(bangla, 'Going', 'যাচ্ছি'),
      'maybe' => chromeFor(bangla, 'Maybe', 'হয়তো'),
      'no' => chromeFor(bangla, 'Can’t go', 'যেতে পারব না'),
      _ => chromeFor(bangla, 'RSVP', 'উত্তর দিন'),
    };

/// Linked-plan card action: going state vs RSVP entry.
String linkedPlanActionLabel({required bool going, bool bangla = false}) =>
    going
    ? chromeFor(bangla, 'Going ✓', 'যাচ্ছি ✓')
    : chromeFor(bangla, 'RSVP', 'উত্তর দিন');

/// Linked-plan owner/mute sheet actions. [key] is `confirm`,
/// `cancel`, `mute` or `unmute`; unknown keys are generic.
String linkedPlanSheetLabel(String key, {bool bangla = false}) => switch (key) {
  'confirm' => chromeFor(bangla, 'Confirm plan', 'পরিকল্পনা নিশ্চিত করুন'),
  'cancel' => chromeFor(bangla, 'Cancel plan', 'পরিকল্পনা বাতিল করুন'),
  'mute' => chromeFor(bangla, 'Mute reminders', 'রিমাইন্ডার নীরব করুন'),
  'unmute' => chromeFor(
    bangla,
    'Unmute reminders',
    'রিমাইন্ডারের নীরবতা তুলুন',
  ),
  _ => chromeFor(bangla, 'Plan actions', 'পরিকল্পনার কাজ'),
};

/// Attendee whose name is no longer known (left the group).
String linkedPlanFormerMemberLabel({bool bangla = false}) =>
    chromeFor(bangla, 'Former member', 'সাবেক সদস্য');

/// Bangla form of a `dhakaTime` label (`d/m/y · hh:mm Dhaka`):
/// Bengali digits and ঢাকা for the trailing zone name. Only
/// the trailing ` Dhaka` is replaced, so a plan title or name
/// containing the word survives; English is byte-identical.
String linkedPlanDhakaTimeLabel(String formatted, {bool bangla = false}) {
  if (!bangla) return formatted;
  final zoned = formatted.endsWith(' Dhaka')
      ? '${formatted.substring(0, formatted.length - 6)} ঢাকা'
      : formatted;
  return bnDigits(zoned);
}

/// MA103 — GroupMembers / banners / linkedSpaces remaining
/// English, rendered at display time.
///
/// The USB group-members sheet, the connected GroupMembers
/// screen, the top USB banner and the linked-spaces list still
/// hardcoded English (and the banner echoed the raw phone-link
/// status string). Labels below are picked when the widget
/// builds, so a language switch re-renders; English is
/// byte-identical to the copy those surfaces already showed
/// except where the old copy echoed a raw internal value
/// (phone status, room error code) — those now map known
/// values and render generic copy for anything unknown, in
/// both languages (MA62 rule). Honesty boundaries stay:
/// preview members/friends are fictional, the connected
/// surface is synthetic, reminders are in-app only.

/// Phone-link status for banners/profile. Known values keep
/// their English; an unknown internal status is never echoed.
String phoneLinkStatusLabel(String? status, {bool bangla = false}) =>
    switch (status) {
      'Live' => chromeFor(bangla, 'Live', 'লাইভ'),
      'Connecting' => chromeFor(bangla, 'Connecting', 'সংযোগ হচ্ছে'),
      'Reconnecting' => chromeFor(bangla, 'Reconnecting', 'আবার সংযোগ হচ্ছে'),
      'Rate limited' => chromeFor(bangla, 'Rate limited', 'হার সীমিত'),
      'Offline' => chromeFor(bangla, 'Offline', 'অফলাইন'),
      _ => chromeFor(bangla, 'Phone link', 'ফোনের সংযোগ'),
    };

/// Group-members label by stable [key]. Unknown keys render
/// generic copy and are never echoed.
String groupMembersLabel(String key, {bool bangla = false}) => switch (key) {
  'title' => chromeFor(bangla, 'Group members', 'গ্রুপের সদস্যরা'),
  'you' => chromeFor(bangla, 'You', 'আপনি'),
  'owner' => chromeFor(bangla, 'Owner', 'মালিক'),
  'member' => chromeFor(bangla, 'Member', 'সদস্য'),
  'ownerYou' => chromeFor(bangla, 'Owner · You', 'মালিক · আপনি'),
  'thisPerson' => chromeFor(bangla, 'this person', 'এই ব্যক্তিকে'),
  'leave' => chromeFor(bangla, 'Leave', 'ছেড়ে যান'),
  'remove' => chromeFor(bangla, 'Remove', 'সরিয়ে দিন'),
  'leaveGroup' => chromeFor(bangla, 'Leave group', 'গ্রুপ ছেড়ে যান'),
  'leaveGroupTitle' => chromeFor(bangla, 'Leave group?', 'গ্রুপ ছেড়ে যাবেন?'),
  'memberActions' => chromeFor(bangla, 'Member actions', 'সদস্যের কাজ'),
  'makeOwner' => chromeFor(bangla, 'Make owner', 'মালিক করুন'),
  'removeMember' => chromeFor(bangla, 'Remove member', 'সদস্য সরিয়ে দিন'),
  'addById' => chromeFor(
    bangla,
    'Add member by account ID',
    'অ্যাকাউন্ট আইডি দিয়ে সদস্য যোগ করুন',
  ),
  'addMember' => chromeFor(bangla, 'Add member', 'সদস্য যোগ করুন'),
  'onlyOwnerManage' => chromeFor(
    bangla,
    'Only the group owner can add, remove or transfer ownership.',
    'শুধু গ্রুপের মালিকই সদস্য যোগ, সরানো বা মালিকানা হস্তান্তর করতে পারেন।',
  ),
  'youAreOwner' => chromeFor(
    bangla,
    'You are the owner. Only the owner can remove members or '
        'transfer ownership; the server enforces this.',
    'আপনি মালিক। শুধু মালিকই সদস্য সরাতে বা মালিকানা হস্তান্তর '
        'করতে পারেন; সার্ভার এটি কার্যকর করে।',
  ),
  'onlyOwnerRemove' => chromeFor(
    bangla,
    'Only the group owner can remove members or transfer '
        'ownership. You can leave at any time.',
    'শুধু গ্রুপের মালিকই সদস্য সরাতে বা মালিকানা হস্তান্তর করতে '
        'পারেন। আপনি যেকোনো সময় ছেড়ে যেতে পারেন।',
  ),
  'closesGroup' => chromeFor(
    bangla,
    'This closes the group for everyone because fewer than '
        'three people will remain.',
    'এতে সবার জন্য গ্রুপটি বন্ধ হয়ে যাবে, কারণ তিনজনের কম '
        'মানুষ থাকবে।',
  ),
  'endsMeetup' => chromeFor(
    bangla,
    'This ends the current meetup and pauses pending '
        'messages for review.',
    'এতে বর্তমান মিটআপ শেষ হবে এবং অপেক্ষমাণ বার্তাগুলো '
        'পর্যালোচনার জন্য থামানো হবে।',
  ),
  'previewFictional' => chromeFor(
    bangla,
    'Local preview · fictional members',
    'লোকাল প্রিভিউ · কাল্পনিক সদস্যরা',
  ),
  'labSynthetic' => chromeFor(
    bangla,
    'Network Lab · connected (synthetic)',
    'নেটওয়ার্ক ল্যাব · সংযুক্ত (কৃত্রিম)',
  ),
  _ => chromeFor(bangla, 'Group members', 'গ্রুপের সদস্যরা'),
};

/// Remove-member confirmation title naming [name] (a display
/// name, not an identifier). English is byte-identical.
String groupRemoveTitle(String name, {bool bangla = false}) =>
    bangla ? '$name-কে সরিয়ে দেবেন?' : 'Remove $name?';

/// Group-members action outcome by stable [key], chosen at
/// display time from the retained key — never a finished
/// English sentence captured when the action ran. A failure
/// keeps the honest "state unchanged" boundary and never
/// echoes the raw room error code. Unknown keys are generic.
String groupMembersNotice(String? key, {bool bangla = false}) => switch (key) {
  'removed' => chromeFor(
    bangla,
    'Member removed.',
    'সদস্য সরিয়ে দেওয়া হয়েছে।',
  ),
  'transferred' => chromeFor(
    bangla,
    'Ownership transferred.',
    'মালিকানা হস্তান্তর করা হয়েছে।',
  ),
  'added' => chromeFor(bangla, 'Member added.', 'সদস্য যোগ করা হয়েছে।'),
  'left' => chromeFor(bangla, 'You left the group.', 'আপনি গ্রুপ ছেড়ে গেছেন।'),
  'failed' => chromeFor(
    bangla,
    'Action failed. State unchanged.',
    'কাজটি ব্যর্থ হয়েছে। অবস্থা বদলায়নি।',
  ),
  _ => chromeFor(
    bangla,
    'Action finished. Check the group again.',
    'কাজ শেষ হয়েছে। গ্রুপটি আবার দেখুন।',
  ),
};

/// Connected-friends label/notice by stable [key] (same
/// screen family as GroupMembers; notices were capture-time
/// English). Unknown keys render generic copy, never echoed.
/// Honesty stays: preview friends are fictional, blocking
/// closes the direct chat but shared groups remain, and
/// unblocking does not restore the old chat.
String connectedFriendsLabel(
  String key, {
  bool bangla = false,
}) => switch (key) {
  'title' => chromeFor(bangla, 'Friends', 'বন্ধুরা'),
  'previewFictional' => chromeFor(
    bangla,
    'Local preview · fictional friends only',
    'লোকাল প্রিভিউ · শুধু কাল্পনিক বন্ধুরা',
  ),
  'labSynthetic' => chromeFor(
    bangla,
    'Network Lab · connected (synthetic). Blocking closes '
        'the direct chat; shared groups remain. Unblocking '
        'allows a new invite, it does not restore the old chat.',
    'নেটওয়ার্ক ল্যাব · সংযুক্ত (কৃত্রিম)। ব্লক করলে সরাসরি '
        'চ্যাট বন্ধ হয়; যৌথ গ্রুপগুলো থাকে। আনব্লক করলে নতুন '
        'আমন্ত্রণ দেওয়া যায়, পুরনো চ্যাট ফিরে আসে না।',
  ),
  'createInvite' => chromeFor(
    bangla,
    'Create friend invite',
    'বন্ধুর আমন্ত্রণ তৈরি করুন',
  ),
  'inviteCode' => chromeFor(
    bangla,
    'Friend invitation code',
    'বন্ধুর আমন্ত্রণ কোড',
  ),
  'acceptInvite' => chromeFor(bangla, 'Accept invite', 'আমন্ত্রণ গ্রহণ করুন'),
  'block' => chromeFor(bangla, 'Block', 'ব্লক করুন'),
  'blockedTitle' => chromeFor(bangla, 'Blocked', 'ব্লক করা'),
  'unblock' => chromeFor(bangla, 'Unblock', 'আনব্লক করুন'),
  'inviteFailed' => chromeFor(
    bangla,
    'Could not create an invite.',
    'আমন্ত্রণ তৈরি করা যায়নি।',
  ),
  'inviteCreated' => chromeFor(
    bangla,
    'Invite created (single use).',
    'আমন্ত্রণ তৈরি হয়েছে (একবার ব্যবহারযোগ্য)।',
  ),
  'friendAdded' => chromeFor(bangla, 'Friend added.', 'বন্ধু যোগ করা হয়েছে।'),
  'inviteUnavailable' => chromeFor(
    bangla,
    'Invite expired, used or unavailable.',
    'আমন্ত্রণের মেয়াদ শেষ, ব্যবহৃত বা পাওয়া যাচ্ছে না।',
  ),
  'blockedNotice' => chromeFor(
    bangla,
    'Blocked. Direct chat closed; shared groups remain.',
    'ব্লক করা হয়েছে। সরাসরি চ্যাট বন্ধ; যৌথ গ্রুপগুলো থাকে।',
  ),
  'blockFailed' => chromeFor(bangla, 'Block failed.', 'ব্লক করা যায়নি।'),
  'unblockedNotice' => chromeFor(
    bangla,
    'Unblocked. A new invite is needed.',
    'আনব্লক করা হয়েছে। নতুন আমন্ত্রণ লাগবে।',
  ),
  'unblockFailed' => chromeFor(bangla, 'Unblock failed.', 'আনব্লক করা যায়নি।'),
  _ => chromeFor(bangla, 'Friends', 'বন্ধুরা'),
};

/// Linked-spaces (USB meetup list + propose flow) label by
/// stable [key]. Unknown keys render generic copy. Honesty
/// stays: Dhaka time is labelled, reminders are in-app only,
/// and a queued change is never claimed shared/sent.
String linkedSpacesLabel(String key, {bool bangla = false}) => switch (key) {
  'noMeetups' => chromeFor(
    bangla,
    'No upcoming meetups. Open a group to suggest a time.',
    'আসন্ন কোনো মিটআপ নেই। সময় প্রস্তাব করতে একটি গ্রুপ খুলুন।',
  ),
  'dhakaReminders' => chromeFor(
    bangla,
    'Times use Dhaka local time. Reminders appear in the app only.',
    'সময় ঢাকার স্থানীয় সময়ে। রিমাইন্ডার শুধু অ্যাপেই দেখা যায়।',
  ),
  'queueFailed' => chromeFor(
    bangla,
    'Could not queue this change. Check group membership and storage.',
    'এই পরিবর্তনটি সারিতে রাখা যায়নি। গ্রুপের সদস্যপদ ও '
        'স্টোরেজ দেখুন।',
  ),
  'dateHelp' => chromeFor(
    bangla,
    'Meetup date · Dhaka',
    'মিটআপের তারিখ · ঢাকা',
  ),
  'timeHelp' => chromeFor(bangla, 'Meetup time · Dhaka', 'মিটআপের সময় · ঢাকা'),
  'futureTime' => chromeFor(
    bangla,
    'Choose a future time in Dhaka.',
    'ঢাকায় ভবিষ্যতের একটি সময় বেছে নিন।',
  ),
  'planTitle' => chromeFor(bangla, 'Plan a meetup', 'মিটআপ পরিকল্পনা করুন'),
  'meetupName' => chromeFor(bangla, 'Meetup name', 'মিটআপের নাম'),
  'suggestPlan' => chromeFor(bangla, 'Suggest plan', 'পরিকল্পনা প্রস্তাব করুন'),
  _ => chromeFor(bangla, 'Meetups', 'মিটআপ'),
};
