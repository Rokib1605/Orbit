// This module runs in a throwaway Chromium profile. No keys leave this profile.
import * as m from "./corecrypto.js";
await m.initWasmModule({
  onFatal: async () => {
    throw Error("CoreCrypto worker stopped");
  },
});
const scope = "orbit.invalid",
  utf8 = new TextEncoder();
const take = (bytes) => new Uint8Array(bytes);
// Synthetic storage test only. Same-origin code can invoke this wrapping key.
async function localKey() {
  const open = indexedDB.open("orbit-probe", 1);
  open.onupgradeneeded = () => open.result.createObjectStore("test");
  const db = await new Promise((resolve, reject) => {
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  const request = db.transaction("test").objectStore("test").get("wrapped");
  let keys = await new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const format = { name: "AES-GCM", length: 256 };
  if (!keys) {
    const kek = await crypto.subtle.generateKey(
      { name: "AES-KW", length: 256 },
      false,
      ["wrapKey", "unwrapKey"],
    );
    const material = await crypto.subtle.generateKey(format, true, ["encrypt"]);
    const wrapped = await crypto.subtle.wrapKey("raw", material, kek, "AES-KW");
    keys = { kek, wrapped };
    const tx = db.transaction("test", "readwrite");
    tx.objectStore("test").put(keys, "wrapped");
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
    });
  }
  db.close();
  if (keys.kek.extractable) throw Error("Unexpected wrapping key policy");
  const unwrapped = await crypto.subtle.unwrapKey(
    "raw",
    keys.wrapped,
    keys.kek,
    "AES-KW",
    format,
    true,
    ["encrypt"],
  );
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", unwrapped));
  try {
    return await m.DatabaseKey.create(raw);
  } finally {
    raw.fill(0);
  }
}
const key = await localKey();
const db = await m.Database.open("synthetic-orbit", key);
const client = await m.CoreCrypto.new(db);
const group = await m.ConversationId.create(utf8.encode("friday-adda-probe"));
const clientId = async (uuid) =>
  m.ClientId.create(
    await m.Uuid.create(uuid),
    await m.DeviceId.create(1n),
    scope,
  );
let bundle, ref;
const transport = {
  sendCommitBundle: async (b) => {
    bundle = b;
  },
  prepareForTransport: async () => {
    throw Error("No history exports");
  },
};
const call = (f) => client.transaction(f);
window.probe = {
  async resume(uid) {
    const id = await clientId(uid);
    await call((ctx) => ctx.mlsInit(id, transport));
  },
  async exists() {
    return client.conversationExists(group);
  },
  async init(uid) {
    const id = await clientId(uid);
    await call((ctx) => ctx.mlsInit(id, transport));
    const cred = await m.Credential.basic(
      m.CipherSuite.Mls128Dhkemx25519Aes128gcmSha256Ed25519,
      id,
    );
    ref = await call((ctx) => ctx.addCredential(cred));
  },
  async create() {
    await call((ctx) => ctx.createConversation(group, ref));
  },
  async offer() {
    const pkg = await call((ctx) => ctx.generateKeyPackage(ref));
    return [...(await pkg.serialize())];
  },
  async add(offers) {
    const keys = await Promise.all(
      offers.map((bytes) => m.KeyPackage.create(take(bytes))),
    );
    await call((ctx) => ctx.addClientsToConversation(group, keys));
    return {
      welcome: [...(await bundle.welcome.serialize())],
      commit: [...bundle.commit],
    };
  },
  async join(bytes) {
    const welcome = await m.Welcome.create(take(bytes));
    await call((ctx) => ctx.processWelcomeMessage(welcome));
  },
  async remove(uuid) {
    const id = await clientId(uuid);
    await call((ctx) => ctx.removeClientsFromConversation(group, [id]));
    return [...bundle.commit];
  },
  async send(text) {
    return [
      ...(await call((ctx) => ctx.encryptMessage(group, utf8.encode(text)))),
    ];
  },
  async read(bytes) {
    const msg = await call((ctx) => ctx.decryptMessage(group, take(bytes)));
    return msg.inner.plaintext
      ? new TextDecoder().decode(msg.inner.plaintext)
      : msg.tag;
  },
  async epoch() {
    return String(await client.conversationEpoch(group));
  },
};
