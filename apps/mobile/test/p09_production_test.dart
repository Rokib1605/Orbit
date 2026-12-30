import 'package:flutter_test/flutter_test.dart';
import 'package:orbit/core/production_p09.dart';

void main() {
  const state = '0123456789abcdef0123';
  test('valid callback passes', () {
    expect(
      validateOidcCallback(
        'https://adda.example/auth/callback?code=abc&state=$state',
        expectedHost: 'adda.example',
        expectedPath: '/auth/callback',
        expectedState: state,
      ),
      isEmpty,
    );
  });
  test('http, wrong host, state mismatch fail', () {
    final i = validateOidcCallback(
      'http://evil.example/x?code=abc&state=nope',
      expectedHost: 'adda.example',
      expectedPath: '/auth/callback',
      expectedState: state,
    );
    expect(
      i,
      containsAll([
        CallbackIssue.notHttps,
        CallbackIssue.hostMismatch,
        CallbackIssue.stateMismatch,
      ]),
    );
  });
  test('error and extra params fail, fragment malformed', () {
    final i = validateOidcCallback(
      'https://adda.example/auth/callback?error=denied&state=$state&token=x#frag',
      expectedHost: 'adda.example',
      expectedPath: '/auth/callback',
      expectedState: state,
    );
    expect(
      i,
      containsAll([
        CallbackIssue.errorPresent,
        CallbackIssue.extraParams,
        CallbackIssue.codeMissing,
        CallbackIssue.malformed,
      ]),
    );
  });
  test('session policy requires keystore', () {
    expect(const SessionPolicy().canPersist, isFalse);
    expect(const SessionPolicy(keystoreBacked: true).canPersist, isTrue);
    expect(
      const SessionPolicy(
        keystoreBacked: true,
        biometricLockMinutes: 999,
      ).canPersist,
      isFalse,
    );
  });
  test('channels content-free valid', () {
    expect(NotificationChannelPlan.channels.every((c) => c.valid), isTrue);
    expect(
      const NotificationChannelPlan('messages', showPreview: true).valid,
      isFalse,
    );
  });
  test('permission recovery', () {
    expect(
      nextPermissionState(
        PermissionState.unknown,
        granted: false,
        canAskAgain: true,
      ),
      PermissionState.denied,
    );
    expect(
      nextPermissionState(
        PermissionState.denied,
        granted: false,
        canAskAgain: false,
      ),
      PermissionState.permanentlyDenied,
    );
    expect(
      permissionLabel(PermissionState.permanentlyDenied),
      contains('Settings'),
    );
    expect(permissionLabel(PermissionState.denied, bangla: true), isNotEmpty);
  });
}
