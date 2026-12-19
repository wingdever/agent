"use strict";

// Keys for remote access (agent-specs docs/v2/remote/auth.md): ECDSA P-256,
// public keys as SPKI DER, fingerprints as "SHA256:" + unpadded base64 of the
// SPKI's SHA-256. The host certificate is self-signed and built here, so no
// X.509 library is needed: clients pin its key, nobody checks a CA chain.

import crypto from "crypto";
import fs from "fs";
import path from "path";

export function fingerprint(spkiDer) {
  return "SHA256:" + crypto.createHash("sha256").update(spkiDer).digest("base64").replace(/=+$/, "");
}

export function spkiOf(key) {
  return crypto.createPublicKey(key).export({ type: "spki", format: "der" });
}

// ---- minimal DER ----

function tlv(tag, body) {
  const n = body.length;
  let len;
  if (n < 0x80) len = Buffer.from([n]);
  else {
    const bytes = [];
    for (let v = n; v > 0; v >>= 8) bytes.unshift(v & 0xff);
    len = Buffer.from([0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));

function oid(text) {
  const nums = text.split(".").map(Number);
  const out = [40 * nums[0] + nums[1]];
  for (const n of nums.slice(2)) {
    const chunk = [n & 0x7f];
    for (let v = n >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Buffer.from(out));
}

function utcTime(date) {
  const p = (n) => String(n).padStart(2, "0");
  const text = p(date.getUTCFullYear() % 100) + p(date.getUTCMonth() + 1) + p(date.getUTCDate())
    + p(date.getUTCHours()) + p(date.getUTCMinutes()) + p(date.getUTCSeconds()) + "Z";
  return tlv(0x17, Buffer.from(text, "ascii"));
}

const ECDSA_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

function name(commonName) {
  return seq(set(seq(oid("2.5.4.3"), tlv(0x0c, Buffer.from(commonName, "utf8")))));
}

// A v1 self-signed certificate for `privateKey` (a KeyObject or PEM).
export function selfSignedCert(privateKey, commonName = "agent", now = new Date()) {
  const serial = crypto.randomBytes(16);
  serial[0] &= 0x7f;
  const notAfter = new Date(now.getTime());
  notAfter.setUTCFullYear(notAfter.getUTCFullYear() + 20);
  const tbs = seq(
    tlv(0x02, serial),
    ECDSA_SHA256,
    name(commonName),
    seq(utcTime(new Date(now.getTime() - 60_000)), utcTime(notAfter)),
    name(commonName),
    spkiOf(privateKey),
  );
  const signature = crypto.sign("sha256", tbs, { key: privateKey, dsaEncoding: "der" });
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));
  return "-----BEGIN CERTIFICATE-----\n" + der.toString("base64").match(/.{1,64}/g).join("\n") + "\n-----END CERTIFICATE-----\n";
}

// The host key, created on first use and kept owner-readable only.
export function loadHostKey(file) {
  if (!fs.existsSync(file)) {
    const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
  }
  const pem = fs.readFileSync(file, "utf8");
  const privateKey = crypto.createPrivateKey(pem);
  return { privateKey, pem, fingerprint: fingerprint(spkiOf(privateKey)) };
}

const __exports = { fingerprint, spkiOf, selfSignedCert, loadHostKey };
export default __exports;
