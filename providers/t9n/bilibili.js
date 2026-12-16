"use strict";

// Bilibili Index-Translate T9N provider adapter (declarative style).
// Translation uses the OpenAI-compatible POST {base_url}/chat/completions
// endpoint. No API key required by default. There is no model-discovery
// endpoint, so this adapter only declares defaults; translation.js reads the
// first t9n provider from user/t9n-providers.json, falling back to these.
//
// schema (user/t9n-providers.json):
//   provider: { name, base_url, api_key?, model }

const __provider = {
  name: "bilibili",
  baseUrl: "https://index-translate.bilibili.com/v1",
  model: "Index-Translate-35B-A3B",
  callConvention: "openai-chat-completions",
  declarative: true,

  defaults() {
    return {
      name: this.name,
      base_url: this.baseUrl,
      api_key: "",
      model: this.model,
    };
  },
};

export default __provider;
