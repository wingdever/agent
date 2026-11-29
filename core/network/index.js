"use strict";

// Network subdomain entry. Provider HTTP mechanics stay under http/; callers
// in other core subdomains import this file instead of reaching into http/.
export { postChatCompletions, fetchModels, trackCapture } from "./http/client.js";
