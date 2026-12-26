import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";

import {
  DEFAULT_PORT,
  getStatus,
  normalizePort,
  triggerAction,
} from "../src/clipmaid-client.ts";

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

  it("handles offline server gracefully", async () => {
    const res = await triggerAction("take_screenshot", { port: 49999 });
    assert.equal(res.ok, false);
    assert.equal(res.error, "offline");
  });
});
