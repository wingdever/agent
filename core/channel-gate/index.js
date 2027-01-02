"use strict";

// Channel response gate: cheap pre-turn filtering for inbound IM messages.
//
// Two layers, run before a channel turn is opened:
//   1. hard gate — local metadata only: in a group chat, a message that does
//      not mention the bot (or otherwise pass channel-service delivery rules)
//      never reaches a turn. Private chats are always addressed to the bot.
//   2. semantic gate — a small, cheap model classifies the latest message as
//      "a question addressed to this bot?" using recent conversation context.
//      Skipped when the rule disables both semantic checks.
//
// The gate is configuration on the consumer side (channel binding `response`),
// not in channel-service: channel-service only knows platform metadata, while
// judging a question and its addressee needs language understanding.

import { readProviders } from "../../lib/provider-config.js";
import { postChatCompletions, trackCapture } from "../network/index.js";

export const DEFAULT_SEMANTIC = Object.freeze({
  provider: "xf-yun",
  model: "spark-x2.6-4b",
  timeoutMs: 8000,
  onError: "deny",
  maxContext: 6,
});

const RULE_KEYS = new Set(["enabled", "requireQuestion", "requireAddressedToBot", "botNames", "semantic"]);
const SEMANTIC_KEYS = new Set(["provider", "model", "timeoutMs", "onError", "maxContext"]);
const ON_ERROR_VALUES = new Set(["allow", "deny"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeBoolean(value, name, fallback) {
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") throw new TypeError(`${name} must be a boolean`);
  return value;
}

function normalizePositiveInteger(value, name, fallback) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || !Number.isInteger(number)) {
    throw new TypeError(`${name} must be a positive integer`);
  }
  return number;
}

function normalizeNonNegativeInteger(value, name, fallback) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || !Number.isInteger(number)) {
    throw new TypeError(`${name} must be a non-negative integer`);
  }
  return number;
}

/** Normalize and validate one binding's `response` rule. Returns null when disabled/absent. */
export function normalizeResponseRule(raw) {
  if (raw == null) return null;
  if (!isPlainObject(raw)) throw new TypeError("response rule must be an object");
  for (const key of Object.keys(raw)) {
    if (!RULE_KEYS.has(key)) throw new TypeError(`response rule field "${key}" is unknown`);
  }
  const semanticRaw = raw.semantic === undefined ? {} : raw.semantic;
  if (!isPlainObject(semanticRaw)) throw new TypeError("response.semantic must be an object");
  for (const key of Object.keys(semanticRaw)) {
    if (!SEMANTIC_KEYS.has(key)) throw new TypeError(`response.semantic field "${key}" is unknown`);
  }
  const provider = semanticRaw.provider === undefined ? DEFAULT_SEMANTIC.provider : String(semanticRaw.provider);
  const model = semanticRaw.model === undefined ? DEFAULT_SEMANTIC.model : String(semanticRaw.model);
  if (!provider.trim()) throw new TypeError("response.semantic.provider must not be empty");
  if (!model.trim()) throw new TypeError("response.semantic.model must not be empty");
  const onError = semanticRaw.onError === undefined ? DEFAULT_SEMANTIC.onError : String(semanticRaw.onError);
  if (!ON_ERROR_VALUES.has(onError)) throw new TypeError('response.semantic.onError must be "allow" or "deny"');

  const botNamesRaw = raw.botNames === undefined ? [] : raw.botNames;
  if (!Array.isArray(botNamesRaw) || botNamesRaw.some((name) => typeof name !== "string" || !name.trim())) {
    throw new TypeError("response.botNames must be an array of non-empty strings");
  }
  return {
    enabled: normalizeBoolean(raw.enabled, "response.enabled", true),
    requireQuestion: normalizeBoolean(raw.requireQuestion, "response.requireQuestion", true),
    requireAddressedToBot: normalizeBoolean(raw.requireAddressedToBot, "response.requireAddressedToBot", true),
    botNames: botNamesRaw.map((name) => name.trim()),
    semantic: {
      provider,
      model,
      timeoutMs: normalizePositiveInteger(semanticRaw.timeoutMs, "response.semantic.timeoutMs", DEFAULT_SEMANTIC.timeoutMs),
      onError,
      maxContext: normalizeNonNegativeInteger(semanticRaw.maxContext, "response.semantic.maxContext", DEFAULT_SEMANTIC.maxContext),
    },
  };
}

