import { createToolGrants } from "../../core/capabilities.js";

// Test fixture: preserve legacy handles as the runtime bag, but expose only the
// declared grants as exec.capabilities. Tools are expected to use the grants.
export function withGrants(exec, requires) {
  const runtime = { ...exec };
  return { ...exec, capabilities: createToolGrants({ requires, runtime }) };
}
