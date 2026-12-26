import '../lib/client.dart';

Future<void> main() async {
  final requests = <Json>[];
  final client = NetworkClient('fixture', (_, request) async {
    requests.add(request);
    return {
      'version': 1,
      'result': {'status': 'ready'},
    };
  });
  final digest = 'A' * 43;
  await client.reserveAttachment(
    'room',
    'blob-ref',
    10,
    'image',
    sha256: digest,
  );
  await client.completeAttachment('attachment', digest);
  if ((requests[0]['data'] as Json)['sha256'] != digest ||
      (requests[1]['data'] as Json)['sha256'] != digest ||
      (requests[1]['data'] as Json)['id'] != 'attachment') {
    throw StateError('Attachment digest not transmitted');
  }
  try {
    await client.completeAttachment('attachment', '');
    throw StateError('Invalid digest accepted');
  } on NetworkFailure catch (e) {
    if (e.code != 'invalid_request') rethrow;
  }
  if (requests.length != 2) throw StateError('Invalid input reached transport');
  print('Attachment digest contract passed');
}
