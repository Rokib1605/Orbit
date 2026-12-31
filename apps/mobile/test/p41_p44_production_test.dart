import 'package:orbit/core/production_p41.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final t0 = DateTime.utc(2026, 12, 29, 12);

  test('P41 typing expires and hidden presence never shows', () {
    final p = TypingPresence();
    p.note('a', t0);
    p.note('b', t0, hidden: true);
    expect(p.active(t0), ['a']);
    expect(p.active(t0.add(const Duration(seconds: 7))), isEmpty);
    expect(TypingPresence.labelEn(2), contains('2'));
    expect(TypingPresence.labelBn(1), isNotEmpty);
  });

  test('P41 typing set is bounded', () {
    final p = TypingPresence();
    for (var i = 0; i < 100; i++) {
      p.note('m$i', t0.add(Duration(milliseconds: i)));
    }
    expect(p.active(t0).length, lessThanOrEqualTo(TypingPresence.maxTypists));
  });

  test('P42 edit window own-message only', () {
    expect(
      MessageEditPolicy.canEdit(
        isOwn: true,
        sentAt: t0,
        now: t0.add(const Duration(minutes: 10)),
        alreadyDeletedForMe: false,
      ),
      isTrue,
    );
    expect(
      MessageEditPolicy.canEdit(
        isOwn: true,
        sentAt: t0,
        now: t0.add(const Duration(minutes: 16)),
        alreadyDeletedForMe: false,
      ),
      isFalse,
    );
    expect(
      MessageEditPolicy.canEdit(
        isOwn: false,
        sentAt: t0,
        now: t0,
        alreadyDeletedForMe: false,
      ),
      isFalse,
    );
    expect(MessageEditPolicy.validEditedText('  '), isFalse);
    expect(MessageEditPolicy.validEditedText('hello'), isTrue);
  });

  test('P43 link safety rejects credentials and private hosts', () {
    expect(LinkSafety.validate('https://example.com/x'), isNotNull);
    expect(LinkSafety.validate('https://user:pw@example.com/'), isNull);
    expect(LinkSafety.validate('http://192.168.1.1/admin'), isNull);
    expect(LinkSafety.validate('http://10.0.0.5/'), isNull);
    expect(LinkSafety.validate('javascript:alert(1)'), isNull);
    expect(LinkSafety.validate('https://localhost/x'), isNull);
    expect(LinkSafety.validate('https://8.8.8.8/x'), isNotNull);
  });

  test('P44 gallery groups by day newest first, dedupes', () {
    final items = [
      GalleryItem(id: '1', kind: GalleryKind.photo, at: t0),
      GalleryItem(
        id: '2',
        kind: GalleryKind.video,
        at: t0.add(const Duration(days: 1)),
      ),
      GalleryItem(id: '1', kind: GalleryKind.photo, at: t0),
      GalleryItem(id: '', kind: GalleryKind.file, at: t0),
    ];
    final grouped = MediaGalleryGrouper.groupByDay(items);
    expect(grouped.keys.first, '2026-12-30');
    expect(MediaGalleryGrouper.countByKind(items)[GalleryKind.photo], 1);
  });
}
