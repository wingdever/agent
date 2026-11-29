"use strict";

// What a proxy may do, expressed once.
//
// Each action carries a scope (who is allowed to do it) and a risk (how much
// damage a mistake causes). Scope and risk are different gates: a doc:readonly
// grant still lets you read a document you were not asked to read, so the risk
// gate is about intent, not permission.
//
// The table is split by platform domain under actions/. Each domain owns its
// action entries and domain helpers; this facade only merges the closed set and
// exposes the two lookups the gate needs. Adding an action is still a deliberate
// code change, which is what keeps the model's reach auditable.

import { httpMethod, docToken, openApiPath } from "./actions/shared.js";
import { DOC_ACTIONS } from "./actions/doc.js";
import { DRIVE_ACTIONS, driveListParams } from "./actions/drive.js";
import { SHEET_ACTIONS } from "./actions/sheet.js";
import { IM_ACTIONS } from "./actions/im.js";
import { CONTACT_ACTIONS } from "./actions/contact.js";
import { CALENDAR_ACTIONS } from "./actions/calendar.js";
import { API_ACTIONS } from "./actions/api.js";

export const RISK_LEVELS = Object.freeze(["read", "write", "high"]);

const ACTIONS = {
  ...DOC_ACTIONS,
  ...DRIVE_ACTIONS,
  ...SHEET_ACTIONS,
  ...IM_ACTIONS,
  ...CONTACT_ACTIONS,
  ...CALENDAR_ACTIONS,
  ...API_ACTIONS,
};

export const KNOWN_ACTIONS = Object.keys(ACTIONS);

export function actionSpec(action) {
  const spec = ACTIONS[action];
  if (!spec) return null;
  return spec;
}

/** Risk of one call. `api` is graded by method; everything else is fixed by the table. */
export function riskOf(action, params = {}) {
  const spec = ACTIONS[action];
  if (!spec) return null;
  if (typeof spec.risk === "function") return spec.risk(params);
  if (spec.risk !== "method") return spec.risk;
  const method = httpMethod(params.method);
  if (method === "GET" || method === "HEAD") return "read";
  if (method === "DELETE") return "high";
  return "write";
}

export { httpMethod, docToken, openApiPath, driveListParams };
export default { KNOWN_ACTIONS, actionSpec, riskOf, RISK_LEVELS };
