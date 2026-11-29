"use strict";

// Calendar: agenda, create (with invitees) and delete.

import { required, plainText } from "./shared.js";
import { ChannelError, ERROR_KINDS } from "../../../accounts/errors.js";

const CALENDAR_SCOPES = Object.freeze({ read: "calendar:calendar:readonly", write: "calendar:calendar" });

function calendarIdOf(params) {
  return String(params.calendarId || params.calendar_id || "primary");
}

/** Epoch seconds -> ISO 8601 in the event's own zone, so both routes agree. */
function isoInZone(epochSeconds, zone) {
  const date = new Date(Number(epochSeconds) * 1000);
  if (!zone) return date.toISOString();
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(date);
    const pick = (type) => parts.find((part) => part.type === type)?.value || "00";
    const naive = `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}:${pick("second")}`;
    // The offset is the difference between "this wall clock read as UTC" and the
    // real instant -- the only way to get "+08:00" out of Intl.
    const offsetMinutes = Math.round((Date.parse(`${naive}Z`) - date.getTime()) / 60000);
    const sign = offsetMinutes >= 0 ? "+" : "-";
    const abs = Math.abs(offsetMinutes);
    return `${naive}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
  } catch (_) {
    return date.toISOString();
  }
}

/** A calendar time argument: epoch seconds, ISO 8601, or YYYY-MM-DD (local midnight). */
function calendarTime(value, name) {
  const raw = String(value === undefined || value === null ? "" : value).trim();
  if (!raw) throw new TypeError(`calendar: "${name}" is empty`);
  if (/^\d{10,}$/.test(raw)) return { epoch: Number(raw), date: "" };
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const epoch = Math.floor(Date.parse(`${raw}T00:00:00+08:00`) / 1000);
    return { epoch, date: raw };
  }
  const epoch = Math.floor(Date.parse(raw) / 1000);
  if (Number.isNaN(epoch)) {
    throw new TypeError(`calendar: ${name} must be ISO 8601 (2026-11-24T10:00:00+08:00), YYYY-MM-DD or epoch seconds, got "${raw}"`);
  }
  return { epoch, date: "" };
}

function calendarZone(params) {
  return String(params.timeZone || params.timezone || "Asia/Shanghai");
}

/** agenda window: explicit from/to, or "today" in the caller's configured zone. */
function calendarWindow(params) {
  if (params.from || params.to) {
    const from = calendarTime(params.from, "from");
    const to = calendarTime(params.to, "to");
    if (to.epoch <= from.epoch) throw new TypeError("calendar.agenda: \"to\" must be after \"from\"");
    return { start: from.epoch, end: to.epoch };
  }
  const zone = calendarZone(params);
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const pick = (type) => parts.find((part) => part.type === type)?.value || "01";
  const today = `${pick("year")}-${pick("month")}-${pick("day")}`;
  const start = Math.floor(Date.parse(`${today}T00:00:00+08:00`) / 1000);
  return { start, end: start + 86400 };
}

/** ISO for the CLI (which converts to epoch itself) out of an epoch + zone. */
function calendarIso(epoch, zone) {
  const iso = isoInZone(epoch, zone);
  return iso;
}

function normalizeEvent(raw = {}, fallbackZone = "") {
  const start = raw.start_time || {};
  const end = raw.end_time || {};
  const allDay = Boolean(start.date);
  // All-day events carry dates, not instants, so the platform often omits a
  // timezone. Falling back to UTC would label a date the caller read as Asia/Shanghai
  // with a zone it never had; use the zone the request was made in instead.
  const zone = start.timezone || end.timezone || fallbackZone || "";
  const asTime = (value) => (value.datetime ? String(value.datetime) : value.timestamp ? isoInZone(value.timestamp, value.timezone || zone) : "");
  const organizer = raw.event_organizer || {};
  const appLink = raw.app_link || "";
  // All-day events are stored with an *exclusive* end date: asking for 11-26..11-27
  // answers start 11-26 end 11-28. Reporting the stored exclusive date would make
  // every caller re-derive "last day", so return the inclusive one and say all_day.
  const inclusiveEnd = (date) => {
    if (!date) return "";
    const day = Date.parse(`${date}T00:00:00Z`) - 86400000;
    return Number.isNaN(day) ? date : new Date(day).toISOString().slice(0, 10);
  };
  return {
    event_id: raw.event_id || raw.key || "",
    summary: raw.summary || "",
    all_day: allDay,
    start: allDay ? String(start.date) : asTime(start),
    end: allDay ? inclusiveEnd(String(end.date)) : asTime(end),
    // A date has no timezone. The platform sometimes fills one in anyway (UTC),
    // which would mislabel a plain date; omit it instead of guessing.
    ...(allDay || !zone ? {} : { timezone: zone }),
    ...(raw.recurrence ? { recurring: true, recurrence: String(raw.recurrence) } : {}),
    ...(raw.is_exception ? { is_exception: true } : {}),
    ...(raw.status ? { status: String(raw.status) } : {}),
    ...(raw.self_rsvp_status ? { self_rsvp: String(raw.self_rsvp_status) } : {}),
    ...(raw.description ? { description: plainText(raw.description) } : {}),
    ...(raw.location ? { location: String(raw.location.name || raw.location) } : {}),
    ...(organizer.user_id ? { organizer: { open_id: organizer.user_id, name: organizer.display_name || "" } } : {}),
    ...(appLink ? { app_link: appLink } : {}),
  };
}


function attendeeListOf(params) {
  const raw = params.attendees ?? params.attendeeIds ?? params.attendee_ids;
  if (raw === undefined || raw === null || raw === "") return [];
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  return list
    .map((id) => String(id).trim())
    .filter(Boolean)
    .map((id) => {
      const type = id.startsWith("ou_") ? "user" : id.startsWith("omm_") ? "room" : id.startsWith("oc_") ? "chat" : "";
      if (!type) throw new TypeError(`calendar.create: attendee "${id}" must be an open_id (ou_), chat id (oc_) or room id (omm_)`);
      return { type, id };
    });
}

function eventTimesOf(params) {
  const allDay = params.allDay === true || params.all_day === true;
  const start = calendarTime(params.start, "start");
  const end = calendarTime(params.end, "end");
  if (allDay) {
    if (!start.date || !end.date) throw new TypeError('calendar.create: allDay needs "start" and "end" as YYYY-MM-DD (the last day is inclusive)');
    if (Date.parse(end.date) < Date.parse(start.date)) throw new TypeError("calendar.create: end date is before the start date");
    // Inclusive end goes to the platform as-is; it stores exclusive (+1 day) and
    // normalizeEvent subtracts the day back when reading.
    return { allDay: true, startIso: start.date, endIso: end.date, body: { start_time: { date: start.date }, end_time: { date: end.date } } };
  }
  if (end.epoch <= start.epoch) throw new TypeError('calendar.create: "end" must be after "start"');
  const zone = calendarZone(params);
  return {
    allDay: false,
    startIso: calendarIso(start.epoch, zone),
    endIso: calendarIso(end.epoch, zone),
    body: {
      start_time: { timestamp: String(start.epoch), timezone: zone },
      end_time: { timestamp: String(end.epoch), timezone: zone },
    },
  };
}

function calendarCreateArgs(params) {
  const times = eventTimesOf(params);
  const summary = required(params.summary || params.title, "summary");
  const attendees = attendeeListOf(params);
  return [
    "calendar",
    "+create",
    "--summary",
    summary,
    "--start",
    times.startIso,
    "--end",
    times.endIso,
    ...(params.description ? ["--description", String(params.description)] : []),
    ...(attendees.length ? ["--attendee-ids", attendees.map((a) => a.id).join(",")] : []),
    ...(params.calendarId || params.calendar_id ? ["--calendar-id", calendarIdOf(params)] : []),
  ];
}

function calendarCreateTarget(params) {
  const times = eventTimesOf(params);
  return {
    method: "POST",
    path: `/open-apis/calendar/v4/calendars/${encodeURIComponent(calendarIdOf(params))}/events`,
    data: {
      summary: required(params.summary || params.title, "summary"),
      ...(params.description ? { description: String(params.description) } : {}),
      ...times.body,
    },
  };
}

/**
 * The oauth route needs the attendee call as a second request. lark-cli rolls the
 * event back when that second call fails ("on failure: auto-delete event"), so a
 * half-created event with no invitees is a state neither route should leave behind.
 */
async function calendarCreateRun(ctx) {
  const times = eventTimesOf(ctx.params);
  // cli route: one command that already does create + invite (+ rollback).
  if (!ctx.http) {
    const data = await ctx.cli(calendarCreateArgs(ctx.params));
    return calendarCreateShape(data, ctx.params, times);
  }
  const created = await ctx.http(calendarCreateTarget(ctx.params));
  const event = created.event || created;
  const eventId = event.event_id || "";
  const attendees = attendeeListOf(ctx.params);
  if (!attendees.length) return calendarCreateShape(created, ctx.params, times);

  const typeParams = { user_id_type: "open_id" };
  try {
    const added = await ctx.http({
      method: "POST",
      path: `/open-apis/calendar/v4/calendars/${encodeURIComponent(calendarIdOf(ctx.params))}/events/${encodeURIComponent(eventId)}/attendees`,
      params: typeParams,
      data: {
        attendees: attendees.map((a) => ({
          type: a.type,
          ...(a.type === "user" ? { user_id: a.id } : a.type === "chat" ? { chat_id: a.id } : { room_id: a.id }),
        })),
        need_notification: ctx.params.notify !== false,
      },
    });
    const out = calendarCreateShape(created, ctx.params, times);
    const list = added.attendees || [];
    return {
      ...out,
      attendees: list.map((a) => ({
        open_id: a.user_id || "",
        name: a.display_name || "",
        type: a.type || "user",
        rsvp: a.rsvp_status || "",
      })),
    };
  } catch (err) {
    // Leaving an event behind would be a silent side effect of a failed invite.
    try {
      await ctx.http({
        method: "DELETE",
        path: `/open-apis/calendar/v4/calendars/${encodeURIComponent(calendarIdOf(ctx.params))}/events/${encodeURIComponent(eventId)}`,
        params: { need_notification: "false" },
      });
    } catch (_) {
      throw new ChannelError(ERROR_KINDS.PLATFORM, `${err.message}; and the created event ${eventId} could not be deleted, so it still exists`);
    }
    throw new ChannelError(ERROR_KINDS.PLATFORM, `${err.message}; the created event ${eventId} was deleted again, so no invitation went out`);
  }
}

/** cli answers {event_id, start, end}; oauth answers {event}. One shape for both. */
function calendarCreateShape(data = {}, params = {}, times = null) {
  const event = data.event || data;
  const shape = normalizeEvent(event, calendarZone(params));
  const start = shape.start || data.start || (times && times.startIso) || "";
  const end = shape.end || data.end || (times && times.endIso) || "";
  // lark-cli turns a date range into a timed block (00:00:00 - 23:59:59), so an
  // "all-day" request on that route is not an all-day event on the platform.
  // Reporting the request instead of the result would be a quiet lie, so report
  // the result and say why.
  const allDayAsked = Boolean(times ? times.allDay : shape.all_day);
  const timedStart = /T\d{2}:\d{2}/.test(String(start));
  const allDay = allDayAsked && !timedStart;
  const drift = allDayAsked && timedStart
    ? "lark-cli creates an all-day request as a timed 00:00:00-23:59:59 event; the oauth route stores a real all-day event"
    : "";
  return {
    event_id: event.event_id || data.event_id || "",
    summary: event.summary || data.summary || String(params.summary || params.title || ""),
    all_day: allDay,
    start,
    end,
    ...(allDay ? {} : { timezone: shape.timezone || calendarZone(params) }),
    ...(drift ? { notice: drift } : {}),
    ...(data.app_link ? { app_link: String(data.app_link) } : shape.app_link ? { app_link: shape.app_link } : {}),
  };
}

function calendarAgendaArgs(params) {
  const window = calendarWindow(params);
  const zone = calendarZone(params);
  return [
    "calendar",
    "+agenda",
    "--start",
    calendarIso(window.start, zone),
    "--end",
    calendarIso(window.end, zone),
    ...(params.calendarId || params.calendar_id ? ["--calendar-id", calendarIdOf(params)] : []),
  ];
}

function calendarAgendaShape(data, params = {}) {
  const items = Array.isArray(data) ? data : data.items || [];
  return {
    events: items.map((item) => normalizeEvent(item, calendarZone(params))),
    count: items.length,
  };
}

function calendarDeleteArgs(params) {
  const eventId = required(params.eventId || params.event_id || params.event, "eventId");
  return [
    "calendar",
    "+delete",
    "--event-id",
    String(eventId),
    ...(params.calendarId || params.calendar_id ? ["--calendar-id", calendarIdOf(params)] : []),
    ...(params.applyTo || params.apply_to ? ["--apply-to", String(params.applyTo || params.apply_to)] : []),
    ...(params.notify === false ? ["--notify=false"] : []),
    // The CLI asks for confirmation on its own; the risk gate in front of this
    // action already asked, and a second prompt inside a script would just hang.
    "--yes",
  ];
}

function calendarDeleteTarget(params) {
  const eventId = required(params.eventId || params.event_id || params.event, "eventId");
  return {
    method: "DELETE",
    path: `/open-apis/calendar/v4/calendars/${encodeURIComponent(calendarIdOf(params))}/events/${encodeURIComponent(String(eventId))}`,
    params: {
      need_notification: params.notify === false ? "false" : "true",
      ...(params.applyTo || params.apply_to ? { apply_to: String(params.applyTo || params.apply_to) } : {}),
    },
  };
}

function calendarDeleteShape(data = {}, params = {}) {
  const deleted = data.deleted_event || {};
  return {
    event_id: deleted.event_id || String(params.eventId || params.event_id || params.event || ""),
    deleted: data.error ? false : true,
    ...(deleted.action ? { action: String(deleted.action) } : {}),
    apply_to: data.apply_to || String(params.applyTo || params.apply_to || ""),
    notify: params.notify !== false,
  };
}


/** Accepts a bare folder token or a /drive/folder/<token> URL. */

export const CALENDAR_ACTIONS = {
  "calendar.agenda": {
    scope: CALENDAR_SCOPES.read,
    risk: "read",
    args: (params) => calendarAgendaArgs(params),
    http: (params) => {
      const window = calendarWindow(params);
      return {
        method: "GET",
        path: `/open-apis/calendar/v4/calendars/${encodeURIComponent(calendarIdOf(params))}/events/instance_view`,
        params: { start_time: String(window.start), end_time: String(window.end) },
      };
    },
    shape: (data) => calendarAgendaShape(data),
  },

  "calendar.create": {
    scope: CALENDAR_SCOPES.write,
    risk: "write",
    args: (params) => calendarCreateArgs(params),
    // Two requests on oauth (invitees are a separate endpoint), one command on cli.
    run: (ctx) => calendarCreateRun(ctx),
    shape: (data, params) => calendarCreateShape(data, params),
  },

  "calendar.delete": {
    scope: CALENDAR_SCOPES.write,
    risk: "high",
    args: (params) => calendarDeleteArgs(params),
    http: (params) => calendarDeleteTarget(params),
    shape: (data, params) => calendarDeleteShape(data, params),
  },
};
