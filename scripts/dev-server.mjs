import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEV_PORT = 1420;
const PORT_WAIT_TIMEOUT_MS = 1500;
const PORT_POLL_INTERVAL_MS = 150;
const ALLOWED_STALE_PROCESS_NAMES = new Set(["node", "esbuild"]);

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, "..");
const normalizedRepoRoot = repoRoot.replace(/\\/g, "/").toLowerCase();
const viteBin = path.join(repoRoot, "node_modules", "vite", "bin", "vite.js");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeForMatch(value) {
  return typeof value === "string" ? value.replace(/\\/g, "/").toLowerCase() : "";
}

function isProcessInWorkspace(procInfo) {
  if (!procInfo) return false;
  const execPath = normalizeForMatch(procInfo.ExecutablePath);
  const cmdLine = normalizeForMatch(procInfo.CommandLine);
  return (execPath === normalizedRepoRoot || execPath.startsWith(normalizedRepoRoot + "/") || cmdLine.includes(normalizedRepoRoot));
}

function runPowerShellJson(command) {
  try {
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", command],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 5000,
      },
    ).trim();
    if (!output) return [];
    const parsed = JSON.parse(output);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function getListeningPidsWindows(port) {
  const safePort = Number.parseInt(String(port), 10);
  if (!Number.isInteger(safePort) || safePort <= 0 || safePort > 65535) {
    return [];
  }

  const rows = runPowerShellJson(
    `@(Get-NetTCPConnection -LocalPort ${safePort} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique) | ConvertTo-Json -Compress`,
  );

  const pids = new Set();
  for (const row of rows) {
    const pid = Number.parseInt(String(row), 10);
    if (Number.isInteger(pid) && pid > 0 && pid !== process.pid) {
      pids.add(pid);
    }
  }
  return [...pids];
}

function getWindowsProcessInfo(pid) {
  const safePid = Number.parseInt(String(pid), 10);
  if (!Number.isInteger(safePid) || safePid <= 0) return null;

  const rows = runPowerShellJson(
    `Get-CimInstance Win32_Process -Filter "ProcessId=${safePid}" -ErrorAction SilentlyContinue | Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Compress`,
  );
  return rows[0] ?? null;
}

function cleanupWorkspaceClipmaidProcesses() {
  const rows = runPowerShellJson(
    `@(Get-CimInstance Win32_Process -Filter "Name='clipmaid.exe'" -ErrorAction SilentlyContinue | Select-Object ProcessId,Name,ExecutablePath,CommandLine) | ConvertTo-Json -Compress`,
  );

  for (const proc of rows) {
    const pid = Number.parseInt(String(proc?.ProcessId), 10);
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;

    if (!isProcessInWorkspace(proc)) {
      console.warn(
        `[dev-server] Leaving clipmaid.exe (PID ${pid}) running because it does not belong to this workspace.`,
      );
      continue;
    }

    try {
      process.kill(pid);
      console.log(
        `[dev-server] Terminated workspace clipmaid.exe (PID ${pid}).`,
      );
    } catch (err) {
      if (err && typeof err === "object" && err.code !== "ESRCH") {
        console.warn(
          `[dev-server] Failed to terminate clipmaid.exe (PID ${pid}): ${err.message}`,
        );
      }
    }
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
    const procInfo = getWindowsProcessInfo(pid);
    if (!procInfo?.Name) {
      continue;
    }

    const processName = String(procInfo.Name);
    const normalized = processName.toLowerCase().replace(/\.exe$/, "");
    if (!ALLOWED_STALE_PROCESS_NAMES.has(normalized)) {
      console.warn(
        `[dev-server] Port ${port} is currently in use by "${processName}" (PID ${pid}); leaving unrelated process untouched.`,
      );
      continue;
    }

    if (!isProcessInWorkspace(procInfo)) {
      console.warn(
        `[dev-server] Port ${port} is held by "${processName}" (PID ${pid}) outside this workspace; leaving unrelated process untouched.`,
      );
      continue;
    }

    try {
      process.kill(pid);
      terminatedAny = true;
      console.log(
        `[dev-server] Terminated stale workspace ${normalized}.exe (PID ${pid}) holding port ${port}.`,
      );
    } catch (err) {
      if (err && typeof err === "object" && err.code !== "ESRCH") {
        console.warn(
          `[dev-server] Failed to terminate ${normalized}.exe (PID ${pid}): ${err.message}`,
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
    cleanupWorkspaceClipmaidProcesses();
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
