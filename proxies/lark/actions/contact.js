"use strict";

// Contact: one person lookup per call.

import { clampPageSize, plainText, firstI18nName } from "./shared.js";

const CONTACT_PAGE_MAX = 30;

function contactQueryOf(params = {}) {
  const raw = params.query ?? params.name ?? params.keyword ?? params.q;
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    throw new TypeError('contact.resolve needs "query" (a name, email or open_id)');
  }
  if (Array.from(String(raw)).length > 50) throw new TypeError("contact.resolve: the query is limited to 50 characters by the platform");
  return String(raw).trim();
}

function contactPageSize(value) {
  return clampPageSize(value, CONTACT_PAGE_MAX, 10);
}

/** Both routes answer one person shape, whether it came from items or users. */
function contactShape(data = {}, params = {}) {
  const items = data.users || data.items || [];
  const users = items.map((item) => {
    const meta = item.meta_data || {};
    const names = item.i18n_names || meta.i18n_names || {};
    const name = item.localized_name || item.name || firstI18nName(names) || plainText(item.display_info || "");
    return {
      open_id: item.open_id || item.id || "",
      name: String(name || ""),
      // The CLI exposes the p2p chat id directly; the HTTP answer puts it in
      // meta_data.chat_id. It is the value im.send wants, which is the whole
      // point of resolving a name first.
      p2p_chat_id: item.p2p_chat_id || meta.chat_id || "",
      ...(item.has_chatted !== undefined ? { has_chatted: item.has_chatted === true } : {}),
      ...(meta.is_cross_tenant !== undefined || item.is_cross_tenant !== undefined
        ? { cross_tenant: (item.is_cross_tenant ?? meta.is_cross_tenant) === true }
        : {}),
      ...(item.email || meta.mail_address ? { email: String(item.email || meta.mail_address) } : {}),
      ...(item.enterprise_email || meta.enterprise_mail_address
        ? { enterprise_email: String(item.enterprise_email || meta.enterprise_mail_address) }
        : {}),
      ...(item.department ? { department: String(item.department) } : {}),
      ...(item.matched_query ? { matched_query: String(item.matched_query) } : {}),
    };
  });
  return {
    users,
    count: users.length,
    has_more: data.has_more === true,
    ...(data.page_token ? { page_token: String(data.page_token) } : {}),
    ...(params.query ? { query: String(params.query) } : {}),
  };
}

/** ou_ -> user, oc_ -> chat, omm_ -> room: the platform wants the type spelled out. */

export const CONTACT_ACTIONS = {
  "contact.resolve": {
    scope: "contact:user:search",
    risk: "read",
    args: (params) => [
      "contact",
      "+search-user",
      "--query",
      String(contactQueryOf(params)),
      "--page-size",
      String(contactPageSize(params.pageSize || params.page_size)),
    ],
    http: (params) => ({
      method: "POST",
      path: "/open-apis/contact/v3/users/search",
      params: { page_size: contactPageSize(params.pageSize || params.page_size) },
      data: { query: String(contactQueryOf(params)) },
    }),
    shape: (data, params) => contactShape(data, params),
  },
};