/** Hard gate: metadata-only checks that need no model call. */
export function hardGate(message, rule) {
  if (!rule || !rule.enabled) return { pass: true, reason: "disabled" };
  if (rule.requireAddressedToBot && message && message.recvType === "group" && message.mentioned !== true) {
    return { pass: false, reason: "not-mentioned" };
  }
  return { pass: true, reason: "hard-ok" };
}

/** Plain text of the current inbound message. */
export function messageText(message) {
  const parts = Array.isArray(message && message.messages) ? message.messages : [];
  return parts
    .map((entry) => (entry && entry.content != null ? String(entry.content) : ""))
    .filter(Boolean)
    .join("\n")
    .trim();
}

function clip(text, limit) {
  const value = String(text == null ? "" : text).replace(/\s+/g, " ").trim();
  return value.length > limit ? value.slice(0, limit) + "…" : value;
}

/** Build the system/user prompts for the semantic classifier. */
export function buildClassifierInput({ message, contextMessages = [], rule }) {
  const current = messageText(message);
  const botNames = rule && Array.isArray(rule.botNames) ? rule.botNames : [];
  const botLabel = botNames.length ? botNames.join(" / ") : "机器人";
  const maxContext = rule && rule.semantic ? rule.semantic.maxContext : DEFAULT_SEMANTIC.maxContext;

  let prior = Array.isArray(contextMessages) ? contextMessages.slice() : [];
  // The service writes the inbound message to history before pushing it, so a
  // fresh history read usually ends with the current message; do not repeat it.
  if (prior.length && current) {
    const last = prior[prior.length - 1];
    if (last && last.role === "user" && String(last.content || "").trim() === current) prior = prior.slice(0, -1);
  }
  const recent = maxContext > 0 ? prior.slice(-maxContext) : [];
  const lines = recent.map((entry) => {
    const role = entry && entry.role === "assistant" ? "机器人" : "成员";
    return `${role}: ${clip(entry && entry.content, 400)}`;
  });
  const where = message && message.recvType === "group"
    ? "群聊"
    : message && message.recvType === "user" ? "私聊" : "频道";
  const mentioned = message && message.mentioned === true ? "已@机器人" : "未@机器人";

  const system = [
    "你是 IM 消息分流判断器。根据最近对话上下文，判断最新消息是否是在向机器人提问，并且应该由机器人回复。",
    "只输出一个 JSON 对象，不要解释、不要代码块：",
    '{"isQuestion": boolean, "addressedToBot": boolean}',
    "判定标准：",
    "- isQuestion：最新消息是否在提出问题、请求解答或请求帮助（可以是隐含请求，如“帮我看看这个报错”）。陈述、寒暄、表情、通知、接话都不算。",
    `- addressedToBot：最新消息是否在问机器人“${botLabel}”，而不是问群里其他人或自言自语。私聊默认是问机器人；群里即使@了机器人，如果内容明显是在让别人做某事或问别人，也不算；明确@别人且不是问机器人的不算。`,
    "只依据给出的消息判断，不要编造。",
  ].join("\n");
  const user = [
    `场景: ${where}（${mentioned}）`,
    `机器人称呼: ${botLabel}`,
    lines.length ? "最近上下文:\n" + lines.join("\n") : "最近上下文: （无）",
    `最新消息: ${clip(current, 1200)}`,
  ].join("\n");
  return { system, user, current };
}

/** Resolve provider credentials/model for the semantic classifier. */
export function resolveSemanticTarget(semantic, { providers } = {}) {
  const cfg = semantic || DEFAULT_SEMANTIC;
  const list = Array.isArray(providers) ? providers : readProviders("llm");
  const provider = list.find((entry) => entry && entry.name === cfg.provider);
  if (!provider) throw new Error(`response gate provider "${cfg.provider}" is not configured`);
  const enabled = (provider.models || []).find((entry) => entry && entry.enabled === true);
  const model = cfg.model || (enabled && enabled.name);
  if (!model) throw new Error(`response gate provider "${cfg.provider}" has no model`);
  const baseUrl = provider.base_url || "";
  if (!baseUrl) throw new Error(`response gate provider "${cfg.provider}" has no base_url`);
  return {
    provider: cfg.provider,
    model,
    baseUrl,
    apiKey: provider.api_key || "",
    timeoutMs: cfg.timeoutMs,
    onError: cfg.onError,
  };
}

