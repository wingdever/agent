"use strict";

// phone_notify: one notification on the phone (device.phone.notify).
import { requireDevicePhone, requireText } from "../lib/phone.js";

export default {
  async run(args = {}, exec = {}) {
    const phone = requireDevicePhone(exec);
    const text = requireText(args);
    const params = { text };
    if (typeof args.title === "string" && args.title.trim()) params.title = args.title.trim().slice(0, 200);
    await phone.notify(params);
    return { text: "DONE: notification posted on the phone", meta: { operation: "notify" } };
  },
};
