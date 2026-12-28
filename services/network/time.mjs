// Shared house grammar for user-supplied future instants
// (INT-next9-A: extracted from scheduled.mjs D8 Option A so
// sendAt, muteUntil and meetups startsAt cannot drift apart).
//
// Accepted form, and only this form:
//   YYYY-MM-DDTHH:MM[:SS[.f{1,6}]](Z|±HH:MM)
// Uppercase T/Z, colon in the offset, no surrounding whitespace.
// Fractional digits 1-6 (Dart-microsecond-safe) truncate to ms.
// Epoch numbers, offset-less (server-local) strings, date-only and
// other Date-parseable forms are rejected, as are nonexistent
// offsets (|offset| > 14:00 or offset minutes >= 60) and calendar
// rollover (2027-02-31, T24:00, 23:59:60). Callers map null to
// their existing invalid_request; this module throws nothing.
export const ISO_WITH_OFFSET_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_WITH_OFFSET_PARTS =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,6})?(Z|([+-])(\d{2}):(\d{2}))$/;
// The 366-day horizon shared by sendAt / muteUntil / startsAt.
export const MAX_AHEAD_366D_MS = 366 * 86400_000;

// Returns the epoch-ms instant, or null for ANY rejection:
// grammar, offset bounds, calendar round-trip, or window
// (strictly after nowMs, at most nowMs + maxAheadMs, against the
// single nowMs read passed in by the caller). maxAheadMs must be
// a finite non-negative number; anything else rejects.
// Grammar/calendar/offset only, no window. B13-B AI1: idempotent
// create retries (scheduled/meetup clientId) must parse the
// instant to compare against the stored row even after that
// instant has passed; the future-window check belongs to the
// genuinely-new-row path, after the replay lookup.
export function parseIsoInstantMs(value) {
  if (typeof value !== "string" || !ISO_WITH_OFFSET_RE.test(value)) return null;
  const m = ISO_WITH_OFFSET_PARTS.exec(value);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, , sign, oh, om] = m;
  if (sign !== undefined) {
    if (+om >= 60 || +oh * 60 + +om > 14 * 60) return null;
  }
  // Round-trip calendar components (meetups B-F4 pattern, extended
  // to seconds) so impossible dates/times cannot roll over.
  const probe = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +(s ?? 0)));
  if (
    probe.getUTCFullYear() !== +y ||
    probe.getUTCMonth() !== +mo - 1 ||
    probe.getUTCDate() !== +d ||
    probe.getUTCHours() !== +h ||
    probe.getUTCMinutes() !== +mi ||
    probe.getUTCSeconds() !== +(s ?? 0)
  ) {
    return null;
  }
  const ms = new Date(value).getTime();
  return Number.isFinite(ms) ? ms : null;
}

export function parseIsoWithOffsetMs(value, nowMs, maxAheadMs) {
  if (!Number.isFinite(maxAheadMs) || maxAheadMs < 0) return null;
  const ms = parseIsoInstantMs(value);
  if (ms === null) return null;
  if (!(ms > nowMs && ms <= nowMs + maxAheadMs)) return null;
  return ms;
}
