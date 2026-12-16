import { test } from "node:test";
import assert from "node:assert/strict";
import { provider } from "../services/identity/provider.mjs";
import { identity } from "../services/identity/server.mjs";
test("local identity provider tests state, nonce, PKCE and one-use code", async () => {
  const auth = await provider(true);
  const login = () => auth.begin("http://localhost:4182/callback", "Nila");
  const good = await login();
  const account = await auth.finish(new URL(good.url), good.proof);
  assert.equal(account.alias, "Nila");
  await assert.rejects(auth.finish(new URL(good.url), good.proof));
  for (const field of ["state", "nonce", "verifier"]) {
    const { url, proof } = await login();
    await assert.rejects(
      auth.finish(new URL(url), { ...proof, [field]: "wrong" }),
    );
  }
  await assert.rejects(provider(false, {}));
});
test("loopback lab rejects cross-origin requests and fixture chat sessions", async (t) => {
  const { server, origin } = await identity({ fixture: true });
  t.after(() => server.close());
  for (const [from, status] of [
    ["https://example.invalid", 403],
    [origin, 401],
  ]) {
    const r = await fetch(origin + "/state", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: from,
        authorization: "Bearer fictional",
      },
      body: "{}",
    });
    assert.equal(r.status, status);
  }
});
