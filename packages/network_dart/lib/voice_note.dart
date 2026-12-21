/// B02 voice-note recording/upload state machine (prototype).
///
/// Pure logic only: no microphone, storage or network. The app layer
/// requests mic permission on deliberate action and deletes the local
/// file whenever [VoiceNoteSession.discard] is true. Upload is
/// resumable by byte offset; content encryption waits for A05/A07.
enum VoiceNoteState {
  idle,
  recording,
  locked,
  preview,
  uploading,
  done,
  cancelled,
  failed,
}

final class VoiceNoteSession {
  static const maxDuration = Duration(minutes: 5);
  static const chunkSize = 64 * 1024;

  VoiceNoteState _state = VoiceNoteState.idle;
  Duration _duration = Duration.zero;
  int _totalBytes = 0;
  int _uploadedBytes = 0;
  String? _failure;

  VoiceNoteState get state => _state;
  Duration get duration => _duration;
  int get uploadedBytes => _uploadedBytes;
  String? get failure => _failure;

  /// True when the local recording must be deleted (cancel/failure
  /// before upload completes leaves no abandoned recording).
  bool get discard =>
      _state == VoiceNoteState.cancelled ||
      (_state == VoiceNoteState.failed && _uploadedBytes == 0);

  double get uploadProgress =>
      _totalBytes == 0 ? 0 : _uploadedBytes / _totalBytes;

  void _require(Set<VoiceNoteState> allowed) {
    if (!allowed.contains(_state)) {
      throw StateError('voice note: $_state cannot do that');
    }
  }

  /// Deliberate press-and-hold start (permission already granted).
  void startRecording() {
    _require({VoiceNoteState.idle});
    _state = VoiceNoteState.recording;
  }

  void tick(Duration elapsed) {
    _require({VoiceNoteState.recording, VoiceNoteState.locked});
    _duration += elapsed;
    if (_duration >= maxDuration) {
      _duration = maxDuration;
      _state = VoiceNoteState.preview;
    }
  }

  /// Slide-to-lock: hands-free recording.
  void lock() {
    _require({VoiceNoteState.recording});
    _state = VoiceNoteState.locked;
  }

  /// Release hold (or stop when locked) -> preview before send.
  void stopToPreview(int totalBytes) {
    _require({VoiceNoteState.recording, VoiceNoteState.locked});
    if (totalBytes <= 0 || _duration == Duration.zero) {
      _state = VoiceNoteState.cancelled;
      return;
    }
    _totalBytes = totalBytes;
    _state = VoiceNoteState.preview;
  }

  void cancel() {
    _require({
      VoiceNoteState.recording,
      VoiceNoteState.locked,
      VoiceNoteState.preview,
      VoiceNoteState.failed,
    });
    _state = VoiceNoteState.cancelled;
    _uploadedBytes = 0;
  }

  /// Permission denial / interruption / low storage.
  void fail(String reason) {
    _require({
      VoiceNoteState.recording,
      VoiceNoteState.locked,
      VoiceNoteState.preview,
      VoiceNoteState.uploading,
    });
    _failure = reason;
    _state = VoiceNoteState.failed;
  }

  void beginUpload() {
    _require({VoiceNoteState.preview, VoiceNoteState.failed});
    _failure = null;
    _state = VoiceNoteState.uploading;
  }

  /// Next resumable chunk [offset, length); empty when complete.
  (int, int) nextChunk() {
    _require({VoiceNoteState.uploading});
    final remaining = _totalBytes - _uploadedBytes;
    if (remaining <= 0) return (_uploadedBytes, 0);
    return (_uploadedBytes, remaining < chunkSize ? remaining : chunkSize);
  }

  void chunkUploaded(int bytes) {
    _require({VoiceNoteState.uploading});
    if (bytes <= 0 || _uploadedBytes + bytes > _totalBytes) {
      throw StateError('voice note: bad chunk ack');
    }
    _uploadedBytes += bytes;
    if (_uploadedBytes == _totalBytes) _state = VoiceNoteState.done;
  }

  /// Server lost the partial upload: restart from zero, keep preview.
  void resetUpload() {
    _require({VoiceNoteState.uploading, VoiceNoteState.failed});
    _uploadedBytes = 0;
    _state = VoiceNoteState.preview;
  }
}
