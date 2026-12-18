"use strict";

// phone_clipboard: put text on the phone's clipboard (device.phone.clipboard.set).
import { requireDevicePhone, requireText } from "../lib/phone.js";

export default {
  async run(args = {}, exec = {}) {
    const phone = requireDevicePhone(exec);
    const text = requireText(args);
    await phone.setClipboard({ text });
    return { text: `DONE: ${text.length} characters copied to the phone's clipboard`, meta: { operation: "clipboard", length: text.length } };
  },
};
