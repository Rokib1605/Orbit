import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'client.dart';

const _deadline = Duration(seconds: 15);
const _maxResponse = 2 * 1024 * 1024;

void _checkEndpoint(Uri endpoint) {
  if (!{'127.0.0.1', '::1'}.contains(endpoint.host) ||
      endpoint.scheme != 'http' ||
      !endpoint.hasPort ||
      endpoint.userInfo.isNotEmpty ||
      (endpoint.path.isNotEmpty && endpoint.path != '/') ||
      endpoint.hasQuery ||
      endpoint.hasFragment) {
    throw ArgumentError('Only a literal loopback lab endpoint is supported');
  }
}

Future<Json> _post(
  Uri endpoint,
  String path,
  Json body, {
  String? access,
}) async {
  final client = HttpClient()
    ..connectionTimeout = const Duration(seconds: 5)
    ..findProxy = (_) => 'DIRECT';
  try {
    return await (() async {
      final req = await client.postUrl(endpoint.resolve(path));
      req.followRedirects = false;
      req.headers.contentType = ContentType.json;
      if (access != null) {
        req.headers.set(HttpHeaders.authorizationHeader, 'Bearer $access');
      }
      req.write(jsonEncode(body));
      final res = await req.close();
      if (res.statusCode >= 300 && res.statusCode < 400) {
        throw const NetworkFailure('bad_response');
      }
      final bytes = <int>[];
      await for (final chunk in res) {
        if (bytes.length + chunk.length > _maxResponse) {
          throw const NetworkFailure('bad_response');
        }
        bytes.addAll(chunk);
      }
      final decoded = jsonDecode(utf8.decode(bytes));
      if (decoded is! Json || decoded['version'] != 1) {
        throw const NetworkFailure('bad_response');
      }
      if (res.statusCode == 200) {
        if (!decoded.containsKey('result') || decoded.containsKey('error')) {
          throw const NetworkFailure('bad_response');
        }
      } else if (decoded['error'] is! Json || decoded.containsKey('result')) {
        throw const NetworkFailure('bad_response');
      }
      return decoded;
    })().timeout(_deadline);
  } on NetworkFailure {
    rethrow;
  } on FormatException {
    throw const NetworkFailure('bad_response');
  } catch (_) {
    throw const NetworkFailure('network_unavailable');
  } finally {
    client.close(force: true);
  }
}

/// Synthetic-only HTTP transport. A remote transport requires a separate
/// reviewed TLS/provider/device configuration. No redirects or proxy use.
Transport httpTransport(Uri endpoint) {
  _checkEndpoint(endpoint);
  return (access, request) =>
      _post(endpoint, '/v1/rpc', request, access: access);
}

/// Rotate once. Do not automatically retry an ambiguous refresh: replay
/// deliberately invalidates the session family on the server.
Future<Json> refreshSession(Uri endpoint, String refresh) async {
  _checkEndpoint(endpoint);
  final reply = await _post(endpoint, '/v1/session/refresh', {
    'refresh': refresh,
  });
  if (reply['error'] case final Json error) {
    final code = error['code'];
    throw NetworkFailure(code is String ? code : 'bad_response');
  }
  final pair = reply['result'];
  final pattern = RegExp(r'^[A-Za-z0-9_-]{43}$');
  if (pair is! Json ||
      pair['access'] is! String ||
      pair['refresh'] is! String ||
      !pattern.hasMatch(pair['access'] as String) ||
      !pattern.hasMatch(pair['refresh'] as String) ||
      pair['accessUntil'] is! String ||
      pair['expiresAt'] is! String) {
    throw const NetworkFailure('bad_response');
  }
  final accessUntil = DateTime.tryParse(pair['accessUntil'] as String);
  final expiresAt = DateTime.tryParse(pair['expiresAt'] as String);
  if (accessUntil == null ||
      expiresAt == null ||
      accessUntil.isAfter(expiresAt)) {
    throw const NetworkFailure('bad_response');
  }
  return pair;
}
