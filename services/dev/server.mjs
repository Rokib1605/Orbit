import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { apply, fresh, person, view } from "../../packages/contracts/model.ts";

// Fixture accounts only. No persistence or production identity provider.
export function pilot() {
  const state = fresh(),
    sessions = new Map();
  return createServer(async (req, res) => {
    const local = "127.0.0.1:" + req.socket.localPort;
    const json = (v, status = 200) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(v));
    };
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
    if (
      req.headers.host !== local ||
      (req.headers.origin && req.headers.origin !== "http://" + local)
    )
      return json({}, 403);
    if (req.url === "/" && req.method === "GET") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      return res.end(
        readFileSync(new URL("../../dist/ORBIT.html", import.meta.url)),
      );
    }
    if (!["/session", "/state", "/action"].includes(req.url))
      return json({}, 404);
    if (
      req.method !== "POST" ||
      req.headers["content-type"] !== "application/json"
    )
      return json({}, 400);
    let raw = "";
    try {
      req.setEncoding("utf8");
      for await (const piece of req) {
        raw += piece;
        if (raw.length > 16000) return json({}, 413);
      }
      const data = JSON.parse(raw);
      if (req.url === "/session") {
        if (!person(data.id)) return json({}, 400);
        const token = randomUUID();
        sessions.set(token, {
          id: randomUUID(),
          owner: data.id,
          label: "Browser " + (sessions.size + 1),
        });
        state.version++;
        return json({ token });
      }
      const token = req.headers.authorization?.replace(/^Bearer /, "");
      const active = sessions.get(token);
      if (!active) return json({ error: "Session ended" }, 401);
      const me = active.owner;
      if (req.url === "/action") {
        if (data.kind === "revoke") {
          const match = [...sessions].find(
            ([, d]) => d.owner === me && data.id === d.id,
          );
          if (!match) return json({}, 403);
          sessions.delete(match[0]);
          state.version++;
          if (match[0] === token) return json({ error: "Session ended" }, 401);
        } else apply(state, me, data);
      }
      if (data.version === state.version && req.url === "/state")
        return json(null);
      json({
        ...view(state, me),
        devices: [...sessions.values()]
          .filter((d) => d.owner === me)
          .map((d) => ({ id: d.id, label: d.label, current: d === active })),
      });
    } catch {
      json({ error: "Action unavailable. Refresh and try again." }, 400);
    }
  });
}
if (import.meta.main)
  pilot().listen(4173, "127.0.0.1", () =>
    console.log("ORBIT • sample data only • http://127.0.0.1:4173"),
  );
