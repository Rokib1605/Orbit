import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../chrome_l10n.dart';
import '../../core/l10n.dart';
import '../components/design.dart';

/// Injectable authentication contract. ChatGPT's backend implements
/// this; the UI never talks to a server directly.
abstract interface class AuthGateway {
  Future<AuthResult> signIn({
    required String identifier,
    required String secret,
  });
  Future<AuthResult> createAccount({
    required String email,
    required String phone,
    required String secret,
  });
  Future<AuthResult> sendOtp({required String destination});
  Future<AuthResult> verifyOtp({
    required String destination,
    required String code,
  });
  Future<AuthResult> passkeySignIn();
  Future<AuthResult> recover({required String identifier});
  Future<bool> usernameAvailable(String username);
  Future<AuthResult> completeProfile({
    required String username,
    required String displayName,
    required String bio,
    required int avatarIndex,
  });
  Future<void> signOut();
}

enum AuthError {
  invalidCredentials,
  accountExists,
  rateLimited,
  unavailable,
  networkUnavailable,
  expiredOtp,
  wrongOtp,
  usernameTaken,
  cancelled,
  // MA77: honest not-configured states as codes, so callers do
  // not need to pass a finished display string in `message`.
  providerNotConfigured,
  passkeyUnavailable,
  unknown,
}

class AuthResult {
  final bool ok;
  final AuthError? error;
  final String? message;
  const AuthResult.ok() : ok = true, error = null, message = null;
  const AuthResult.fail(this.error, [this.message]) : ok = false;

  // MA77: `message` may carry raw server text; it is never
  // echoed. Copy is rendered from [error] at display time so a
  // language switch retranslates it. The only exception is an
  // exact-match allowlist of known local honest-state strings
  // still constructed in m04/account.dart (outside MA77
  // ownership); those map to localized copy below and should
  // migrate to providerNotConfigured/passkeyUnavailable.
  static const _knownLocalMessages = <String, (String, String)>{
    'Verified provider is not configured in this build. '
        'No verified sign-in was performed.': (
      'Verified provider is not configured in this build. '
          'No verified sign-in was performed.',
      'এই বিল্ডে যাচাইকৃত প্রদানকারী কনফিগার করা নেই। '
          'কোনো যাচাইকৃত সাইন ইন হয়নি।',
    ),
    'Passkey prototype — not verified. No credential was used.': (
      'Passkey prototype — not verified. No credential was used.',
      'পাসকি প্রোটোটাইপ — যাচাইকৃত নয়। কোনো পরিচয়পত্র ব্যবহার হয়নি।',
    ),
    'Passkey preview only — no credential was used.': (
      'Passkey preview only — no credential was used.',
      'শুধু পাসকি প্রিভিউ — কোনো পরিচয়পত্র ব্যবহার হয়নি।',
    ),
  };

  String get display => displayFor();

  /// MA77: display-time copy in English/Bangla. Unknown errors
  /// and unrecognized [message] text render generic copy only.
  String displayFor({bool bangla = false}) {
    final known = _knownLocalMessages[message];
    if (known != null) return bangla ? known.$2 : known.$1;
    return switch (error) {
      AuthError.invalidCredentials =>
        bangla
            ? 'তথ্য মেলেনি। দেখে আবার চেষ্টা করুন।'
            : 'Invalid credentials. Check and try again.',
      AuthError.accountExists =>
        bangla
            ? 'এই পরিচয়ে ইতিমধ্যে একটি অ্যাকাউন্ট আছে। '
                  'সাইন ইন করুন — ইমেইল দিয়ে অ্যাকাউন্ট কখনো মেলানো হয় না।'
            : 'An account already exists for this provider identity. '
                  'Sign in instead — accounts are never merged by email.',
      AuthError.rateLimited =>
        bangla
            ? 'অনেকবার চেষ্টা হয়েছে। একটু অপেক্ষা করে আবার চেষ্টা করুন।'
            : 'Too many attempts. Wait a moment and try again.',
      AuthError.unavailable =>
        bangla
            ? 'এই বিল্ডে এখনো সাইন ইন পাওয়া যাচ্ছে না।'
            : 'Sign-in is not available in this build yet.',
      AuthError.networkUnavailable =>
        bangla
            ? 'নেটওয়ার্ক পাওয়া যাচ্ছে না। সংযোগ দেখুন।'
            : 'Network unavailable. Check your connection.',
      AuthError.expiredOtp =>
        bangla
            ? 'কোডটির মেয়াদ শেষ। নতুন একটি চান।'
            : 'That code expired. Request a new one.',
      AuthError.wrongOtp =>
        bangla ? 'ভুল কোড। আবার চেষ্টা করুন।' : 'Wrong code. Try again.',
      AuthError.usernameTaken =>
        bangla
            ? 'এই ব্যবহারকারীর নামটি নেওয়া হয়েছে।'
            : 'That username is taken.',
      AuthError.cancelled => bangla ? 'বাতিল করা হয়েছে।' : 'Cancelled.',
      AuthError.providerNotConfigured =>
        bangla
            ? 'এই বিল্ডে যাচাইকৃত প্রদানকারী কনফিগার করা নেই। '
                  'কোনো যাচাইকৃত সাইন ইন হয়নি।'
            : 'Verified provider is not configured in this build. '
                  'No verified sign-in was performed.',
      AuthError.passkeyUnavailable =>
        bangla
            ? 'শুধু পাসকি প্রিভিউ — কোনো পরিচয়পত্র ব্যবহার হয়নি।'
            : 'Passkey preview only — no credential was used.',
      _ =>
        bangla
            ? 'কিছু একটা ভুল হয়েছে। আবার চেষ্টা করুন।'
            : 'Something went wrong. Retry.',
    };
  }
}

