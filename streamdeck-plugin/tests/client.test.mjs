import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  DEFAULT_PORT,
  TOKEN_HEADER_NAME,
  getStatus,
  normalizePort,
  readAuthToken,
  triggerAction,
} from "../src/clipmaid-client.ts";

function withTempAppData(fn) {
  const prevAppData = process.env.APPDATA;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "clipmaid-sd-test-"));
  const tokenDir = path.join(tempRoot, "Clipmaid");
  const tokenPath = path.join(tokenDir, "streamdeck.token");
  fs.mkdirSync(tokenDir, { recursive: true });
  process.env.APPDATA = tempRoot;
  readAuthToken(true);

  const cleanup = () => {
    if (prevAppData === undefined) {
      delete process.env.APPDATA;
    } else {
      process.env.APPDATA = prevAppData;
    }
    readAuthToken(true);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  return Promise.resolve()
    .then(() => fn({ tempRoot, tokenDir, tokenPath }))
    .finally(cleanup);
}

describe("clipmaid-client", () => {
  it("normalizes valid and invalid ports", () => {
    assert.equal(normalizePort(undefined), DEFAULT_PORT);
    assert.equal(normalizePort(80), DEFAULT_PORT);
    assert.equal(normalizePort(70000), DEFAULT_PORT);
    assert.equal(normalizePort("abc"), DEFAULT_PORT);
    assert.equal(normalizePort("48000"), 48000);
    assert.equal(normalizePort(47621), 47621);
  });

  it("reads status and dispatches actions against local HTTP API", async () => {
    const received = [];
    const server = http.createServer((req, res) => {
      if (req.method === "GET" && req.url === "/api/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ok: true,
            app: "Clipmaid",
            version: "0.2.0",
            replay_armed: true,
            replay_recording: true,
            mic_muted: false,
            manual_recording: false,
            manual_recording_started_at: null,
            session_clips_count: 3,
            active_game: "CS2",
            default_clip_duration_sec: 60,
          }),
        );
        return;
      }

      if (req.method === "POST" && req.url === "/api/action") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          const parsed = JSON.parse(body);
          received.push(parsed);
          if (parsed.action === "save_clip") {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                ok: true,
                dispatched: parsed.duration_sec
                  ? `save_clip:${parsed.duration_sec}`
                  : "save_clip",
              }),
            );
            return;
          }
          res.writeHead(400, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "unknown_action" }));
        });
        return;
      }

      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;

    try {
      const status = await getStatus(port);
      assert.equal(status?.ok, true);
      assert.equal(status?.replay_armed, true);
      assert.equal(status?.active_game, "CS2");

      const okRes = await triggerAction("save_clip", { port, durationSec: 30 });
      assert.deepEqual(okRes, {
        ok: true,
        dispatched: "save_clip:30",
        error: undefined,
      });

      const errRes = await triggerAction("unknown_action", { port });
      assert.equal(errRes.ok, false);
      assert.equal(errRes.error, "unknown_action");

      assert.equal(received.length, 2);
      assert.deepEqual(received[0], { action: "save_clip", duration_sec: 30 });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("reads X-Clipmaid-Token from %APPDATA%\\Clipmaid\\streamdeck.token and sends it", async () => {
    await withTempAppData(async ({ tokenPath }) => {
      fs.writeFileSync(tokenPath, "  secret-token-123\n", "utf8");
      const seenTokens = [];

      const server = http.createServer((req, res) => {
        seenTokens.push(req.headers[TOKEN_HEADER_NAME.toLowerCase()]);
        if (req.url === "/api/status") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, app: "Clipmaid", version: "0.2.0" }));
          return;
        }
        if (req.url === "/api/action") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, dispatched: "toggle_mic" }));
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;

      try {
        assert.equal(readAuthToken(true), "secret-token-123");
        const status = await getStatus(port);
        assert.equal(status?.ok, true);

        const res = await triggerAction("toggle_mic", { port });
        assert.equal(res.ok, true);

        assert.deepEqual(seenTokens, ["secret-token-123", "secret-token-123"]);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  it("retries once on 401 after reloading rotated token from disk", async () => {
    await withTempAppData(async ({ tokenPath }) => {
      let activeToken = "old-token";
      fs.writeFileSync(tokenPath, activeToken, "utf8");
      const seenTokens = [];

      const server = http.createServer((req, res) => {
        const provided = req.headers[TOKEN_HEADER_NAME.toLowerCase()];
        seenTokens.push(provided);
        if (provided !== "new-token") {
          // Simulate token rotation happening on disk before retry reads it
          activeToken = "new-token";
          fs.writeFileSync(tokenPath, activeToken, "utf8");
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
          return;
        }

        if (req.url === "/api/status") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, app: "Clipmaid", version: "0.2.0" }));
          return;
        }
        if (req.url === "/api/action") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, dispatched: "save_clip" }));
          return;
        }
        res.writeHead(404);
        res.end();
      });

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;

      try {
        readAuthToken(true);
        const status = await getStatus(port);
        assert.equal(status?.ok, true);
        assert.deepEqual(seenTokens, ["old-token", "new-token"]);

        // Now cached token is already updated; next action succeeds on first try
        seenTokens.length = 0;
        const actionRes = await triggerAction("save_clip", { port });
        assert.equal(actionRes.ok, true);
        assert.deepEqual(seenTokens, ["new-token"]);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  it("does not retry infinitely on 401 when token on disk is unchanged", async () => {
    await withTempAppData(async ({ tokenPath }) => {
      fs.writeFileSync(tokenPath, "static-wrong-token", "utf8");
      let requests = 0;

      const server = http.createServer((_req, res) => {
        requests += 1;
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: "unauthorized" }));
      });

      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;

      try {
        readAuthToken(true);
        const status = await getStatus(port);
        assert.equal(status, null);
        assert.equal(requests, 1);

        const res = await triggerAction("take_screenshot", { port });
        assert.equal(res.ok, false);
        assert.equal(res.error, "unauthorized");
        assert.equal(requests, 2);
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  });

  it("propagates custom port (number and string) to requests", async () => {
    const server = http.createServer((req, res) => {
      if (req.url === "/api/status") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, app: "Clipmaid", version: "0.2.0" }));
        return;
      }
      if (req.url === "/api/action") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, dispatched: "toggle_replay" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    const customPort = typeof address === "object" && address ? address.port : 0;
    assert.notEqual(customPort, DEFAULT_PORT);

    try {
      const status = await getStatus(String(customPort));
      assert.equal(status?.ok, true);

      const actionRes = await triggerAction("toggle_replay", {
        port: ` ${customPort} `,
      });
      assert.equal(actionRes.ok, true);
      assert.equal(actionRes.dispatched, "toggle_replay");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("handles offline server gracefully", async () => {
    const res = await triggerAction("take_screenshot", { port: 49999 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "offline");
  });
});
