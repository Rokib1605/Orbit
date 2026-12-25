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
  unknown,
}

class AuthResult {
  final bool ok;
  final AuthError? error;
  final String? message;
  const AuthResult.ok() : ok = true, error = null, message = null;
  const AuthResult.fail(this.error, [this.message]) : ok = false;

  String get display =>
      message ??
      switch (error) {
        AuthError.invalidCredentials =>
          'Invalid credentials. Check and try again.',
        AuthError.accountExists =>
          'An account already exists for this provider identity. '
              'Sign in instead — accounts are never merged by email.',
        AuthError.rateLimited =>
          'Too many attempts. Wait a moment and try again.',
        AuthError.unavailable => 'Sign-in is not available in this build yet.',
        AuthError.networkUnavailable =>
          'Network unavailable. Check your connection.',
        AuthError.expiredOtp => 'That code expired. Request a new one.',
        AuthError.wrongOtp => 'Wrong code. Try again.',
        AuthError.usernameTaken => 'That username is taken.',
        AuthError.cancelled => 'Cancelled.',
        _ => 'Something went wrong. Retry.',
      };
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
  Future<AuthResult> passkeySignIn() => _run(
    () => const AuthResult.fail(
      AuthError.cancelled,
      'Passkey preview only — no credential was used.',
    ),
  );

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
abstract final class AuthValidation {
  static String? email(String v) =>
      RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(v.trim())
      ? null
      : 'Enter a valid email address';

  /// Bangladesh mobile: +8801XXXXXXXXX or 01XXXXXXXXX.
  static String? bdPhone(String v) {
    final digits = v.replaceAll(RegExp(r'[\s-]'), '');
    return RegExp(r'^(\+880|880|0)1[3-9]\d{8}$').hasMatch(digits)
        ? null
        : 'Enter a valid Bangladesh number (+8801…)';
  }

  static String? username(String v) =>
      RegExp(r'^[a-z][a-z0-9_]{2,19}$').hasMatch(v)
      ? null
      : '3–20 chars: lowercase letters, digits, underscore';

  static String? password(String v) =>
      v.length >= 8 ? null : 'At least 8 characters';

  static String? otp(String v) =>
      RegExp(r'^\d{6}$').hasMatch(v) ? null : 'Enter the 6-digit code';
}

enum _Step { welcome, create, signIn, otp, recovery, username, profile, done }

/// Backend-ready account flow. [onAuthenticated] fires after mock or
/// real sign-in + profile completion; [onSkipPreview] enters the
/// local preview without an account.
class AuthFlow extends StatefulWidget {
  final AuthGateway gateway;
  final VoidCallback onAuthenticated;
  final VoidCallback onSkipPreview;
  const AuthFlow({
    super.key,
    required this.gateway,
    required this.onAuthenticated,
    required this.onSkipPreview,
  });