/// Clearly labelled MOCK adapter for preview + tests only.
/// No real authentication, no SMS, no stored passwords, no endpoints.
/// Preview rules: OTP `123456` works, `000000` is expired, other
/// codes are wrong; usernames `adda`/`orbit`/`admin`/`rokib` are taken;
/// identifier containing `offline` simulates network failure.
class MockAuthAdapter implements AuthGateway {
  final Duration delay;
  const MockAuthAdapter({this.delay = const Duration(milliseconds: 450)});

  Future<AuthResult> _run(FutureOr<AuthResult> Function() f) async {
    await Future<void>.delayed(delay);
    return f();
  }

  bool _offline(String s) => s.toLowerCase().contains('offline');

  @override
  Future<AuthResult> signIn({
    required String identifier,
    required String secret,
  }) => _run(() {
    if (_offline(identifier)) {
      return const AuthResult.fail(AuthError.networkUnavailable);
    }
    if (secret.length < 6) {
      return const AuthResult.fail(AuthError.invalidCredentials);
    }
    return const AuthResult.ok();
  });

  @override
  Future<AuthResult> createAccount({
    required String email,
    required String phone,
    required String secret,
  }) => _run(() {
    if (_offline(email)) {
      return const AuthResult.fail(AuthError.networkUnavailable);
    }
    return const AuthResult.ok();
  });

  @override
  Future<AuthResult> sendOtp({required String destination}) => _run(
    () => _offline(destination)
        ? const AuthResult.fail(AuthError.networkUnavailable)
        : const AuthResult.ok(),
  );

  @override
  Future<AuthResult> verifyOtp({
    required String destination,
    required String code,
  }) => _run(
    () => switch (code) {
      '123456' => const AuthResult.ok(),
      '000000' => const AuthResult.fail(AuthError.expiredOtp),
      _ => const AuthResult.fail(AuthError.wrongOtp),
    },
  );

  @override
  Future<AuthResult> passkeySignIn() =>
      _run(() => const AuthResult.fail(AuthError.passkeyUnavailable));

  @override
  Future<AuthResult> recover({required String identifier}) => _run(
    () => _offline(identifier)
        ? const AuthResult.fail(AuthError.networkUnavailable)
        : const AuthResult.ok(),
  );

  @override
  Future<bool> usernameAvailable(String username) async {
    await Future<void>.delayed(delay);
    const reserved = {'adda', 'orbit', 'admin', 'rokib'};
    return !reserved.contains(username.toLowerCase());
  }

  @override
  Future<AuthResult> completeProfile({
    required String username,
    required String displayName,
    required String bio,
    required int avatarIndex,
  }) => _run(() => const AuthResult.ok());

  @override
  Future<void> signOut() async {}
}

/// Validation helpers (pure, unit-tested).
///
/// MA77: the `*Code` variants return a stable error key that
/// the UI retains and renders via `errorCodeMessage` at display
/// time, so a language switch retranslates a shown validation
/// error. The string variants remain for existing callers/tests
/// and render the same English copy.
abstract final class AuthValidation {
  static String? emailCode(String v) =>
      RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(v.trim())
      ? null
      : 'auth_invalid_email';

