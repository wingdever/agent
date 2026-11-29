"use strict";

// Raw escape hatch. Off unless the instance sets options.allowApi.

import { required, httpMethod, openApiPath } from "./shared.js";





export const API_ACTIONS = {
  "api": {
    scope: "*",
    risk: "method",
    requiresFlag: "allowApi",
    scopeBypass: true,
    args: (params) => [
      "api",
      httpMethod(params.method),
      required(params.path, "path"),
      ...(params.params ? ["--params", JSON.stringify(params.params)] : []),
      ...(params.data ? ["--data", JSON.stringify(params.data)] : []),
    ],
    http: (params) => ({
      method: httpMethod(params.method),
      path: openApiPath(params.path),
      params: params.params,
      data: params.data,
    }),
  },
};
