import 'dart:convert';
import 'dart:io';

import 'client.dart';

/// HTTP transport for [NetworkClient] (A03/A04 Android adapter core).
///
/// Guarded: only loopback endpoints are accepted unless the build
/// explicitly passes [allowRemote] (staging decision). No token or
/// envelope logging. Real accounts stay disabled until provider +
/// device proof and the CP02 gate land.
Transport httpTransport(Uri endpoint, {bool allowRemote = false}) {
  final loopback = {'127.0.0.1', '::1', 'localhost'}.contains(endpoint.host);
  if (!loopback && !allowRemote) {
    throw ArgumentError(
      'Refusing non-loopback endpoint without allowRemote: ${endpoint.host}',
    );
  }
  if (!loopback && endpoint.scheme != 'https') {
    throw ArgumentError('Remote endpoint must use https');
  }
  return (access, request) async {
    final client = HttpClient();
    try {
      final req = await client.postUrl(endpoint.resolve('/v1/rpc'));
      req.headers.contentType = ContentType.json;
      req.headers.set(HttpHeaders.authorizationHeader, 'Bearer $access');
      req.write(jsonEncode(request));
      final res = await req.close();
      final text = await res.transform(utf8.decoder).join();
      final decoded = jsonDecode(text);
      if (decoded is! Map<String, dynamic>) {
        throw const NetworkFailure('bad_response');
      }
      return decoded;
    } on NetworkFailure {
      rethrow;
    } catch (_) {
      throw const NetworkFailure('network_unavailable');
    } finally {
      client.close(force: true);
    }
  };
}

/// Refresh-token rotation call. Returns the new token pair JSON.
Future<Json> refreshSession(
  Uri endpoint,
  String refresh, {
  bool allowRemote = false,
}) async {
  final loopback = {'127.0.0.1', '::1', 'localhost'}.contains(endpoint.host);
  if (!loopback && !allowRemote) {
    throw ArgumentError('Refusing non-loopback endpoint without allowRemote');
  }
  final client = HttpClient();
  try {
    final req = await client.postUrl(endpoint.resolve('/v1/session/refresh'));
    req.headers.contentType = ContentType.json;
    req.write(jsonEncode({'refresh': refresh}));
    final res = await req.close();
    final decoded = jsonDecode(await res.transform(utf8.decoder).join());
    if (decoded is! Map<String, dynamic> || decoded['result'] is! Json) {
      throw const NetworkFailure('sign_in');
    }
    return decoded['result'] as Json;
  } on NetworkFailure {
    rethrow;
  } catch (_) {
    throw const NetworkFailure('network_unavailable');
  } finally {
    client.close(force: true);
  }
}
