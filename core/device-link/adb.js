"use strict";

// ADB TCP link: connects to a local port forwarded by `adb forward`
// (tcp:<local> -> tcp:<phone>). The phone app runs a TCP server speaking the
// same device-link frames, so everything above the byte link stays unchanged.
// Produces the standard link interface ({ send, onData, onClose, close }).

import net from "net";
import { execFile } from "child_process";
import { promisify } from "util";
const execFileAsync = promisify(execFile);

function openAdbLink({
  host = "127.0.0.1",
  port = 18766,
  connectTimeoutMs = 5000,
} = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return Promise.reject(new Error("invalid adb link port: " + port));
  }
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const dataHandlers = [];
    const closeHandlers = [];
    let closed = false;
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        socket.destroy();
        reject(new Error("adb link connect timeout to " + host + ":" + port));
      }
    }, connectTimeoutMs);

    socket.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        name: "adb-tcp",
        send(buffer) {
          if (closed) throw new Error("adb link closed");
          return new Promise((res, rej) => {
            socket.write(buffer, (err) => (err ? rej(err) : res()));
          });
        },
        onData(cb) { dataHandlers.push(cb); },
        onClose(cb) { closeHandlers.push(cb); if (closed) cb(); },
        close() {
          if (closed) return;
          closed = true;
          try { socket.destroy(); } catch (_) { /* ignore */ }
          for (const cb of closeHandlers) cb();
        },
      });
    });

    socket.on("data", (chunk) => {
      if (closed) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      for (const cb of dataHandlers) cb(buf);
    });
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error("adb link error: " + (err.message || err)));
        return;
      }
      if (!closed) for (const cb of closeHandlers) cb(err);
    });
    socket.on("close", () => {
      if (closed) return;
      closed = true;
      for (const cb of closeHandlers) cb();
    });
  });
}

// Build a link factory that establishes `adb forward` before connecting.
// localPort is the PC-side port; phonePort is where the mobile app listens.
function createAdbLinkFactory({
  adb = "adb",
  localPort = 18766,
  phonePort = 18766,
  host = "127.0.0.1",
  forward = true,
} = {}) {
  return async function adbLinkFactory() {
    if (forward) {
      try {
        await execFileAsync(adb, ["forward", `tcp:${localPort}`, `tcp:${phonePort}`], { timeout: 8000 });
      } catch (err) {
        throw new Error("adb forward failed: " + (err.message || err));
      }
    }
    return openAdbLink({ host, port: localPort });
  };
}

function removeAdbForward({ adb = "adb", localPort = 18766 } = {}) {
  return execFileAsync(adb, ["forward", "--remove", `tcp:${localPort}`], { timeout: 8000 }).catch(() => {});
}

const __exports = { openAdbLink, createAdbLinkFactory, removeAdbForward };
export { openAdbLink, createAdbLinkFactory, removeAdbForward };
export default __exports;
