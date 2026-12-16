"use strict";

// SiliconFlow ASR provider adapter (declarative style).
// Speech-to-text uses the OpenAI-compatible POST {base_url}/audio/transcriptions
// endpoint with a multipart body (file + model). There is no model-discovery
// endpoint to fetch, so this adapter only declares defaults; the user fills
// api_key in user/asr-providers.json.
//
// schema (user/asr-providers.json):
//   provider: { name, base_url, api_key?, model, language? }

const __provider = {
  name: "silicon-flow",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "FunAudioLLM/SenseVoiceSmall",
  // Optional ASR models supported by this service (for reference in UI).
  models: ["FunAudioLLM/SenseVoiceSmall", "TeleAI/TeleSpeechASR"],
  callConvention: "openai-audio-transcriptions",
  declarative: true,

  // Declarative providers expose defaults instead of fetch/adapt.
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
