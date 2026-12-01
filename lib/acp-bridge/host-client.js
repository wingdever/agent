"use strict";

// HTTP client for the ACP bridge. It speaks only the host's `/api/call`
// surface with a service token; it never imports core, never opens the store
// and never falls back to creating a local core.

export class HostClientError extends Error {
  constructor(message, { status = 0, code = "host_error", cause = null } = {}) {
    super(message);
    this.name = "HostClientError";
    this.status = status;
    this.code = code;
    this.cause = cause;
  }
}

function normalizeBaseUrl(value) {
  if (typeof value !== "string" || !value.trim()) throw new HostClientError("host URL is required");
  const text = value.trim();
  return /^https?:\/\//i.test(text) ? text.replace(/\/+$/, "") : "http://" + text.replace(/\/+$/, "");
}

function decodeError(payload, status) {
  const message = payload && typeof payload.error === "string"
    ? payload.error
    : "host call failed with HTTP " + status;
  return new HostClientError(message, {
    status,
    code: status === 400 ? "invalid_params" : "host_error",
  });
}

export class HostClient {
  constructor({ baseUrl, token, fetchImpl = fetch, timeoutMs = 0 } = {}) {
    this.baseUrl = normalizeBaseUrl(baseUrl);
    this.token = typeof token === "string" ? token.trim() : "";
    if (!this.token) throw new HostClientError("service token is required");
    this.fetchImpl = fetchImpl;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0;
  }

  async _request(fn, params, { onEvent, streaming } = {}) {
    const controller = this.timeoutMs ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      const response = await this.fetchImpl(this.baseUrl + "/api/call", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Agent-Service-Token": this.token,
        },
        body: JSON.stringify({ fn, params: params || {} }),
        signal: controller ? controller.signal : undefined,
      });
      if (!response.ok) {
        let payload = null;
        try { payload = await response.json(); } catch (_) {}
        throw decodeError(payload, response.status);
      }
      if (streaming || (response.headers.get("content-type") || "").includes("text/event-stream")) {
        return await this._readSse(response, onEvent);
      }
      return await response.json();
    } catch (error) {
      if (error instanceof HostClientError) throw error;
      throw new HostClientError(
        "host unreachable at " + this.baseUrl + ": " + ((error && error.message) || String(error)),
        { cause: error },
      );
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async _readSse(response, onEvent) {
    if (!response.body || typeof response.body.getReader !== "function") {
      throw new HostClientError("host returned an empty event stream");
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let result;
    let settled = false;

    const consume = (block) => {
      for (const line of block.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        let event;
        try { event = JSON.parse(data); } catch (_) { continue; }
        if (event.type === "error") {
          throw new HostClientError(String(event.error || "host stream error"), { code: "host_error" });
        }
        if (event.type === "result") {
          result = event.result == null ? null : event.result;
          settled = true;
          continue;
        }
        if (typeof onEvent === "function") onEvent(event);
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split("\n\n");
        buffer = blocks.pop() || "";
        for (const block of blocks) consume(block);
      }
      buffer += decoder.decode();
      if (buffer.trim()) consume(buffer);
    } finally {
      try { await reader.releaseLock(); } catch (_) {}
    }
    if (!settled) throw new HostClientError("host stream ended without a result");
    return result;
  }

  async createSession({ cwd, title } = {}) {
    return this._request("host.session.create", { cwd, title });
  }

  async listSessions({ cwd } = {}) {
    const result = await this._request("host.session.list", cwd ? { cwd } : {});
    return Array.isArray(result?.sessions) ? result.sessions : [];
  }

  async getSession({ sessionId, cwd } = {}) {
    return this._request("host.session.get", { sessionId, cwd });
  }

  async closeSession({ sessionId } = {}) {
    return this._request("host.session.close", { sessionId });
  }

  async prompt({ sessionId, text, model, effort, onEvent } = {}) {
    const params = { sessionId, text };
    if (model !== undefined) params.model = model;
    if (effort !== undefined) params.effort = effort;
    return this._request("host.chat", params, { onEvent, streaming: true });
  }

  async cancel({ sessionId } = {}) {
    return this._request("host.chat.cancel", { sessionId });
  }

  async respond({ id, kind, decision, answers, payload } = {}) {
    const params = { id, kind };
    if (decision !== undefined) params.decision = decision;
    if (answers !== undefined) params.answers = answers;
    if (payload !== undefined) params.payload = payload;
    return this._request("host.interaction.respond", params);
  }
}

export default HostClient;
