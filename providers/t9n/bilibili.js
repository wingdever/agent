"use strict";

// Bilibili Index-Translate T9N provider adapter (declarative style).
// Translation uses the OpenAI-compatible POST {base_url}/chat/completions
// endpoint. No API key required by default. The /v1/models endpoint lists
// audio models and models whose inference backend may be unavailable, so this
// adapter declares the text translation models explicitly and lets the user
// pick the enabled one in user/t9n-providers.json.
//
// schema (user/t9n-providers.json):
//   provider: { name, base_url, api_key?, models: [{ name, enabled }] }

const __provider = {
  name: "bilibili",
  baseUrl: "https://index-translate.bilibili.com/v1",
  callConvention: "openai-chat-completions",
  declarative: true,

  defaults() {
    return {
      name: this.name,
      base_url: this.baseUrl,
      api_key: "",
      models: [
        { name: "Index-Translate-2B", enabled: true },
        { name: "Index-Translate-9B", enabled: false },
        { name: "Index-Homura-9B", enabled: false },
        { name: "Index-Homura-2B", enabled: false },
      ],
    };
  },
};

export default __provider;