/** Parse the classifier JSON verdict; throws when the model output is unusable. */
export function parseVerdict(content) {
  const text = String(content == null ? "" : content).trim();
  if (!text) throw new Error("empty classifier output");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("classifier output is not JSON: " + text.slice(0, 120));
  let data;
  try {
    data = JSON.parse(text.slice(start, end + 1));
  } catch (_) {
    throw new Error("classifier output is not valid JSON: " + text.slice(0, 120));
  }
  if (typeof data.isQuestion !== "boolean" || typeof data.addressedToBot !== "boolean") {
    throw new Error("classifier JSON needs boolean isQuestion and addressedToBot");
  }
  return { isQuestion: data.isQuestion, addressedToBot: data.addressedToBot };
}

function readBody(stream) {
  return new Promise((resolve, reject) => {
    let raw = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => { raw += chunk; });
    stream.on("end", () => resolve(raw));
    stream.on("error", reject);
  });
}

/** Call the cheap classifier model and derive the respond decision. */
export async function classifyMessage({
  message, contextMessages = [], rule, providers,
  post = postChatCompletions, track = trackCapture, sessionId = "channel-gate",
} = {}) {
  const target = resolveSemanticTarget(rule.semantic, { providers });
  const input = buildClassifierInput({ message, contextMessages, rule });
  if (!input.current) {
    return { respond: false, isQuestion: false, addressedToBot: false, reason: "empty-text" };
  }
  const payload = {
    model: target.model,
    messages: [
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ],
    stream: false,
    temperature: 0,
    max_tokens: 120,
  };
  // xf-yun models otherwise spend most of the budget on hidden reasoning.
  if (target.provider === "xf-yun") payload.reasoning_effort = "none";
  const { stream, cap } = await post({
    baseUrl: target.baseUrl,
    apiKey: target.apiKey,
    payload,
    sessionId,
    timeoutMs: target.timeoutMs,
  });
  track(stream, cap);
  const raw = await readBody(stream);
  let json;
  try {
    json = JSON.parse(raw);
  } catch (_) {
    throw new Error("bad classifier response: " + raw.slice(0, 160));
  }
  const choice = (json.choices && json.choices[0]) || {};
  const verdict = parseVerdict(choice.message && choice.message.content);
  const respond = (!rule.requireQuestion || verdict.isQuestion)
    && (!rule.requireAddressedToBot || verdict.addressedToBot);
  let reason = "matched";
  if (!respond) reason = !verdict.isQuestion ? "not-question" : "not-addressed-to-bot";
  return { respond, isQuestion: verdict.isQuestion, addressedToBot: verdict.addressedToBot, reason };
}

/** Run hard gate + semantic gate for one message. Never throws on config/model errors. */
export async function evaluateResponseGate({
  instanceId = "unknown", message, contextMessages = [], rule,
  providers, post, track, log = () => {},
} = {}) {
  let normalized;
  try {
    normalized = normalizeResponseRule(rule);
  } catch (err) {
    const detail = String((err && err.message) || err);
    log(`[channel-gate] ${instanceId}: invalid response rule (${detail}); passing message through`);
    return { respond: true, stage: "config-error", reason: "invalid-config", error: detail };
  }
  if (!normalized || !normalized.enabled) return { respond: true, stage: "disabled", reason: "disabled" };

  const hard = hardGate(message, normalized);
  if (!hard.pass) return { respond: false, stage: "hard", reason: hard.reason };
  if (!normalized.requireQuestion && !normalized.requireAddressedToBot) {
    return { respond: true, stage: "hard", reason: "no-semantic-checks" };
  }

  try {
    const verdict = await classifyMessage({
      message,
      contextMessages,
      rule: normalized,
      providers,
      post,
      track,
      sessionId: `channel-gate:${instanceId}`,
    });
    return { ...verdict, stage: "semantic" };
  } catch (err) {
    const detail = String((err && err.message) || err);
    const allow = normalized.semantic.onError === "allow";
    log(`[channel-gate] ${instanceId}: semantic gate failed (${normalized.semantic.onError}): ${detail}`);
    return {
      respond: allow,
      stage: "semantic-error",
      reason: allow ? "error-allow" : "error-deny",
      error: detail,
    };
  }
}

export default {
  DEFAULT_SEMANTIC,
  normalizeResponseRule,
  hardGate,
  messageText,
  buildClassifierInput,
  resolveSemanticTarget,
  parseVerdict,
  classifyMessage,
  evaluateResponseGate,
};
