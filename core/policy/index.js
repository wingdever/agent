"use strict";

// Policy subdomain entry: permission gates, filesystem policy and the tool
// capability facade. This is the only public surface of core/policy/.

export {
  PERMISSIONS_FILE,
  readPermissions,
  permissionFor,
  applyProfilePermissions,
} from "./permissions.js";

export {
  FS_POLICY_FILE,
  readFsPolicy,
  resolveFsPermission,
  resolveFsPermissionForPaths,
  fsPathsForTool,
} from "./fs-policy.js";

export {
  createRuntimeSlots,
  toolGrantTags,
  createToolGrants,
  createCapabilities,
  createToolCapabilities,
  toolCapabilityTags,
} from "./capabilities.js";
