// B97-B Docker/Kubernetes secret-file support (*_FILE env).
//
// Operators must be able to keep OIDC_CLIENT_SECRET and the
// database credential out of the process environment (visible
// via /proc/<pid>/environ to same-uid tooling, container
// inspect, crash dumps) by mounting them as files
// (/run/secrets/...). Before this module *_FILE variables were
// silently ignored: a deployment that set only
// OIDC_CLIENT_SECRET_FILE failed as "secret required", and one
// that set both the direct variable and an unreadable file
// started happily on the direct value, so the operator's
// intended source was never the one in force.
//
// Exact-shape, fail-closed contract (mirrors the rest of
// config.mjs):
// - direct variable and its *_FILE twin both set (even to "")
//   is a startup refusal, never a precedence guess;
// - the path must be absolute, bounded and control-free
//   (relative paths would make the secret source depend on the
//   process working directory);
// - the target must be a regular file (symlinks to one are the
//   Docker-secrets norm and stay allowed; directories, FIFOs,
//   devices and sockets are refused -- a FIFO would block
//   startup on an attacker-controlled writer), not
//   world-writable, and within a byte cap checked from fstat
//   BEFORE reading, with a bounded read that also refuses a
//   file that grows past the cap between stat and read;
// - content is UTF-8, one optional trailing LF/CRLF (the
//   secret-store norm) is stripped, and any remaining control
//   character (incl. embedded newlines/tabs, which URL parsers
//   strip silently) or empty content is refused. The resolved
//   value then passes through exactly the same validation as
//   the direct variable -- this module grants no exemptions;
// - errors name the variables only, never the path or content,
//   so a refusal cannot leak either into logs.
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

const invalid = () => {
  const err = new Error("secret_file_invalid");
  err.code = "secret_file_invalid";
  return err;
};

// Read one secret file. Throws secret_file_invalid on any
// shape violation; returns the stripped value otherwise.
export function readSecretFile(pathValue, maxBytes) {
  if (typeof pathValue !== "string" || pathValue.length < 2 ||
      pathValue.length > 1024 || !pathValue.startsWith("/") ||
      /[\u0000-\u0020\u007f]/.test(pathValue) ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1)
    throw invalid();
  let fd;
  try { fd = openSync(pathValue, "r"); } catch { throw invalid(); }
  try {
    const stat = fstatSync(fd);
    // +2 headroom for the optional CRLF terminator.
    if (!stat.isFile() || (stat.mode & 0o002) !== 0 ||
        stat.size < 1 || stat.size > maxBytes + 2)
      throw invalid();
    const buffer = Buffer.alloc(maxBytes + 3);
    let offset = 0;
    while (offset < buffer.length) {
      const read = readSync(fd, buffer, offset,
        buffer.length - offset, null);
      if (read === 0) break;
      offset += read;
    }
    // Grew past the cap (or past its statted size) mid-read:
    // the bytes are not the reviewed secret file.
    if (offset > maxBytes + 2 || offset !== stat.size)
      throw invalid();
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true })
        .decode(buffer.subarray(0, offset));
    } catch { throw invalid(); }
    if (text.endsWith("\r\n")) text = text.slice(0, -2);
    else if (text.endsWith("\n")) text = text.slice(0, -1);
    if (!text || text.length > maxBytes ||
        /[\u0000-\u001f\u007f]/.test(text))
      throw invalid();
    return text;
  } catch (error) {
    if (error?.code === "secret_file_invalid") throw error;
    throw invalid();
  } finally {
    try { closeSync(fd); } catch { /* already closed */ }
  }
}

// Resolve one direct/*_FILE pair from a snapshotted env object.
// Returns { value, source, error }: value is the direct string
// or the file content (undefined when neither is set or on
// error), source is "env" | "file" | "none", error is a
// log-safe message naming the variables or null. Callers push
// error into their own refusal channel (config errors[] /
// provider_misconfigured) and validate value as usual.
export function resolveFileSecret(env, directKey, fileKey, maxBytes) {
  const direct = env?.[directKey];
  const file = env?.[fileKey];
  if (direct !== undefined && file !== undefined)
    return { value: undefined, source: "none",
      error: `${directKey} and ${fileKey} must not both be set ` +
        "(unset one; secret source must be unambiguous)" };
  if (file === undefined)
    return { value: direct,
      source: direct === undefined ? "none" : "env", error: null };
  try {
    return { value: readSecretFile(file, maxBytes),
      source: "file", error: null };
  } catch {
    return { value: undefined, source: "none",
      error: `${fileKey} must name a readable, regular, ` +
        `non-world-writable secret file of at most ${maxBytes} ` +
        "bytes (absolute path, single line, no control characters)" };
  }
}

// Splice a DATABASE_PASSWORD_FILE password into a passwordless
// DATABASE_URL. Manual authority insertion, NOT url.password=:
// the URL setter leaves "%" raw for the non-special postgres:
// scheme, so a literal password "a%20b" would reach pg decoded
// as "a b" (verified). encodeURIComponent round-trips through
// pg's decodeURIComponent exactly. Returns the spliced URL or
// null when the URL is unparseable, has no user, or already
// carries a password (even an empty "user:@" one -- that is
// both-sources ambiguity, refused by the caller).
export function spliceDatabasePassword(databaseUrl, password) {
  if (typeof databaseUrl !== "string" ||
      typeof password !== "string" || !password)
    return null;
  const parsed = URL.parse(databaseUrl);
  if (!parsed || !parsed.username || parsed.password)
    return null;
  const authorityStart = databaseUrl.indexOf("://");
  if (authorityStart < 0) return null;
  const rest = databaseUrl.slice(authorityStart + 3);
  const authorityEnd = rest.search(/[/?#]/);
  const authority = authorityEnd < 0 ? rest : rest.slice(0, authorityEnd);
  const at = authority.lastIndexOf("@");
  if (at <= 0 || authority.slice(0, at).includes(":"))
    return null;
  const insertAt = authorityStart + 3 + at;
  return databaseUrl.slice(0, insertAt) + ":" +
    encodeURIComponent(password) + databaseUrl.slice(insertAt);
}
