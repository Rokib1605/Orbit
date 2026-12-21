// B02 voice-note state machine checks (standalone, synthetic).
import '../lib/voice_note.dart';

void check(bool ok, String label) {
  if (!ok) throw StateError('voice note check failed: $label');
}

void expectRejected(void Function() action) {
  try {
    action();
  } on StateError {
    return;
  }
  throw StateError('voice note: invalid transition accepted');
}

void main() {
  // Hold, lock, preview, resumable upload with retry.
  final v = VoiceNoteSession();
  v.startRecording();
  v.tick(const Duration(seconds: 3));
  v.lock();
  v.tick(const Duration(seconds: 2));
  v.stopToPreview(200000);
  check(v.state == VoiceNoteState.preview, 'preview');
  check(v.duration == const Duration(seconds: 5), 'duration');
  v.beginUpload();
  var (offset, length) = v.nextChunk();
  check(offset == 0 && length == VoiceNoteSession.chunkSize, 'chunk1');
  v.chunkUploaded(length);
  v.fail('network');
  check(v.state == VoiceNoteState.failed, 'failed mid-upload');
  check(!v.discard, 'partial upload kept for resume');
  v.beginUpload();
  (offset, length) = v.nextChunk();
  check(offset == VoiceNoteSession.chunkSize, 'resume offset');
  while (v.state == VoiceNoteState.uploading) {
    final (_, len) = v.nextChunk();
    v.chunkUploaded(len);
  }
  check(v.state == VoiceNoteState.done, 'done');
  check(v.uploadProgress == 1, 'progress');

  // Cancel leaves nothing behind.
  final c = VoiceNoteSession();
  c.startRecording();
  c.tick(const Duration(seconds: 1));
  c.cancel();
  check(c.discard, 'cancel discards');

  // Empty recording auto-cancels; max duration auto-previews.
  final e = VoiceNoteSession();
  e.startRecording();
  e.stopToPreview(0);
  check(e.state == VoiceNoteState.cancelled, 'empty cancels');
  final m = VoiceNoteSession();
  m.startRecording();
  m.tick(const Duration(minutes: 9));
  check(m.state == VoiceNoteState.preview, 'max duration preview');
  check(m.duration == VoiceNoteSession.maxDuration, 'capped');

  expectRejected(m.beginUpload);
  m.stopToPreview(80000);
  m.beginUpload();
  expectRejected(() => m.chunkUploaded(80000));
  m.fail('offline');
  check(!m.discard, 'first chunk retry keeps the finalized clip');
  m.beginUpload();
  check(m.nextChunk().$1 == 0, 'retry from zero');

  // Permission denial fails cleanly.
  final p = VoiceNoteSession();
  p.startRecording();
  p.fail('permission_denied');
  check(p.discard && p.failure == 'permission_denied', 'denial discards');

  expectRejected(p.beginUpload);
  expectRejected(p.resetUpload);
  print('PASS voice note state machine');
}
