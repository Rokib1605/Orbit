import '../lib/local_search.dart';

void check(bool ok, String label) {
  if (!ok) throw StateError('local search: $label');
}

void main() {
  final now = DateTime(2026, 12, 21);
  final messages = [
    LocalMessage(id: '1', room: 'r', text: 'শুক্রবার দেখা হবে', at: now),
    LocalMessage(id: '2', room: 'r', text: 'Friday plan ready', at: now),
    LocalMessage(id: '3', room: 'x', text: 'friday other room', at: now),
  ];
  check(searchLocal(messages, 'শুক্রবার').single.id == '1', 'bangla');
  check(
    searchLocal(messages, 'FRIDAY', room: 'r').single.id == '2',
    'case+room',
  );
  check(searchLocal(messages, 'plan ready').single.id == '2', 'multi-token');
  check(searchLocal(messages, 'missing').isEmpty, 'no match');
  print('PASS local search');
}
