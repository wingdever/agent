"use strict";

// HTTP/SSE client for one worker bridge. The router dispatches assignments
// through this client and receives structured Report frames over the bridge's
// SSE stream. It never starts a worker process itself.

export function createBridgeClient({
  endpoint,
  token,
  fetchImpl = globalThis.fetch,
  log = () => {},
} = {}) {
  if (typeof endpoint !== "string" || !endpoint.trim()) {
    throw new Error("bridge client needs an endpoint");
  }
  const base = endpoint.replace(/\/+$/, "");
  const headers = {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };

  async function request(route, options = {}) {
    const response = await fetchImpl(`${base}${route}`, {
      ...options,
      headers: { ...headers, ...(options.headers || {}) },
    });
    const text = await response.text();
    let body;
    try { body = text ? JSON.parse(text) : {}; } catch (_) { body = { raw: text }; }
    if (!response.ok) throw new Error(body.error || `bridge returned ${response.status}`);
    return body;
  }

  async function postAssignment({ assignmentId, prompt, cwd, sessionKey = null, resumeSessionId = null }) {
    return request("/assignments", {
      method: "POST",
      body: JSON.stringify({ assignmentId, prompt, cwd, sessionKey, resumeSessionId }),
    });
  }

  async function cancel(assignmentId) {
    return request(`/assignments/${encodeURIComponent(assignmentId)}/cancel`, { method: "POST" });
  }

  async function health() {
    return request("/health");
  }

  async function openSession({ cwd } = {}) {
    return request("/sessions", {
      method: "POST",
      body: JSON.stringify({ cwd }),
    });
  }

  async function promptSession(sessionId, text) {
    return request(`/sessions/${encodeURIComponent(sessionId)}/prompt`, {
      method: "POST",
      body: JSON.stringify({ text }),
    });
  }

  async function closeSession(sessionId) {
    return request(`/sessions/${encodeURIComponent(sessionId)}`, { method: "DELETE" });
  }

  async function closeTaskSession(sessionKey) {
    return request(`/task-sessions/${encodeURIComponent(sessionKey)}`, { method: "DELETE" });
  }

  // Subscribe to Report frames. `onFrame` receives every parsed SSE frame.
  // The caller owns reconnection via `signal` and `since` in the URL.
  async function subscribe({ since = null, signal, onFrame }) {
    if (!signal) throw new Error("bridge subscribe needs an AbortSignal");
    const query = since == null ? "" : `?since=${encodeURIComponent(since)}`;
    const response = await fetchImpl(`${base}/assignments/subscribe${query}`, {
      headers: { ...headers, Accept: "text/event-stream" },
      signal,
    });
    if (!response.ok) throw new Error(`bridge subscribe returned ${response.status}`);
    if (!response.body) throw new Error("bridge subscribe returned no body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n\n")) !== -1) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        for (const line of block.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (!raw || raw === "[DONE]") continue;
          let frame;
          try { frame = JSON.parse(raw); }
          catch (err) {
            log(`[bridge] bad frame: ${(err && err.message) || err}`);
            continue;
          }
          // A frame handler failure must reach the subscribe loop: the router
          // reconnects from the last acknowledged seq and the bridge replays
          // the Report. Parse errors are local and can be skipped.
          await onFrame(frame);
        }
      }
    }
  }

  return {
    endpoint: base,
    postAssignment,
    cancel,
    health,
    subscribe,
    openSession,
    promptSession,
    closeSession,
    closeTaskSession,
  };
}

export default { createBridgeClient };
