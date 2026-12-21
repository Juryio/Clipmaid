import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEV_PORT = 1420;
const PORT_WAIT_TIMEOUT_MS = 1500;
const PORT_POLL_INTERVAL_MS = 150;
const ALLOWED_STALE_PROCESS_NAMES = new Set(["node", "esbuild"]);
const NON_LISTENING_TCP_STATES = new Set([
  "ESTABLISHED",
  "TIME_WAIT",
  "CLOSE_WAIT",
  "SYN_SENT",
  "SYN_RECEIVED",
  "FIN_WAIT_1",
  "FIN_WAIT_2",
  "LAST_ACK",
  "CLOSING",
  "BOUND",
]);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const viteBin = path.join(repoRoot, "node_modules", "vite", "bin", "vite.js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getListeningPidsWindows(port) {
  let output = "";
  try {
    output = execFileSync("netstat", ["-ano", "-p", "tcp"], {
      encoding: "utf8",
      windowsHide: true,
    });
  } catch {
    return [];
  }

  const pids = new Set();
  const portSuffix = `:${port}`;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const cols = line.split(/\s+/);
    if (cols.length < 5) continue;
    if (cols[0].toUpperCase() !== "TCP") continue;

    const localAddr = cols[1];
    const remoteAddr = cols[2];
    const stateUpper = cols[3].toUpperCase();
    const pid = Number.parseInt(cols[4], 10);

    if (!localAddr.endsWith(portSuffix)) continue;
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;

    // Match listening state across English ("LISTENING") and localized Windows outputs (e.g. German "ABHÖREN").
    const isWildcardRemote =
      remoteAddr === "0.0.0.0:0" || remoteAddr === "[::]:0" || remoteAddr === "*:*";
    const isListening =
      stateUpper === "LISTENING" ||
      stateUpper === "LISTEN" ||
      stateUpper.startsWith("ABH") ||
      (isWildcardRemote && !NON_LISTENING_TCP_STATES.has(stateUpper));

    if (isListening) {
      pids.add(pid);
    }
  }

  return [...pids];
}

function getWindowsProcessName(pid) {
  try {
    const output = execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-Process -Id ${pid} -ErrorAction SilentlyContinue).ProcessName`,
      ],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 3000,
      },
    );
    const trimmed = output.trim();
    return trimmed || null;
  } catch {
    return null;
  }
}

function canConnectHost(host, port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (connected) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(connected);
    };

    socket.setTimeout(120);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function isPortFreeWindows(port) {
  if (getListeningPidsWindows(port).length > 0) {
    return false;
  }
  const [v4Busy, v6Busy] = await Promise.all([
    canConnectHost("127.0.0.1", port),
    canConnectHost("::1", port),
  ]);
  return !v4Busy && !v6Busy;
}

async function cleanupStaleWindowsDevServer(port) {
  const pids = getListeningPidsWindows(port);
  if (pids.length === 0) {
    return;
  }

  let terminatedAny = false;

  for (const pid of pids) {
    const processName = getWindowsProcessName(pid);
    if (!processName) {
      continue;
    }

    const normalized = processName.toLowerCase().replace(/\.exe$/, "");
    if (!ALLOWED_STALE_PROCESS_NAMES.has(normalized)) {
      console.warn(
        `[dev-server] Port ${port} is currently in use by "${processName}" (PID ${pid}); leaving unrelated process untouched.`,
      );
      continue;
    }

    try {
      process.kill(pid);
      terminatedAny = true;
      console.log(
        `[dev-server] Terminated stale ${processName}.exe (PID ${pid}) holding port ${port}.`,
      );
    } catch (err) {
      if (err && typeof err === "object" && err.code !== "ESRCH") {
        console.warn(
          `[dev-server] Failed to terminate ${processName}.exe (PID ${pid}): ${err.message}`,
        );
      }
    }
  }

  if (!terminatedAny) {
    return;
  }

  const deadline = Date.now() + PORT_WAIT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isPortFreeWindows(port)) {
      return;
    }
    await sleep(PORT_POLL_INTERVAL_MS);
  }
}

async function main() {
  if (!fs.existsSync(viteBin)) {
    console.error(`[dev-server] Vite binary not found at: ${viteBin}`);
    process.exit(1);
  }

  if (process.platform === "win32") {
    try {
      execFileSync("taskkill", ["/F", "/IM", "clipmaid.exe"], {
        stdio: "ignore",
        windowsHide: true,
      });
    } catch {
      // Ignore when clipmaid.exe is not running
    }
    await cleanupStaleWindowsDevServer(DEV_PORT);
  }

  const child = spawn(process.execPath, [viteBin, ...process.argv.slice(2)], {
    cwd: repoRoot,
    stdio: "inherit",
  });

  const forwardSignal = (signal) => {
    if (!child.killed) {
      try {
        child.kill(signal);
      } catch {
        // Child may already be exiting.
      }
    }
  };

  process.on("SIGINT", () => forwardSignal("SIGINT"));
  process.on("SIGTERM", () => forwardSignal("SIGTERM"));

  child.on("error", (err) => {
    console.error(`[dev-server] Failed to start Vite: ${err.message}`);
    process.exit(1);
  });

  child.on("exit", (code, signal) => {
    if (typeof code === "number") {
      process.exit(code);
    }
    if (signal) {
      process.exit(1);
    }
    process.exit(0);
  });
}

main().catch((err) => {
  console.error(`[dev-server] Unexpected error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