  static String? email(String v) =>
      emailCode(v) == null ? null : errorCodeMessage(emailCode(v));

  /// Bangladesh mobile: +8801XXXXXXXXX or 01XXXXXXXXX.
  static String? bdPhoneCode(String v) {
    final digits = v.replaceAll(RegExp(r'[\s-]'), '');
    return RegExp(r'^(\+880|880|0)1[3-9]\d{8}$').hasMatch(digits)
        ? null
        : 'auth_invalid_bd_phone';
  }

  static String? bdPhone(String v) =>
      bdPhoneCode(v) == null ? null : errorCodeMessage(bdPhoneCode(v));

  static String? usernameCode(String v) =>
      RegExp(r'^[a-z][a-z0-9_]{2,19}$').hasMatch(v)
      ? null
      : 'auth_invalid_username';

  static String? username(String v) =>
      usernameCode(v) == null ? null : errorCodeMessage(usernameCode(v));

  static String? passwordCode(String v) =>
      v.length >= 8 ? null : 'auth_invalid_password';

  static String? password(String v) =>
      passwordCode(v) == null ? null : errorCodeMessage(passwordCode(v));

  static String? otpCode(String v) =>
      RegExp(r'^\d{6}$').hasMatch(v) ? null : 'auth_invalid_otp';

  static String? otp(String v) =>
      otpCode(v) == null ? null : errorCodeMessage(otpCode(v));
}

enum _Step { welcome, create, signIn, otp, recovery, username, profile, done }

/// Backend-ready account flow. [onAuthenticated] fires after mock or
/// real sign-in + profile completion; [onSkipPreview] enters the
/// local preview without an account.
class AuthFlow extends StatefulWidget {
  final AuthGateway gateway;
  final VoidCallback onAuthenticated;
  final VoidCallback onSkipPreview;

  /// MA78: reported when the welcome language chips are used,
  /// so the caller can persist the pick. The pick applies to
  /// this flow immediately either way (the chips previously
  /// only toggled their own selected state and every label,
  /// including the honest-state footer, stayed English).
  final ValueChanged<String>? onLanguageChanged;
  const AuthFlow({
    super.key,
    required this.gateway,
    required this.onAuthenticated,
    required this.onSkipPreview,
    this.onLanguageChanged,
  });

  @override
  State<AuthFlow> createState() => _AuthFlowState();
}

class _AuthFlowState extends State<AuthFlow> {
  _Step _step = _Step.welcome;
  bool _busy = false;
  // MA77: validation error retained as a key, rendered in
  // build via localizedErrorCode (retranslates on switch).
  String? _errorCode;
  // MA61: coded auth failure retained for display-time copy.
  AuthResult? _errorResult;
  final _email = TextEditingController();
  final _phone = TextEditingController();
  final _secret = TextEditingController();
  final _otp = TextEditingController();
  final _username = TextEditingController();
  final _displayName = TextEditingController();
  final _bio = TextEditingController();
  int _avatar = 0;
  int _resendIn = 0;
  Timer? _timer;
  bool _creating = true;
  AppLanguage? _languageOverride;
  bool _showSecret = false;

  /// Effective entry language: the welcome-chip pick when made,
  /// otherwise the app chrome language the caller supplied.
  bool get _bangla =>
      _languageOverride?.usesBanglaChrome ??
      context.appLanguage.usesBanglaChrome;

  String _t(String en, String bn) => _bangla ? bn : en;

  void _pickLanguage(AppLanguage language) {
    setState(() => _languageOverride = language);
    widget.onLanguageChanged?.call(language.label);
  }

  @override
  void dispose() {
    _timer?.cancel();
    for (final c in [
      _email,
      _phone,
      _secret,
      _otp,
      _username,
      _displayName,
      _bio,
    ]) {
      c.dispose();
    }
    super.dispose();
  }

