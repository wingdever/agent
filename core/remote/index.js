"use strict";

// Remote access (agent-specs docs/v2/remote/auth.md): the host key, the
// trusted client keys, and the pairing window. The mutual-TLS listener is
// core/transports/remote.js; the local management commands are
// core/rpc/handlers/remote.js.

import crypto from "crypto";
import os from "os";
import path from "path";
import { loadHostKey, selfSignedCert, fingerprint } from "./keys.js";
import { AuthorizedKeys, timestamp } from "./authorized-keys.js";
import { rpcError } from "../../lib/rpc-errors.js";

export const PAIRING_WINDOW_MS = 120_000;
const SEEN_WRITE_MS = 60_000;

export class RemoteAccess {
  constructor({ dir, now = () => Date.now() } = {}) {
    if (!dir) throw new Error("RemoteAccess requires dir");
    this.dir = dir;
    this.now = now;
    this.authorized = new AuthorizedKeys(path.join(dir, "authorized_keys"));
    this.host = null;      // { privateKey, pem, fingerprint }, loaded lazily
    this.url = null;       // set by the listener once it is up
    this.window = null;    // { code, expiresAt }
    this.pending = new Map(); // fingerprint -> { name, spki, at, resolve }
    this.seenAt = new Map();
    this.listen = null;    // () => Promise<server>, handed in by the entry (launcher)
    this.server = null;
  }

  // ---- listener (started and stopped live from the UI) ----

  setListener(listen) {
    this.listen = listen;
  }

  async startListener() {
    if (this.server) return;
    if (!this.listen) throw rpcError("internal", "remote access is not available in this entry");
    this.server = await this.listen();
  }

  async stopListener() {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.url = null;
    this.window = null;
    for (const fp of [...this.pending.keys()]) this.pending.get(fp).resolve(false);
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise((resolve) => server.close(() => resolve()));
  }

  // What the pairing panel shows; the pairing code only while its window is open.
  status() {
    const open = this.windowOpen();
    return {
      enabled: !!this.server,
      url: this.url,
      host: { name: this.hostName(), fingerprint: this.hostKey().fingerprint },
      pairing: open ? { code: this.window.code, expires_at: timestamp(new Date(this.window.expiresAt)) } : null,
      pending: this.pendingRequests(),
      devices: this.devices(),
    };
  }

  hostKey() {
    if (!this.host) this.host = loadHostKey(path.join(this.dir, "host_key"));
    return this.host;
  }

  hostName() {
    return os.hostname() || "agent";
  }

  tlsCredentials() {
    const host = this.hostKey();
    return { key: host.pem, cert: selfSignedCert(host.privateKey, this.hostName()) };
  }

  // The authorized client for a TLS peer's SPKI, or null.
  identify(spki) {
    if (!spki || !spki.length) return null;
    const fp = fingerprint(spki);
    const entry = this.authorized.find(fp);
    if (!entry) return null;
    const last = this.seenAt.get(fp) || 0;
    if (this.now() - last > SEEN_WRITE_MS) {
      this.seenAt.set(fp, this.now());
      this.authorized.touch(fp, new Date(this.now()));
    }
    return { fingerprint: fp, name: entry.name };
  }

  // ---- pairing ----

  startPairing() {
    if (!this.url) throw rpcError("invalid_params", "remote access is off: set remote.enabled in user/settings.json");
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const expiresAt = this.now() + PAIRING_WINDOW_MS;
    this.window = { code, expiresAt };
    return { v: 1, url: this.url, host: this.hostKey().fingerprint, code, expires_at: timestamp(new Date(expiresAt)) };
  }

  windowOpen() {
    return this.window && this.now() < this.window.expiresAt;
  }

  // remote.pair from a TLS peer. With a code: checked against the open window.
  // Without one: waits for the owner to allow it on this computer.
  async pair(spki, { name, code } = {}) {
    if (!spki || !spki.length) throw rpcError("unpaired", "a client certificate is required to pair");
    const fp = fingerprint(spki);
    const label = String(name || "").trim().slice(0, 80) || "device";
    const result = () => ({ host: { name: this.hostName(), fingerprint: this.hostKey().fingerprint }, client: { fingerprint: fp } });
    if (this.authorized.find(fp)) {
      this.authorized.add(spki, label);
      return result();
    }
    if (code !== undefined && code !== null && code !== "") {
      const ok = this.windowOpen() && crypto.timingSafeEqual(Buffer.from(String(code).padEnd(6)), Buffer.from(this.window.code.padEnd(6)));
      if (!ok) throw rpcError("unpaired", "pairing code is wrong or has expired");
      this.window = null;
      this.authorized.add(spki, label);
      return result();
    }
    const allowed = await new Promise((resolve) => {
      const previous = this.pending.get(fp);
      if (previous) previous.resolve(false);
      const timer = setTimeout(() => { this.pending.delete(fp); resolve(false); }, PAIRING_WINDOW_MS);
      this.pending.set(fp, {
        name: label, spki, at: this.now(),
        resolve: (value) => { clearTimeout(timer); this.pending.delete(fp); resolve(value); },
      });
    });
    if (!allowed) throw rpcError("unpaired", "pairing was not allowed on the computer");
    this.authorized.add(spki, label);
    return result();
  }

  pendingRequests() {
    return [...this.pending.entries()].map(([fp, p]) => ({ fingerprint: fp, name: p.name, requested_at: timestamp(new Date(p.at)) }));
  }

  answer(fp, allow) {
    const entry = this.pending.get(fp);
    if (!entry) throw rpcError("not_found", "no pairing request from " + fp);
    entry.resolve(allow === true);
    return { ok: true };
  }

  devices() {
    return this.authorized.list();
  }

  revoke(fp) {
    if (!this.authorized.remove(fp)) throw rpcError("not_found", "no paired device " + fp);
    return { ok: true };
  }
}

const __exports = { RemoteAccess, PAIRING_WINDOW_MS };
export default __exports;
