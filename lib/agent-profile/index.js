"use strict";

// Agent Profile contract facade. Implementations live in sibling modules:
//   shared.js    paths, file readers, small value helpers
//   normalize.js base lookup + overlay normalization
//   view.js      flat RPC/UI views
//   snapshot.js  child derivation + session snapshots
//   settings.js  settings merge + write-back shape

import { MAIN_PROFILE_ID, TOOL_MODES, PROFILE_SOURCES, PROFILE_FILES } from "./shared.js";
import {
  resolveToolsMode, normalizeProfile, loadBaseProfile, loadAgentProfile, loadMainProfile,
} from "./normalize.js";
import { profileToFlat, mainProfile, mainProfileObject, profileFor, chatOptions } from "./view.js";
import {
  deriveChildProfile, profileSnapshot, profileFromSnapshot, profileHash, persistSessionProfile,
} from "./snapshot.js";
import { effectiveSettings, profileWriteFiles } from "./settings.js";

export { MAIN_PROFILE_ID, TOOL_MODES, PROFILE_SOURCES };
export { resolveToolsMode, normalizeProfile, loadBaseProfile, loadAgentProfile, loadMainProfile };
export { profileToFlat, mainProfile, mainProfileObject, profileFor, chatOptions };
export { deriveChildProfile, profileSnapshot, profileFromSnapshot, profileHash, persistSessionProfile };
export { effectiveSettings, profileWriteFiles };
export const PROFILE_FILENAMES = PROFILE_FILES.slice();

export default {
  MAIN_PROFILE_ID,
  TOOL_MODES,
  normalizeProfile,
  loadBaseProfile,
  loadAgentProfile,
  loadMainProfile,
  mainProfile,
  mainProfileObject,
  profileToFlat,
  profileFor,
  chatOptions,
  deriveChildProfile,
  profileSnapshot,
  profileFromSnapshot,
  profileHash,
  effectiveSettings,
  profileWriteFiles,
};
