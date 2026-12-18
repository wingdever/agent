"use strict";

// phone_location: where the phone is (device.phone.location).
import { requireDevicePhone, formatLocal } from "../lib/phone.js";

export default {
  async run(args = {}, exec = {}) {
    const phone = requireDevicePhone(exec);
    const fix = await phone.location();
    const lat = Number(fix.lat), lon = Number(fix.lon);
    const lines = [
      `Location: ${lat.toFixed(5)}, ${lon.toFixed(5)}` +
        (Number.isFinite(fix.accuracyM) ? ` (±${Math.round(fix.accuracyM)} m)` : ""),
      `Fix at ${formatLocal(fix.time)}` + (fix.provider ? ` from ${fix.provider}` : "") +
        (fix.fresh === false ? " — the phone's last known fix, not a fresh one (open the app on the phone for a fresh fix)" : ""),
      `Map: https://www.openstreetmap.org/?mlat=${lat.toFixed(5)}&mlon=${lon.toFixed(5)}#map=16/${lat.toFixed(5)}/${lon.toFixed(5)}`,
    ];
    return { text: lines.join("\n"), meta: { operation: "location", fresh: fix.fresh !== false } };
  },
};
