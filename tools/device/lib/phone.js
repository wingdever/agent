"use strict";

// Shared by the phone_* capability tools (device.phone grant).

export function requireDevicePhone(exec) {
  const grant = exec && exec.capabilities && exec.capabilities["device.phone"];
  if (!grant) throw new Error("device-link is not available in this execution context");
  return grant;
}

export function requireText(args, key = "text") {
  const text = typeof args[key] === "string" ? args[key].trim() : "";
  if (!text) throw new Error(`${key} is required`);
  if (text.length > 4000) throw new Error(`${key} exceeds 4000 characters`);
  return text;
}

const pad = (n) => String(n).padStart(2, "0");

/** Local "YYYY-MM-DD HH:mm" (this computer's time zone). */
export function formatLocal(ms, { dateOnly = false } = {}) {
  const d = new Date(ms);
  const date = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return dateOnly ? date : `${date} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
