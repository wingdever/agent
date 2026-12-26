"use strict";
import { findProvider } from "./../../lib/provider-config.js";

// DeepSeek LLM provider adapter (discovery style).
// DeepSeek exposes an OpenAI-compatible /models endpoint (data[]) with only
// basic fields (id/object/owned_by); reasoning levels are not in the response,
// so adapt maps name + fee only and reasoning levels stay UI-maintained.
//
// schema (user/providers.json):
//   provider: { name, base_url, api_key?, description?, models: [{ name, fee, effort?: { supported_levels, default_level } }] }

async function fetchModels({ baseUrl, apiKey }) {
  const url = baseUrl.replace(/\/$/, "") + "/models";
  const headers = { Accept: "application/json" };
  if (apiKey) headers.Authorization = "Bearer " + apiKey;
  try {
    const res = await fetch(url, { method: "GET", headers });
    const text = await res.text();
    let body = text;
    try { body = JSON.parse(text); } catch (_) { /* 保留文本 */ }
    return { provider: "deepseek", base_url: baseUrl, fetchedAt: new Date().toISOString(), status: res.status, body };
  } catch (e) {
    return { provider: "deepseek", base_url: baseUrl, fetchedAt: new Date().toISOString(), status: 0, body: String(e.message || e), error: true };
  }
}

function extractModelList(body) {
  if (!body || typeof body !== "object") return [];
  const list = Array.isArray(body.data) ? body.data : Array.isArray(body.models) ? body.models : [];
  return list.filter((m) => m && (m.id || m.name));
}

function adaptModel(m) {
  const name = m.id || m.name;
  // DeepSeek 官方模型默认付费；这里统一标 "paid"，可由 UI 覆盖。
  const out = { name, fee: "paid", enabled: false };
  // DeepSeek 的 /models 不暴露推理等级，由模块声明基线（见下方 __provider.effortLevels）。
  const levels = __provider.effortLevels;
  if (levels && levels.length) {
    out.effort = { supported_levels: levels.slice() };
    if (__provider.effortDefault) out.effort.default_level = __provider.effortDefault;
  }
  return out;
}

const __provider = {
  name: "deepseek",
  baseUrl: "https://api.deepseek.com",
  apiKeyEnv: "DEEPSEEK_API_KEY",
  // DeepSeek 支持 thinking 参数（none 关推理时发 thinking.disabled），其余等级发 reasoning_effort。
  // 关闭推理档用 "none"（与 radeon/OpenAI 一致），不用 off。
  reasoningParam: "thinking",
  // DeepSeek 的 /models 不暴露推理等级，此处声明基线：实测可用 none/low/high/max。
  effortLevels: ["none", "low", "high", "max"],
  effortDefault: "high",

  async fetch() {
    const existing = findProvider("deepseek");
    const baseUrl = (existing && existing.base_url) || this.baseUrl;
    const apiKey = (existing && existing.api_key) || process.env[this.apiKeyEnv] || "";
    this.baseUrl = baseUrl;
    this.apiKey = apiKey;
    return fetchModels({ baseUrl, apiKey });
  },

  adapt(raw) {
    const list = extractModelList(raw && raw.body);
    return { models: list.map(adaptModel) };
  },
};

export default __provider;