  Future<void> _act(Future<AuthResult> Function() f, _Step next) async {
    setState(() {
      _busy = true;
      _errorCode = null;
      _errorResult = null;
    });
    final r = await f();
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (r.ok) {
        _step = next;
      } else {
        _errorResult = r;
      }
    });
  }

  void _startResend() {
    _timer?.cancel();
    setState(() => _resendIn = 30);
    _timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted || _resendIn <= 1) {
        t.cancel();
        if (mounted) setState(() => _resendIn = 0);
      } else {
        setState(() => _resendIn--);
      }
    });
  }

  Widget _field(
    TextEditingController c,
    String label, {
    TextInputType? keyboard,
    bool obscure = false,
    String? prefix,
    String? helper,
    Iterable<String>? autofillHints,
    int maxLines = 1,
    List<TextInputFormatter>? formatters,
    ValueChanged<String>? onChanged,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: TextField(
      controller: c,
      keyboardType: keyboard,
      // MA78: show/hide toggle for the preview password, with
      // a localized tooltip; the field stays obscured by
      // default and the helper warns against a real password.
      obscureText: obscure && !_showSecret,
      maxLines: obscure ? 1 : maxLines,
      autofillHints: autofillHints,
      inputFormatters: formatters,
      onChanged: onChanged,
      decoration: InputDecoration(
        labelText: label,
        prefixText: prefix,
        helperText: helper,
        helperMaxLines: 3,
        suffixIcon: obscure
            ? IconButton(
                constraints: const BoxConstraints(minWidth: 48, minHeight: 48),
                tooltip: _showSecret
                    ? _t('Hide password', 'পাসওয়ার্ড লুকান')
                    : _t('Show password', 'পাসওয়ার্ড দেখান'),
                onPressed: () => setState(() => _showSecret = !_showSecret),
                icon: Icon(
                  _showSecret
                      ? Icons.visibility_off_outlined
                      : Icons.visibility_outlined,
                ),
              )
            : null,
      ),
    ),
  );

  Widget _shell(String title, String subtitle, List<Widget> children) =>
      Scaffold(
        body: SafeArea(
          child: ListView(
            // MA78: fresh scroll position per step — the
            // ListView otherwise kept the previous step's
            // offset, so at large text the next step opened
            // mid-page with its heading off-screen/unbuilt.
            key: ValueKey(_step),
            padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
            children: [
              Row(
                children: [
                  if (_step != _Step.welcome)
                    IconButton(
                      constraints: const BoxConstraints(
                        minWidth: 48,
                        minHeight: 48,
                      ),
                      tooltip: _t('Back', 'পেছনে'),
                      onPressed: _busy
                          ? null
                          : () => setState(() => _step = _Step.welcome),
                      icon: const Icon(Icons.arrow_back),
                    ),
                  const OrbitLogo(size: 44),
                  const SizedBox(width: 10),
                  const Text(
                    'Adda',
                    style: TextStyle(
                      fontWeight: FontWeight.w900,
                      letterSpacing: -.4,
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 20),
              // MA67: step title is a heading.
              Semantics(
                header: true,
                child: Text(
                  title,
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                subtitle,
                style: TextStyle(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 18),
              if (_errorCode != null || _errorResult != null)
                Container(
                  margin: const EdgeInsets.only(bottom: 16),
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: OrbitColors.coral.withValues(alpha: .16),
                    borderRadius: BorderRadius.circular(14),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.error_outline, color: OrbitColors.coral),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Semantics(
                          liveRegion: true,
                          child: Text(
                            _errorResult?.displayFor(bangla: _bangla) ??
                                errorCodeMessage(_errorCode, bangla: _bangla),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ...children,
              const SizedBox(height: 18),
              Text(
                _t(
                  'Preview sign-in — not verified identity. '
                      'Mock authentication: no real account, SMS, '
                      'password storage or upload.',
                  'প্রিভিউ সাইন ইন — যাচাইকৃত পরিচয় নয়। মক '
                      'প্রমাণীকরণ: আসল অ্যাকাউন্ট, SMS, পাসওয়ার্ড '
                      'সংরক্ষণ বা আপলোড নেই।',
                ),
                textAlign: TextAlign.center,
                // MA78: onSurfaceVariant, not mutedDark — the
                // honest-state footer was ~2:1 on the light
                // theme and effectively unreadable there.
                style: TextStyle(
                  fontSize: 12,
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    // MA78: shrink decorative art at large text (360x720).
    final artScale = MediaQuery.textScalerOf(context).scale(1) > 1.5
        ? 0.65
        : 1.0;
    final outlinedStyle = OutlinedButton.styleFrom(
      minimumSize: const Size.fromHeight(54),
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(18)),
    );
    const textButtonStyle = ButtonStyle(
      minimumSize: WidgetStatePropertyAll(Size(48, 48)),
      padding: WidgetStatePropertyAll(
        EdgeInsets.symmetric(horizontal: 16, vertical: 12),
      ),
    );
    return switch (_step) {
      _Step.welcome => _shell(
        _t('Welcome to Adda', 'আড্ডায় স্বাগতম'),
        _t(
          'Preview sign-in — not verified identity. '
              'Create an account or sign in with the mock adapter.',
          'প্রিভিউ সাইন ইন — যাচাইকৃত পরিচয় নয়। মক অ্যাডাপ্টার '
              'দিয়ে অ্যাকাউন্ট তৈরি করুন বা সাইন ইন করুন।',
        ),
        [
          OrbitIllustration(OrbitScene.friends, height: 132 * artScale),
          const SizedBox(height: 16),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final lang in const [
                AppLanguage.english,
                AppLanguage.bangla,
              ])
                ChoiceChip(
                  label: Text(lang.label),
                  // MA78: >=48dp tall target + a pick that
                  // actually retranslates this flow.
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 12,
                  ),
                  selected: _bangla == lang.usesBanglaChrome,
                  onSelected: (_) => _pickLanguage(lang),
                ),
            ],
          ),
          const SizedBox(height: 12),
          OrbitButton(
            label: _t('Create account', 'অ্যাকাউন্ট তৈরি করুন'),
            onPressed: () => setState(() {
              _creating = true;
              _step = _Step.create;
            }),
          ),
          const SizedBox(height: 12),
          OutlinedButton(
            onPressed: () => setState(() {
              _creating = false;
              _step = _Step.signIn;
            }),
            style: outlinedStyle,
            child: Text(_t('Sign in', 'সাইন ইন'), textAlign: TextAlign.center),
          ),
          const SizedBox(height: 12),
          OutlinedButton(
            onPressed: null,
            style: outlinedStyle,
            child: Text(
              _t(
                'Verified provider — not configured in this build',
                'যাচাইকৃত প্রদানকারী — এই বিল্ডে কনফিগার করা নেই',
              ),
              textAlign: TextAlign.center,
            ),
          ),
          TextButton(
            onPressed: _busy
                ? null
                : () => _act(widget.gateway.passkeySignIn, _Step.done),
            style: textButtonStyle,
            child: Text(
              _t(
                'Use a passkey (prototype — not verified)',
                'পাসকি ব্যবহার করুন (প্রোটোটাইপ — যাচাইকৃত নয়)',
              ),
              textAlign: TextAlign.center,
            ),
          ),
          TextButton(
            onPressed: widget.onSkipPreview,
            style: textButtonStyle,
            child: Text(
              _t('Continue to local preview', 'লোকাল প্রিভিউতে যান'),
              textAlign: TextAlign.center,
            ),
          ),
        ],
      ),
      _Step.create => _shell(
        _t('Create account', 'অ্যাকাউন্ট তৈরি করুন'),
        _t(
          'Preview registration (synthetic only). Registration is closed by default outside the lab; new identities may be refused. Verified sign-in is not active yet; it would use the identity provider (OIDC) once configured.',
          'প্রিভিউ নিবন্ধন (শুধু কাল্পনিক)। ল্যাবের বাইরে নিবন্ধন '
              'ডিফল্টভাবে বন্ধ; নতুন পরিচয় প্রত্যাখ্যান হতে পারে। '
              'যাচাইকৃত সাইন ইন এখনো চালু নয়; কনফিগার হলে এটি '
              'পরিচয় প্রদানকারী (OIDC) ব্যবহার করবে।',
        ),
        [
          _field(
            _email,
            _t('Email', 'ইমেইল'),
            keyboard: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.email],
          ),
          _field(
            _phone,
            _t('Phone number', 'ফোন নম্বর'),
            keyboard: TextInputType.phone,
            prefix: '+880 ',
            autofillHints: const [AutofillHints.telephoneNumber],
          ),
          _field(
            _secret,
            _t('Password', 'পাসওয়ার্ড'),
            obscure: true,
            helper: _t(
              'Preview only — do not enter a real password.',
              'শুধু প্রিভিউ — আসল পাসওয়ার্ড দেবেন না।',
            ),
          ),
          Text(
            _t(
              'Preview only: no published Terms or Privacy Policy '
                  'yet, and no real account is created. Synthetic preview '
                  'data only until verified identity and encryption '
                  'gates pass.',
              'শুধু প্রিভিউ: এখনো প্রকাশিত শর্তাবলি বা গোপনীয়তা '
                  'নীতি নেই, এবং আসল অ্যাকাউন্ট তৈরি হয় না। যাচাইকৃত '
                  'পরিচয় ও এনক্রিপশনের ধাপ পাস না করা পর্যন্ত শুধু '
                  'কাল্পনিক প্রিভিউ ডেটা।',
            ),
            style: const TextStyle(fontSize: 12),
          ),
          const SizedBox(height: 12),
          OrbitButton(
            label: _t(
              'Continue with preview code',
              'প্রিভিউ কোড দিয়ে চালিয়ে যান',
            ),
            loading: _busy,
            onPressed: () {
              final err =
                  AuthValidation.emailCode(_email.text) ??
                  AuthValidation.bdPhoneCode('+880${_phone.text}') ??
                  AuthValidation.passwordCode(_secret.text);
              if (err != null) {
                setState(() => _errorCode = err);
                return;
              }
              _act(() async {
                final r = await widget.gateway.createAccount(
                  email: _email.text,
                  phone: '+880${_phone.text}',
                  secret: _secret.text,
                );
                if (r.ok) _startResend();
                return r;
              }, _Step.otp);
            },
          ),
        ],
      ),
      _Step.signIn => _shell(
        _t('Sign in', 'সাইন ইন'),
        _t(
          'Welcome back to Adda — preview sign-in, '
              'not verified identity.',
          'আবার আড্ডায় স্বাগতম — প্রিভিউ সাইন ইন, '
              'যাচাইকৃত পরিচয় নয়।',
        ),
        [
          _field(
            _email,
            _t('Email or phone', 'ইমেইল বা ফোন'),
            keyboard: TextInputType.emailAddress,
            autofillHints: const [AutofillHints.username],
          ),
          _field(
            _secret,
            _t('Password', 'পাসওয়ার্ড'),
            obscure: true,
            helper: _t(
              'Preview only — do not enter a real password.',
              'শুধু প্রিভিউ — আসল পাসওয়ার্ড দেবেন না।',
            ),
          ),
          OrbitButton(
            label: _t('Sign in', 'সাইন ইন'),
            loading: _busy,
            onPressed: () {
              if (_email.text.trim().isEmpty || _secret.text.isEmpty) {
                setState(() => _errorCode = 'auth_enter_credentials');
                return;
              }
              _act(
                () => widget.gateway.signIn(
                  identifier: _email.text,
                  secret: _secret.text,
                ),
                _Step.done,
              );
            },
          ),
          TextButton(
            onPressed: () => setState(() => _step = _Step.recovery),
            style: textButtonStyle,
            child: Text(
              _t(
                'Forgot password? Recover account',
                'পাসওয়ার্ড ভুলে গেছেন? অ্যাকাউন্ট পুনরুদ্ধার',
              ),
              textAlign: TextAlign.center,
            ),
          ),
        ],
      ),
      // MA78: was "Verify it is you" / "Verification code" /
      // "Resend code", which claimed identity verification and
      // a sent SMS/email the mock never performs. The code is
      // a printed preview code; checking it verifies nothing.
      _Step.otp => _shell(
        _t('Enter preview code', 'প্রিভিউ কোড দিন'),
        _t(
          'Enter the 6-digit preview code for +880${_phone.text}. '
              'No SMS or email code was sent, and this does not '
              'verify your identity. Preview code: 123456.',
          '+880${_phone.text}-এর জন্য ৬ সংখ্যার প্রিভিউ কোড দিন। '
              'কোনো SMS বা ইমেইল কোড পাঠানো হয়নি, এবং এতে আপনার '
              'পরিচয় যাচাই হয় না। প্রিভিউ কোড: 123456।',
        ),
        [
          _field(
            _otp,
            _t('Preview code', 'প্রিভিউ কোড'),
            keyboard: TextInputType.number,
            formatters: [
              FilteringTextInputFormatter.digitsOnly,
              LengthLimitingTextInputFormatter(6),
            ],
          ),
          OrbitButton(
            label: _t('Check preview code', 'প্রিভিউ কোড দেখুন'),
            loading: _busy,
            onPressed: () {
              final err = AuthValidation.otpCode(_otp.text);
              if (err != null) {
                setState(() => _errorCode = err);
                return;
              }
              _act(
                () => widget.gateway.verifyOtp(
                  destination: '+880${_phone.text}',
                  code: _otp.text,
                ),
                _creating ? _Step.username : _Step.done,
              );
            },
          ),
          TextButton(
            onPressed: _resendIn > 0 || _busy
                ? null
                : () => _act(() async {
                    final r = await widget.gateway.sendOtp(
                      destination: '+880${_phone.text}',
                    );
                    if (r.ok) _startResend();
                    return r;
                  }, _Step.otp),
            style: textButtonStyle,
            child: Text(
              _resendIn > 0
                  ? _t(
                      'Nothing is sent — timer restarts in ${_resendIn}s',
                      'কিছু পাঠানো হয় না — ${bnDigits('$_resendIn')} '
                          'সেকেন্ডে টাইমার আবার শুরু করা যাবে',
                    )
                  : _t(
                      'Restart timer (nothing is sent)',
                      'টাইমার আবার শুরু করুন (কিছু পাঠানো হয় না)',
                    ),
              textAlign: TextAlign.center,
            ),
          ),
        ],
      ),
      // MA78: recovery previously collected an identifier and
      // a mock "Start recovery" that silently succeeded back
      // to sign-in, under copy saying recovery is unavailable.
      // No identifier is collected and the action is disabled
      // until a reviewed ceremony exists.
      _Step.recovery => _shell(
        _t('Recover account', 'অ্যাকাউন্ট পুনরুদ্ধার'),
        _t(
          'Account recovery is not available yet in this preview — there is no email-only or SMS-only reset and no reviewed recovery ceremony has shipped. Encryption is not active yet, so there is no encrypted history to restore.',
          'এই প্রিভিউতে অ্যাকাউন্ট পুনরুদ্ধার এখনো পাওয়া যাচ্ছে '
              'না — শুধু ইমেইল বা শুধু SMS দিয়ে রিসেট নেই এবং '
              'পর্যালোচিত পুনরুদ্ধার পদ্ধতি এখনো আসেনি। এনক্রিপশন '
              'এখনো সক্রিয় নয়, তাই পুনরুদ্ধারের মতো এনক্রিপ্টেড '
              'ইতিহাস নেই।',
        ),
        [
          OrbitButton(
            label: _t(
              'Recovery not available in this preview',
              'এই প্রিভিউতে পুনরুদ্ধার পাওয়া যাচ্ছে না',
            ),
            onPressed: null,
          ),
          TextButton(
            onPressed: () => setState(() => _step = _Step.signIn),
            style: textButtonStyle,
            child: Text(
              _t('Back to sign in', 'সাইন ইনে ফিরুন'),
              textAlign: TextAlign.center,
            ),
          ),
        ],
      ),
      _Step.username => _shell(
        _t('Choose your username', 'আপনার ব্যবহারকারীর নাম বাছুন'),
        _t(
          'Preview only: this name stays on this phone for '
              'now — friends cannot find you by it yet, and '
              'nothing is uploaded.',
          'শুধু প্রিভিউ: এই নামটি এখন এই ফোনেই থাকবে — বন্ধুরা '
              'এখনো এটি দিয়ে আপনাকে খুঁজে পাবেন না, এবং কিছু '
              'আপলোড হয় না।',
        ),
        [
          _field(
            _username,
            _t('Username', 'ব্যবহারকারীর নাম'),
            prefix: '@',
            autofillHints: const [AutofillHints.newUsername],
            formatters: [
              FilteringTextInputFormatter.allow(RegExp(r'[a-z0-9_]')),
            ],
          ),
          OrbitButton(
            label: _t('Continue', 'চালিয়ে যান'),
            loading: _busy,
            onPressed: () async {
              final err = AuthValidation.usernameCode(_username.text);
              if (err != null) {
                setState(() => _errorCode = err);
                return;
              }
              setState(() => _busy = true);
              final available = await widget.gateway.usernameAvailable(
                _username.text,
              );
              if (!mounted) return;
              setState(() {
                _busy = false;
                if (available) {
                  _step = _Step.profile;
                  _errorCode = null;
                } else {
                  _errorResult = const AuthResult.fail(AuthError.usernameTaken);
                }
              });
            },
          ),
        ],
      ),
      _Step.profile => _shell(
        _t('Make it yours', 'নিজের মতো সাজান'),
        _t(
          'Preview profile on this phone only. Pick a colour '
              'icon — no photo is uploaded — and add a display '
              'name and a short bio.',
          'শুধু এই ফোনে প্রিভিউ প্রোফাইল। একটি রঙের আইকন বাছুন '
              '— কোনো ছবি আপলোড হয় না — এবং প্রদর্শন নাম ও '
              'সংক্ষিপ্ত পরিচিতি দিন।',
        ),
        [
          Center(
            child: Wrap(
              spacing: 12,
              runSpacing: 12,
              children: [
                for (var i = 0; i < 4; i++)
                  // MA67: avatar options were unlabelled tappable
                  // graphics with no selected state.
                  // MA78: colour icons, not profile pictures —
                  // nothing is uploaded.
                  Semantics(
                    container: true,
                    button: true,
                    selected: _avatar == i,
                    label: _t(
                      'Colour icon option ${i + 1}',
                      'রঙের আইকনের অপশন ${bnDigits('${i + 1}')}',
                    ),
                    onTap: () => setState(() => _avatar = i),
                    child: ExcludeSemantics(
                      child: InkWell(
                        onTap: () => setState(() => _avatar = i),
                        customBorder: const CircleBorder(),
                        child: Container(
                          padding: const EdgeInsets.all(3),
                          decoration: BoxDecoration(
                            shape: BoxShape.circle,
                            border: Border.all(
                              color: _avatar == i
                                  ? OrbitColors.mint
                                  : Colors.transparent,
                              width: 3,
                            ),
                          ),
                          child: CircleAvatar(
                            radius: 30,
                            backgroundColor: [
                              OrbitColors.lilac,
                              OrbitColors.mint,
                              OrbitColors.gold,
                              OrbitColors.coral,
                            ][i],
                            child: const Icon(
                              Icons.person,
                              color: OrbitColors.night,
                              size: 32,
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 8),
          Center(
            child: Text(
              _t(
                'Colour icon preview — no photo upload',
                'রঙের আইকন প্রিভিউ — ছবি আপলোড হয় না',
              ),
              textAlign: TextAlign.center,
              style: TextStyle(
                color: Theme.of(context).colorScheme.onSurfaceVariant,
                fontSize: 12,
              ),
            ),
          ),
          const SizedBox(height: 18),
          _field(
            _displayName,
            _t('Display name', 'প্রদর্শন নাম'),
            autofillHints: const [AutofillHints.name],
          ),
          _field(
            _bio,
            _t('Short bio (optional)', 'সংক্ষিপ্ত পরিচিতি (ঐচ্ছিক)'),
            maxLines: 2,
          ),
          OrbitButton(
            label: _t('Finish', 'শেষ করুন'),
            loading: _busy,
            onPressed: () {
              if (_displayName.text.trim().isEmpty) {
                setState(() => _errorCode = 'auth_enter_display_name');
                return;
              }
              _act(
                () => widget.gateway.completeProfile(
                  username: _username.text,
                  displayName: _displayName.text,
                  bio: _bio.text,
                  avatarIndex: _avatar,
                ),
                _Step.done,
              );
            },
          ),
        ],
      ),
      _Step.done => _shell(
        _t('You’re ready for Adda', 'আপনি আড্ডার জন্য প্রস্তুত'),
        _t(
          'Preview profile ready on this phone. This is not a '
              'verified account and nothing was uploaded. Real '
              'authentication arrives with the backend integration.',
          'এই ফোনে প্রিভিউ প্রোফাইল প্রস্তুত। এটি যাচাইকৃত '
              'অ্যাকাউন্ট নয় এবং কিছু আপলোড হয়নি। ব্যাকএন্ড '
              'সংযোগের সঙ্গে আসল প্রমাণীকরণ আসবে।',
        ),
        [
          OrbitIllustration(OrbitScene.devices, height: 190 * artScale),
          const SizedBox(height: 24),
          OrbitButton(
            label: _t('Open Adda', 'আড্ডা খুলুন'),
            onPressed: widget.onAuthenticated,
          ),
        ],
      ),
    };
  }
}

/// Logout confirmation dialog (reusable).
Future<bool> confirmLogout(BuildContext context) async =>
    await showDialog<bool>(
      context: context,
      builder: (d) => AlertDialog(
        title: Text(chrome(context, 'Log out?', 'লগ আউট করবেন?')),
        content: Text(
          chrome(
            context,
            'You will need to sign in again on this device.',
            'এই ডিভাইসে আবার সাইন ইন করতে হবে।',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(d, false),
            child: Text(context.tr('cancel')),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(d, true),
            child: Text(chrome(context, 'Log out', 'লগ আউট')),
          ),
        ],
      ),
    ) ??
    false;
