"use strict";

// phone_notify / phone_clipboard / phone_location / phone_calendar over the
// device.phone grant, with a fake device-link standing in for the phone.

import { test } from "node:test";
import assert from "node:assert/strict";
import { loadTools } from "../../../core/tools/registry.js";
import { createToolGrants } from "../../../core/policy/index.js";
import { formatLocal } from "../../../tools/device/lib/phone.js";

const NAMES = ["phone_notify", "phone_clipboard", "phone_location", "phone_calendar"];

function fakeLink({ off = [] } = {}) {
  const calls = [];
  let connected = false;
  return {
    calls,
    status: () => ({ connected }),
    connect: async () => { calls.push(["connect"]); connected = true; },
    call: async (fn, params) => {
      calls.push([fn, params]);
      const cap = { "device.phone.notify": "notify", "device.phone.clipboard.set": "clipboard", "device.phone.location": "location", "device.phone.calendar": "calendar" }[fn];
      if (off.includes(cap)) throw new Error(`phone access "${cap}" is off; the user can turn it on in the app under Cloud › ADB › Phone access`);
      if (fn === "device.phone.location") return { lat: 31.2304, lon: 121.4737, accuracyM: 35.4, time: Date.UTC(2026, 11, 19, 1, 0), provider: "fused", fresh: false };
      if (fn === "device.phone.calendar") {
        return {
          from: params.from, to: params.to,
          events: [
            { title: "Standup", start: params.from + 3600e3, end: params.from + 5400e3, allDay: false, location: "Room 2", calendar: "Work" },
            { title: "Holiday", start: params.from, end: params.from + 86400e3, allDay: true, calendar: "Home" },
          ],
        };
      }
      return { ok: true };
    },
  };
}

async function tool(name) { return (await loadTools()).get(name); }
function execFor(t, link) { return { capabilities: createToolGrants({ requires: t.requires, runtime: { deviceLink: link } }) }; }

test("phone tools load in the device group with the device.phone grant", async () => {
  const map = await loadTools();
  for (const name of NAMES) {
    const t = map.get(name);
    assert.ok(t, name);
    assert.equal(t.group, "device");
    assert.deepEqual(t.requires, ["device.phone"]);
  }
  assert.equal(map.get("phone_notify").mode, "write");
  assert.equal(map.get("phone_clipboard").mode, "write");
  assert.equal(map.get("phone_location").mode, "read");
  assert.equal(map.get("phone_calendar").mode, "read");
});

test("the device.phone grant exposes only the four phone commands", async () => {
  const link = fakeLink();
  const grant = createToolGrants({ requires: ["device.phone"], runtime: { deviceLink: link } })["device.phone"];
  assert.deepEqual(Object.keys(grant).sort(), ["calendar", "location", "notify", "setClipboard", "status"]);
  await grant.location();
  await grant.location();
  assert.deepEqual(link.calls.map((c) => c[0]), ["connect", "device.phone.location", "device.phone.location"]);
});

test("phone_notify and phone_clipboard send trimmed text and refuse empty text", async () => {
  const link = fakeLink();
  const notify = await tool("phone_notify");
  const out = await notify.run({ title: " Build ", text: " done " }, execFor(notify, link));
  assert.match(out.text, /^DONE: notification posted/);
  assert.deepEqual(link.calls.at(-1), ["device.phone.notify", { text: "done", title: "Build" }]);
  await assert.rejects(notify.run({ text: "  " }, execFor(notify, link)), /text is required/);

  const clip = await tool("phone_clipboard");
  const copied = await clip.run({ text: "https://example.com" }, execFor(clip, link));
  assert.match(copied.text, /19 characters copied/);
  assert.deepEqual(link.calls.at(-1), ["device.phone.clipboard.set", { text: "https://example.com" }]);
  await assert.rejects(clip.run({ text: "x".repeat(4001) }, execFor(clip, link)), /exceeds 4000/);
});

test("a switch turned off on the phone comes back as the phone's error", async () => {
  const link = fakeLink({ off: ["clipboard"] });
  const clip = await tool("phone_clipboard");
  await assert.rejects(clip.run({ text: "hi" }, execFor(clip, link)), /Phone access/);
});

test("phone_location renders the fix and says when it is not fresh", async () => {
  const t = await tool("phone_location");
  const out = await t.run({}, execFor(t, fakeLink()));
  assert.match(out.text, /^Location: 31\.23040, 121\.47370 \(±35 m\)/);
  assert.match(out.text, /last known fix, not a fresh one/);
  assert.match(out.text, /openstreetmap\.org\/\?mlat=31\.23040&mlon=121\.47370/);
  assert.equal(out.meta.fresh, false);
});

test("phone_calendar turns a date and days into the phone's range", async () => {
  const link = fakeLink();
  const t = await tool("phone_calendar");
  const out = await t.run({ from: "2026-12-21", days: 2 }, execFor(t, link));
  const [fn, params] = link.calls.at(-1);
  assert.equal(fn, "device.phone.calendar");
  const start = new Date(2026, 11, 21).getTime(); // local midnight
  assert.deepEqual(params, { from: start, to: start + 2 * 86400e3 });
  assert.match(out.text, /: 2 events/);
  assert.ok(out.text.includes(`- ${formatLocal(start + 3600e3)}–${formatLocal(start + 5400e3).slice(11)} "Standup" @ Room 2 [Work]`), out.text);
  assert.ok(out.text.includes(`- ${formatLocal(start, { dateOnly: true })} (all day) "Holiday" [Home]`), out.text);
  await assert.rejects(t.run({ days: 93 }, execFor(t, link)), /days must be 1–92/);
  await assert.rejects(t.run({ from: "soon" }, execFor(t, link)), /not a date/);
});

test("without device-link the phone tools say so", async () => {
  const t = await tool("phone_location");
  const exec = { capabilities: createToolGrants({ requires: t.requires, runtime: {} }) };
  await assert.rejects(t.run({}, exec), /device-link is not available/);
});
