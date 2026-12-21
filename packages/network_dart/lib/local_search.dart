/// Local message search (device-only). Server never sees plaintext,
/// so search runs over decrypted local messages. Bangla + English,
/// case-insensitive, token-prefix matching.
final class LocalMessage {
  final String id;
  final String room;
  final String text;
  final DateTime at;
  const LocalMessage({
    required this.id,
    required this.room,
    required this.text,
    required this.at,
  });
}

String _normalize(String value) =>
    value.toLowerCase().replaceAll(RegExp(r'\s+'), ' ').trim();

List<LocalMessage> searchLocal(
  List<LocalMessage> messages,
  String query, {
  String? room,
  int limit = 50,
}) {
  final tokens = _normalize(query).split(' ').where((t) => t.isNotEmpty);
  if (tokens.isEmpty) return const [];
  final scored = <(int, LocalMessage)>[];
  for (final message in messages) {
    if (room != null && message.room != room) continue;
    final text = _normalize(message.text);
    var score = 0;
    var matched = true;
    for (final token in tokens) {
      if (text.contains(token)) {
        score += text.split(' ').any((w) => w.startsWith(token)) ? 2 : 1;
      } else {
        matched = false;
        break;
      }
    }
    if (matched) scored.add((score, message));
  }
  scored.sort((a, b) {
    final byScore = b.$1.compareTo(a.$1);
    return byScore != 0 ? byScore : b.$2.at.compareTo(a.$2.at);
  });
  return scored.take(limit).map((e) => e.$2).toList();
}