  @override
  State<AuthFlow> createState() => _AuthFlowState();
}

class _AuthFlowState extends State<AuthFlow> {
  _Step _step = _Step.welcome;
  bool _busy = false;
  String? _error;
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
  String _language = 'English';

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
      _error = null;
    });
    final r = await f();
    if (!mounted) return;
    setState(() {
      _busy = false;
      if (r.ok) {
        _step = next;
      } else {
        _error = r.display;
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
    List<TextInputFormatter>? formatters,
    ValueChanged<String>? onChanged,
  }) => Padding(
    padding: const EdgeInsets.only(bottom: 14),
    child: TextField(
      controller: c,
      keyboardType: keyboard,
      obscureText: obscure,
      inputFormatters: formatters,
      onChanged: onChanged,
      decoration: InputDecoration(labelText: label, prefixText: prefix),
    ),
  );

  Widget _shell(String title, String subtitle, List<Widget> children) =>
      Scaffold(
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(24, 20, 24, 24),
            children: [
              Row(
                children: [
                  if (_step != _Step.welcome)
                    IconButton(
                      tooltip: context.tr('back'),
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
              const SizedBox(height: 28),
              Text(title, style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 8),
              Text(
                subtitle,
                style: TextStyle(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                  height: 1.4,
                ),
              ),
              const SizedBox(height: 26),
              if (_error != null)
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
                      Expanded(child: Text(_error!)),
                    ],
                  ),
                ),
              ...children,
              const SizedBox(height: 18),
              const Text(
                'Preview sign-in — not verified identity. '
                'Mock authentication: no real account, SMS or '
                'password storage.',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 12, color: OrbitColors.mutedDark),
              ),
            ],
          ),
        ),
      );

  @override
  Widget build(BuildContext context) => switch (_step) {
    _Step.welcome => _shell(
      'Welcome to Adda',
      'Preview sign-in — not verified identity. '
          'Create an account or sign in with the mock adapter.',
      [
        const OrbitIllustration(OrbitScene.friends, height: 132),
        const SizedBox(height: 16),
        Wrap(
          spacing: 8,
          children: [
            for (final lang in const ['English', 'বাংলা'])
              ChoiceChip(
                label: Text(lang),
                selected: _language == lang,
                onSelected: (_) => setState(() => _language = lang),
              ),
          ],
        ),
        const SizedBox(height: 12),
        OrbitButton(
          label: 'Create account',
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
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(54),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(18),
            ),
          ),
          child: const Text('Sign in'),
        ),
        const SizedBox(height: 12),
        OutlinedButton(
          onPressed: null,
          style: OutlinedButton.styleFrom(
            minimumSize: const Size.fromHeight(54),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(18),
            ),
          ),
          child: const Text('Verified provider — not configured in this build'),
        ),
        TextButton(
          onPressed: _busy
              ? null
              : () => _act(widget.gateway.passkeySignIn, _Step.done),
          child: const Text('Use a passkey (prototype — not verified)'),
        ),
        TextButton(
          onPressed: widget.onSkipPreview,
          child: const Text('Continue to local preview'),
        ),
      ],
    ),
    _Step.create => _shell(
      'Create account',
      'Preview registration (synthetic only). Registration is closed by default outside the lab; new identities may be refused. Verified sign-in uses the identity provider (OIDC) once configured.',
      [
        _field(_email, 'Email', keyboard: TextInputType.emailAddress),
        _field(
          _phone,
          'Phone number',
          keyboard: TextInputType.phone,
          prefix: '+880 ',
        ),
        _field(_secret, 'Password', obscure: true),
        const Text(
          'By continuing you agree to the Terms and Privacy Policy. '
          'Synthetic preview data only until verified identity and '
          'encryption gates pass.',
          style: TextStyle(fontSize: 12),
        ),
        const SizedBox(height: 12),
        OrbitButton(
          label: 'Send verification code',
          loading: _busy,
          onPressed: () {
            final err =
                AuthValidation.email(_email.text) ??
                AuthValidation.bdPhone('+880${_phone.text}') ??
                AuthValidation.password(_secret.text);
            if (err != null) {
              setState(() => _error = err);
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
    _Step.signIn => _shell('Sign in', 'Welcome back to Adda.', [
      _field(_email, 'Email or phone', keyboard: TextInputType.emailAddress),
      _field(_secret, 'Password', obscure: true),
      OrbitButton(
        label: 'Sign in',
        loading: _busy,
        onPressed: () {
          if (_email.text.trim().isEmpty || _secret.text.isEmpty) {
            setState(() => _error = 'Enter your email/phone and password.');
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
        child: const Text('Forgot password? Recover account'),
      ),
    ]),
    _Step.otp => _shell(
      'Verify it is you',
      'Enter the 6-digit code sent to +880${_phone.text}. '
          'Preview code: 123456.',
      [
        _field(
          _otp,
          'Verification code',
          keyboard: TextInputType.number,
          formatters: [
            FilteringTextInputFormatter.digitsOnly,
            LengthLimitingTextInputFormatter(6),
          ],
        ),
        OrbitButton(
          label: 'Verify',
          loading: _busy,
          onPressed: () {
            final err = AuthValidation.otp(_otp.text);
            if (err != null) {
              setState(() => _error = err);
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
          child: Text(
            _resendIn > 0 ? 'Resend code in ${_resendIn}s' : 'Resend code',
          ),
        ),
      ],
    ),
    _Step.recovery => _shell(
      'Recover account',
      'Recovery is a reviewed ceremony — there is no email-only or SMS-only reset. Recovering access does not restore encrypted message history keys; a recovered device starts with new encryption leaves and may not see old history.',
      [
        _field(_email, 'Email or phone'),
        OrbitButton(
          label: 'Start recovery (preview)',
          loading: _busy,
          onPressed: () {
            if (_email.text.trim().isEmpty) {
              setState(() => _error = 'Enter your email or phone.');
              return;
            }
            _act(
              () => widget.gateway.recover(identifier: _email.text),
              _Step.signIn,
            );
          },
        ),
      ],
    ),
    _Step.username => _shell(
      'Choose your username',
      'Friends will find you as @username.',
      [
        _field(
          _username,
          'Username',
          prefix: '@',
          formatters: [FilteringTextInputFormatter.allow(RegExp(r'[a-z0-9_]'))],
        ),
        OrbitButton(
          label: 'Continue',
          loading: _busy,
          onPressed: () async {
            final err = AuthValidation.username(_username.text);
            if (err != null) {
              setState(() => _error = err);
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
                _error = null;
              } else {
                _error = const AuthResult.fail(AuthError.usernameTaken).display;
              }
            });
          },
        ),
      ],
    ),
    _Step.profile => _shell(
      'Make it yours',
      'Add a display name, picture and a short bio.',
      [
        Center(
          child: Wrap(
            spacing: 12,
            children: [
              for (var i = 0; i < 4; i++)
                InkWell(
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
            ],
          ),
        ),
        const SizedBox(height: 8),
        const Center(
          child: Text(
            'Profile picture preview',
            style: TextStyle(color: OrbitColors.mutedDark, fontSize: 12),
          ),
        ),
        const SizedBox(height: 18),
        _field(_displayName, 'Display name'),
        _field(_bio, 'Short bio (optional)'),
        OrbitButton(
          label: 'Finish',
          loading: _busy,
          onPressed: () {
            if (_displayName.text.trim().isEmpty) {
              setState(() => _error = 'Enter a display name.');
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
      'You’re ready for Adda',
      'Preview account ready. Real authentication arrives with the '
          'backend integration.',
      [
        const OrbitIllustration(OrbitScene.devices, height: 190),
        const SizedBox(height: 24),
        OrbitButton(label: 'Open Adda', onPressed: widget.onAuthenticated),
      ],
    ),
  };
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
