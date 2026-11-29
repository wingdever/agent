"use strict";

import fs from "fs";
import path from "path";
import { fileURLToPath as __fileURLToPath } from "node:url";
import { dirname as __pathDirname } from "node:path";
const __dirname = __pathDirname(__fileURLToPath(import.meta.url));

// The generic base agent/loops.json is empty by default: hooks are
// profile-owned, never a code-level fallback every subagent inherits. The main
// profile hooks live in agents/main/loops.json; a bot's hooks live in
// agents/<id>/loops.json.
const DEFAULT_PROFILE_ID = "main";
const DEFAULT_AGENTS_DIR = path.join(__dirname, "..", "..", "agents");
const PROFILE_ID_PATTERN = /^[a-z][a-z0-9-]*$/;

// Translation is a user-facing feature of the main profile. It is written
// explicitly to agents/main/loops.json; no implicit code default exists.
const DEFAULT_HOOKS = [];

function normalizeProfileId(profileId) {
  const id = String(profileId || DEFAULT_PROFILE_ID).trim();
  if (!PROFILE_ID_PATTERN.test(id)) throw new TypeError(`invalid agent profile id "${id}"`);
  return id;
}

function profileLoopsFile(profileId = DEFAULT_PROFILE_ID, { agentsDir = DEFAULT_AGENTS_DIR } = {}) {
  return path.join(agentsDir, normalizeProfileId(profileId), "loops.json");
}

const LOOPS_FILE = profileLoopsFile(DEFAULT_PROFILE_ID);

// A missing/broken file is an empty overlay. It must not silently re-enable
// translation for every child agent.
function readLoops(profileId = DEFAULT_PROFILE_ID, options = {}) {
  try {
    const data = JSON.parse(fs.readFileSync(profileLoopsFile(profileId, options), "utf8"));
    return Array.isArray(data) ? data : [];
  } catch (_) {
    return [];
  }
}

// Persist the whole hooks array (overall replace, not incremental). No
// validation here: callers validate first (see validateHooks).
function writeLoops(hooksArray, profileId = DEFAULT_PROFILE_ID, options = {}) {
  const file = profileLoopsFile(profileId, options);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(hooksArray, null, 2));
  return hooksArray;
}

// Validate a hooks overlay against the live node set.
//   - slot must be one of before | after | onError
//   - on must be an existing CORE node id
//   - target must be an existing node id (core OR builtin)
//   - no fully-duplicate (on + slot + target) entries
// "next" is NOT part of the payload and is never validated here.
// Throws an Error with a clear message on the first violation; returns the array.
function validateHooks(hooksArray, coreNodeIds, allNodeIds) {
  if (!Array.isArray(hooksArray)) {
    throw new Error("loops.upsert: hooks must be an array");
  }
  const slots = new Set(["before", "after", "onError"]);
  const coreSet = new Set(coreNodeIds);
  const allSet = new Set(allNodeIds);
  const seen = new Set();

  for (let i = 0; i < hooksArray.length; i += 1) {
    const entry = hooksArray[i];
    const where = "hooks[" + i + "]";
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new Error(where + " must be an object { on, slot, target }");
    }
    if (!slots.has(entry.slot)) {
      throw new Error(where + ".slot invalid: '" + entry.slot + "' (expected before|after|onError)");
    }
    if (!coreSet.has(entry.on)) {
      throw new Error(where + ".on invalid: '" + entry.on + "' is not an existing core node");
    }
    if (!allSet.has(entry.target)) {
      throw new Error(where + ".target invalid: '" + entry.target + "' is not an existing node");
    }
    const key = entry.on + "|" + entry.slot + "|" + entry.target;
    if (seen.has(key)) {
      throw new Error(where + " duplicate hook (on+slot+target): " + key);
    }
    seen.add(key);
  }
  return hooksArray;
}

const __exports = {
  LOOPS_FILE,
  DEFAULT_HOOKS,
  DEFAULT_PROFILE_ID,
  DEFAULT_AGENTS_DIR,
  profileLoopsFile,
  readLoops,
  writeLoops,
  validateHooks,
};
export {
  LOOPS_FILE,
  DEFAULT_HOOKS,
  DEFAULT_PROFILE_ID,
  DEFAULT_AGENTS_DIR,
  profileLoopsFile,
  readLoops,
  writeLoops,
  validateHooks,
};
export default __exports;
