"use strict";

// IM: chats, message history, search and send (text or media).

import path from "path";
import { required, clampPageSize, resolveLocalPath, firstI18nName } from "./shared.js";
import { ChannelError, ERROR_KINDS } from "../../../accounts/errors.js";



function chatTypes(params) {
  const raw = params.types || (params.includeP2p ? "group,p2p" : "group");
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const clean = list.map((t) => String(t).trim()).filter((t) => t === "group" || t === "p2p");
  if (!clean.length) throw new TypeError('im.chats: types must be "group", "p2p" or "group,p2p"');
  return [...new Set(clean)].join(",");
}

function messageReceiver(params) {
  const chatId = params.chatId || params.chat_id;
  const userId = params.userId || params.user_id;
  if (chatId && userId) throw new TypeError('im.messages takes either "chatId" or "userId", not both');
  if (!chatId && !userId) throw new TypeError('im.messages needs "chatId" or "userId"');
  return chatId ? ["--chat-id", String(chatId)] : ["--user-id", String(userId)];
}

function threadTokenOf(params = {}) {
  return params.thread || params.threadId || params.thread_id || "";
}

// Thread reads are chronological by default: a topic reply chain is a
// conversation, and reading it backwards is the odd choice.
function imThreadArgs(params, thread = String(threadTokenOf(params))) {
  return [
    "im",
    "+threads-messages-list",
    "--thread",
    String(thread),
    "--page-size",
    String(clampPageSize(params.pageSize, 50, 50)),
    "--order",
    String(params.order || "asc"),
    ...(params.includeReactions ? [] : ["--no-reactions"]),
    ...(params.pageToken ? ["--page-token", String(params.pageToken)] : []),
  ];
}

function imMessagesArgs(params) {
  if (threadTokenOf(params)) return imThreadArgs(params);
  return [
    "im",
    "+chat-messages-list",
    ...messageReceiver(params),
    "--page-size",
    String(clampPageSize(params.pageSize, 50, 50)),
    "--order",
    String(params.order || "desc"),
    ...(params.start ? ["--start", String(params.start)] : []),
    ...(params.end ? ["--end", String(params.end)] : []),
    // Reactions cost one extra request per message; a reader that only wants
    // text should not pay for them by default.
    ...(params.includeReactions ? [] : ["--no-reactions"]),
    ...(params.pageToken ? ["--page-token", String(params.pageToken)] : []),
  ];
}

function imMessagesTarget(params) {
  const chatId = params.chatId || params.chat_id;
  if (!chatId) throw new ChannelError(ERROR_KINDS.PLATFORM, "lark: im.messages needs a resolved chatId on this route");
  return {
    method: "GET",
    path: "/open-apis/im/v1/messages",
    params: {
      container_id: String(chatId),
      container_id_type: "chat",
      page_size: clampPageSize(params.pageSize, 50, 50),
      sort_type: params.order === "asc" ? "ByCreateTimeAsc" : "ByCreateTimeDesc",
      with_sender_name: "true",
      ...(params.pageToken ? { page_token: String(params.pageToken) } : {}),
    },
  };
}

function imThreadTarget(params, threadId) {
  // An om_ id is a message, not a thread: it has to be resolved first, which is
  // exactly what resolveThreadId does. Executing here would silently ask the
  // platform for a thread that does not exist.
  if (!String(threadId).startsWith("omt_")) {
    throw new ChannelError(
      ERROR_KINDS.PLATFORM,
      `lark: im.messages needs a resolved thread id on this route, got "${threadId}" (the run hook resolves message ids first)`
    );
  }
  return {
    method: "GET",
    path: "/open-apis/im/v1/messages",
    params: {
      container_id: String(threadId),
      container_id_type: "thread",
      page_size: clampPageSize(params.pageSize, 50, 50),
      sort_type: params.order === "desc" ? "ByCreateTimeDesc" : "ByCreateTimeAsc",
      with_sender_name: "true",
      card_msg_content_type: "raw_card_content",
      ...(params.pageToken ? { page_token: String(params.pageToken) } : {}),
    },
  };
}

/**
 * A topic reply lives in a thread, and the thread id is omt_…, but what a caller
 * has in hand is the message they were reading (om_…). GET /im/v1/messages/:id
 * answers items[].thread_id; a message outside a topic has none, and saying so
 * beats returning an empty list that looks like "no replies".
 */
async function resolveThreadId(token, http) {
  const value = String(token);
  if (value.startsWith("omt_")) return value;
  const data = await http({ method: "GET", path: `/open-apis/im/v1/messages/${encodeURIComponent(value)}` });
  const first = (data?.items || [])[0] || {};
  const threadId = first.thread_id || "";
  if (!threadId) {
    throw new ChannelError(
      ERROR_KINDS.PLATFORM,
      `lark: im.messages: message "${value}" has no thread — it is not in a topic group, so there are no thread replies to read`
    );
  }
  return String(threadId);
}

function imMessagesShape(data) {
  const raw = (data?.messages || data?.items || [])[0] || {};
  const messages = (data?.messages || data?.items || []).map(normalizeMessage);
  const first = messages[0] || {};
  return {
    // A thread container answers messages only; the chat is implied by the first
    // one, so fill it in rather than hand back an empty chat_id.
    chat_id: data?.chat_id || first.chat_id || "",
    ...(data?.thread_id ? { thread_id: String(data.thread_id) } : {}),
    chat_name: data?.chat_name || raw.chat_default_name || "",
    messages,
    has_more: data?.has_more === true,
    page_token: data?.page_token || "",
  };
}

/**
 * A person is not a conversation. `chat_p2p/batch_query` turns `chatter_ids` into
 * `p2p_chats[].chat_id`; without a hit the person has never talked to us, which
 * is a real answer, not an error to paper over with an empty list.
 */
async function resolveP2pChat(userId, http) {
  if (!userId) throw new TypeError('im.messages needs "chatId" or "userId"');
  const data = await http({
    method: "POST",
    path: "/open-apis/im/v1/chat_p2p/batch_query",
    data: { chatter_ids: [String(userId)] },
  });
  const hit = (data?.p2p_chats || []).find((c) => c && c.chat_id);
  if (!hit) {
    throw new ChannelError(ERROR_KINDS.PLATFORM, `lark: im.messages found no p2p chat with "${userId}" — they have never messaged you`);
  }
  return hit.chat_id;
}

/**
 * The CLI hands back a rendered `content` string; the HTTP API nests the same
 * text inside `body.content` as JSON. Both become {text} here so a caller never
 * has to branch on the route.
 */
function normalizeMessage(m) {
  const sender = m.sender || {};
  let text = "";
  if (typeof m.content === "string") text = m.content;
  else if (m.body && typeof m.body.content === "string") {
    try {
      const parsed = JSON.parse(m.body.content);
      text = parsed.text ?? parsed.content ?? m.body.content;
      if (typeof text !== "string") text = JSON.stringify(text);
    } catch {
      text = m.body.content;
    }
  }
  const rawTime = m.create_time ?? m.createTime ?? "";
  const time = typeof rawTime === "number" || /^\d{10,}$/.test(String(rawTime))
    ? new Date(Number(rawTime)).toISOString()
    : String(rawTime);
  return {
    message_id: m.message_id || "",
    // Topic groups carry a thread per root message; keeping it is what makes
    // "read the replies to this one" possible without a second lookup.
    ...(m.thread_id ? { thread_id: String(m.thread_id) } : {}),
    // parent_id is "the message this one answers": the difference between a reply
    // and a new topic in a thread, and the only way to rebuild a reply tree.
    ...(m.parent_id || m.root_id ? { parent_id: m.parent_id || m.root_id } : {}),
    chat_id: m.chat_id || "",
    chat_type: m.chat_type || "",
    create_time: time,
    msg_type: m.msg_type || (m.body && m.body.msg_type) || "",
    text: typeof text === "string" ? text : String(text),
    sender_id: sender.id || sender.open_id || "",
    // Live messages carry sender.sender_name (plus sender_i18n_names); only the
    // CLI's rendered shape uses sender.name. Reading just one of them is how a
    // field we invented survives a test suite and then fails on the platform.
    sender_name: sender.name || sender.sender_name || firstI18nName(sender.sender_i18n_names) || "",
    sender_type: sender.sender_type || "",
    deleted: m.deleted === true,
  };
}

/** Exactly one receiver: a chat id or a person's open_id. */
// A reply is not a new message: it hangs off a message id and has no receiver.
// Kept in the same action because the risk is identical (a message can be
// recalled) and the body is the same text/markdown either way.
function replyToOf(params = {}) {
  return params.replyTo || params.reply_to || params.messageId || params.message_id || "";
}

function assertReplyReceiver(params) {
  const chatId = params.chatId || params.chat_id;
  const userId = params.userId || params.user_id || params.openId || params.open_id;
  if (chatId || userId) {
    throw new TypeError('im.send: a reply belongs to the message, not to a chat — drop "chatId"/"userId" when using replyTo');
  }
}

function receiverOf(params) {
  const chatId = params.chatId || params.chat_id;
  const userId = params.userId || params.user_id || params.openId || params.open_id;
  if (chatId && userId) throw new TypeError('im.send takes either "chatId" or "userId", not both');
  if (!chatId && !userId) throw new TypeError('im.send needs "chatId" or "userId"');
  return chatId ? { receiveIdType: "chat_id", receiveId: String(chatId) } : { receiveIdType: "open_id", receiveId: String(userId) };
}

function receiverArgs(params) {
  const { receiveIdType, receiveId } = receiverOf(params);
  return receiveIdType === "chat_id" ? ["--chat-id", receiveId] : ["--user-id", receiveId];
}

// --- im.send: one content kind, four labels --------------------------------
//
// The platform has four attachment message types (image, file, audio, media)
// whose content is a single uploaded key. On the cli route lark-cli does the
// upload itself but accepts only a *cwd-relative* path; on the oauth route the
// upload is ours (/im/v1/images, /im/v1/files) and the key is what the message
// carries. Both routes therefore accept the same three input forms -- an
// already-uploaded key, an http(s) URL, or a local path inside fileRoot -- and
// build the same content. The one thing that must not drift is which key field
// each type expects, so it lives in a single table.
const MEDIA_TYPES = Object.freeze({
  image: { msgType: "image", keyField: "image_key", cliFlag: "--image", keyPrefix: "img_", fileType: null, limit: 10 * 1024 * 1024 },
  file: { msgType: "file", keyField: "file_key", cliFlag: "--file", keyPrefix: "file_", fileType: "stream", limit: 30 * 1024 * 1024 },
  audio: { msgType: "audio", keyField: "file_key", cliFlag: "--audio", keyPrefix: "file_", fileType: "opus", limit: 30 * 1024 * 1024 },
  video: { msgType: "media", keyField: "file_key", cliFlag: "--video", keyPrefix: "file_", fileType: "mp4", limit: 30 * 1024 * 1024 },
});
const MEDIA_KINDS = Object.freeze(Object.keys(MEDIA_TYPES));
const AUDIO_EXTS = Object.freeze([".opus", ".ogg"]);
const MEDIA_MIME = Object.freeze({
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
  ".opus": "audio/opus", ".ogg": "audio/ogg", ".mp4": "video/mp4", ".txt": "text/plain", ".md": "text/markdown",
  ".pdf": "application/pdf", ".zip": "application/zip",
});

function mimeOf(name) {
  return MEDIA_MIME[String(name).slice(String(name).lastIndexOf(".")).toLowerCase()] || "application/octet-stream";
}

/**
 * A media argument is one of three things, and the platform's refusal for the
 * wrong one is opaque, so classify here and say what was wrong.
 */
function mediaRefOf(value, kind) {
  const raw = String(value === undefined || value === null ? "" : value).trim();
  if (!raw) throw new TypeError(`im.send: "${kind}" is empty`);
  const { keyPrefix } = MEDIA_TYPES[kind];
  if (raw.startsWith("img_") || raw.startsWith("file_")) {
    if (!raw.startsWith(keyPrefix)) {
      throw new TypeError(`im.send: ${kind} takes ${keyPrefix}… keys, got a ${raw.slice(0, 5)}… key`);
    }
    return { form: "key", value: raw };
  }
  if (/^https?:\/\//i.test(raw)) return { form: "url", value: raw };
  if (kind === "audio" && !AUDIO_EXTS.some((ext) => raw.toLowerCase().endsWith(ext))) {
    throw new TypeError(`im.send: a voice message must be Opus (${AUDIO_EXTS.join(" / ")}); convert it first (ffmpeg -c:a libopus), or send it as "file"`);
  }
  return { form: "path", value: raw };
}

/** Exactly one content kind: text, markdown, or one attachment (with a cover). */
function imContentPlan(params = {}) {
  const kinds = ["text", "markdown", ...MEDIA_KINDS];
  const given = kinds.filter((k) => params[k] !== undefined && String(params[k]).trim() !== "");
  if (given.length > 1) {
    throw new TypeError(`im.send takes one content kind, got ${given.join(" + ")} — a message carries text or one attachment, not both`);
  }
  if (!given.length) {
    throw new TypeError(`im.send needs one of ${kinds.map((k) => `"${k}"`).join(", ")}`);
  }
  const kind = given[0];
  if (params.videoCover !== undefined && params.videoCover !== "" && kind !== "video") {
    throw new TypeError('im.send: "videoCover" only makes sense together with "video"');
  }
  if (kind === "video" && (params.videoCover === undefined || params.videoCover === "")) {
    throw new TypeError('im.send: "video" needs "videoCover" (image key, URL or path) — the platform does not render a video without one');
  }
  if (kind === "text") return { kind: "text", msgType: "text", text: String(params.text) };
  if (kind === "markdown") return { kind: "post", msgType: "post", text: String(params.markdown) };
  const media = {
    kind,
    msgType: MEDIA_TYPES[kind].msgType,
    keyField: MEDIA_TYPES[kind].keyField,
    ref: mediaRefOf(params[kind], kind),
  };
  if (kind === "video") media.coverRef = mediaRefOf(params.videoCover, "image");
  return { kind, msgType: media.msgType, media };
}

function imContentOf(plan, keys = {}) {
  if (plan.kind === "text") return { text: plan.text };
  if (plan.kind === "post") return { zh_cn: { content: [[{ tag: "text", text: plan.text }]] } };
  const content = { [plan.media.keyField]: keys[plan.media.keyField] };
  if (plan.media.coverRef) content.image_key = keys.image_key;
  return content;
}

function imTargetOf(params, plan, keys = {}) {
  const content = JSON.stringify(imContentOf(plan, keys));
  const uuid = params.idempotencyKey ? { uuid: String(params.idempotencyKey) } : {};
  if (!replyToOf(params)) {
    const { receiveIdType, receiveId } = receiverOf(params);
    return {
      method: "POST",
      path: "/open-apis/im/v1/messages",
      params: { receive_id_type: receiveIdType },
      data: { receive_id: receiveId, msg_type: plan.msgType, content, ...uuid },
    };
  }
  assertReplyReceiver(params);
  return {
    method: "POST",
    path: `/open-apis/im/v1/messages/${encodeURIComponent(String(replyToOf(params)))}/reply`,
    data: {
      msg_type: plan.msgType,
      content,
      ...(params.inThread === true ? { reply_in_thread: true } : {}),
      ...uuid,
    },
  };
}

/**
 * lark-cli refuses absolute paths and "..", so a local attachment is named by
 * its basename and the process runs with that file's directory as cwd. Two
 * attachments in two directories (video + cover) cannot share one cwd, and
 * silently choosing one would send the wrong file -- so that is refused.
 */
function imMediaCwd(params) {
  const plan = imContentPlan(params);
  if (!plan.media) return undefined;
  const dirs = [plan.media.ref, plan.media.coverRef]
    .filter((ref) => ref && ref.form === "path")
    .map((ref) => path.dirname(resolveLocalPath(ref.value, `${plan.media.kind} path`, params)));
  if (!dirs.length) return undefined;
  if (new Set(dirs).size > 1) {
    throw new TypeError("im.send: video and videoCover must live in the same directory (lark-cli only accepts cwd-relative paths)");
  }
  return dirs[0];
}

function imCliBody(params) {
  const plan = imContentPlan(params);
  if (!plan.media) return plan.msgType === "post" ? ["--markdown", plan.text] : ["--text", plan.text];
  const localName = (ref) =>
    ref.form === "path" ? path.basename(resolveLocalPath(ref.value, `${plan.media.kind} path`, params)) : ref.value;
  const flags = [MEDIA_TYPES[plan.media.kind].cliFlag, localName(plan.media.ref)];
  if (plan.media.coverRef) flags.push("--video-cover", localName(plan.media.coverRef));
  return flags;
}

function sendArgs(params) {
  return [
    "im",
    "+messages-send",
    ...receiverArgs(params),
    ...imCliBody(params),
    ...(params.idempotencyKey ? ["--idempotency-key", String(params.idempotencyKey)] : []),
  ];
}

function replyArgs(params) {
  assertReplyReceiver(params);
  return [
    "im",
    "+messages-reply",
    "--message-id",
    String(replyToOf(params)),
    ...imCliBody(params),
    ...(params.inThread === true ? ["--reply-in-thread"] : []),
    ...(params.idempotencyKey ? ["--idempotency-key", String(params.idempotencyKey)] : []),
  ];
}

function imSendShape(data, params, plan = imContentPlan(params)) {
  const messageId = data?.message_id || data?.message?.message_id || "";
  const chatId = data?.chat_id || data?.message?.chat_id || "";
  if (replyToOf(params)) {
    return {
      message_id: messageId,
      chat_id: chatId,
      reply_to: String(replyToOf(params)),
      in_thread: params.inThread === true,
      msg_type: plan.msgType,
    };
  }
  const { receiveIdType, receiveId } = receiverOf(params);
  return {
    message_id: messageId,
    chat_id: chatId || receiveId,
    receiver_type: receiveIdType,
    msg_type: plan.msgType,
  };
}

/** Local bytes for an upload, with the platform's own size ceiling per type. */
function readMediaFile(ctx, ref, params, kind) {
  if (ref.form === "url") {
    const name = path.basename(new URL(ref.value).pathname) || `${kind}.bin`;
    return { url: ref.value, name, type: mimeOf(name) };
  }
  const local = resolveLocalPath(ref.value, `${kind} path`, params);
  if (!ctx.fs.existsSync(local)) throw new TypeError(`im.send: ${kind} path does not exist: ${local}`);
  const bytes = ctx.fs.readFileSync(local);
  if (bytes.byteLength > MEDIA_TYPES[kind].limit) {
    throw new TypeError(`im.send: ${kind} is ${bytes.byteLength} bytes, over the ${MEDIA_TYPES[kind].limit} byte platform limit`);
  }
  return { bytes, name: path.basename(local), type: mimeOf(local) };
}

/** Upload once, reuse forever: a key naming an attachment skips this entirely. */
async function uploadMedia(ctx, ref, params, kind) {
  if (ref.form === "key") return ref.value;
  const file = readMediaFile(ctx, ref, params, kind);
  if (kind === "image") {
    const out = await ctx.upload({ path: "/open-apis/im/v1/images", fields: { image_type: "message" }, fileField: "image", file });
    return out.image_key;
  }
  const out = await ctx.upload({
    path: "/open-apis/im/v1/files",
    fields: { file_type: MEDIA_TYPES[kind].fileType, file_name: file.name },
    file,
  });
  return out.file_key;
}

/**
 * The oauth route needs two calls where the cli route needs one: upload the
 * bytes, then send the key. Doing it in `run` keeps send and reply on one path
 * -- a reply carries an attachment exactly like a new message does.
 */
async function imSendRun(ctx) {
  const plan = imContentPlan(ctx.params);
  // The cli route owns no upload endpoint: it hands lark-cli a relative path and
  // the CLI uploads as part of the same command. Same plan, one process.
  if (!ctx.upload) {
    const argv = replyToOf(ctx.params) ? replyArgs(ctx.params) : sendArgs(ctx.params);
    const cwd = imMediaCwd(ctx.params);
    const data = await ctx.cli(argv, cwd ? { cwd } : undefined);
    return imSendShape(data, ctx.params, plan);
  }
  const keys = {};
  if (plan.media) {
    keys[plan.media.keyField] = await uploadMedia(ctx, plan.media.ref, ctx.params, plan.media.kind);
    if (plan.media.coverRef) keys.image_key = await uploadMedia(ctx, plan.media.coverRef, ctx.params, "image");
  }
  return imSendShape(await ctx.http(imTargetOf(ctx.params, plan, keys)), ctx.params, plan);
}

// --- contact + calendar ----------------------------------------------------
//
// Two domains that were empty until now. Both share one property the other
// domains do not have: the answer is a *time* (or a *person*), and a wrong
// timezone or a wrong id is not an error the platform reports -- it is a wrong
// appointment nobody notices until the meeting is missed. So the parsing lives
// here, once, and both routes consume the same parsed value.


/** "primary" is a literal the platform understands; it is not resolved by us. */

export const IM_ACTIONS = {
  "im.chats": {
    scope: "im:chat:readonly",
    risk: "read",
    args: (params) => [
      "im",
      "+chat-list",
      "--types",
      chatTypes(params),
      "--page-size",
      String(clampPageSize(params.pageSize, 100, 20)),
      "--sort",
      String(params.sort || "create_time"),
      ...(params.excludeMuted ? ["--exclude-muted"] : []),
      ...(params.pageToken ? ["--page-token", String(params.pageToken)] : []),
    ],
    http: (params) => ({
      method: "GET",
      path: "/open-apis/im/v1/chats",
      params: {
        page_size: clampPageSize(params.pageSize, 100, 20),
        types: chatTypes(params),
        sort_type: params.sort === "active_time" ? "ByActiveTimeDesc" : "ByCreateTimeAsc",
        user_id_type: "open_id",
        ...(params.pageToken ? { page_token: String(params.pageToken) } : {}),
      },
    }),
    shape: (data) => ({
      chats: (data?.chats || data?.items || []).map((c) => ({
        chat_id: c.chat_id || "",
        name: c.name || c.chat_name || "",
        type: c.chat_mode || c.chat_type || "",
        description: c.description || "",
        external: c.external === true,
        partner_id: c.p2p_target_id || "",
      })),
      has_more: data?.has_more === true,
      page_token: data?.page_token || "",
    }),
  },

  "im.messages": {
    scope: "im:message:readonly",
    risk: "read",
    args: (params) => imMessagesArgs(params),
    http: (params) => (threadTokenOf(params) ? imThreadTarget(params, String(threadTokenOf(params))) : imMessagesTarget(params)),
    shape: (data) => imMessagesShape(data),
    // Two resolutions happen before a read: a person is not a conversation
    // (p2p chat lookup), and a message id is not a thread id (topic replies).
    // The CLI does both itself, which is why the cli branch just shells out.
    run: async (ctx) => {
      const params = ctx.params;
      const thread = threadTokenOf(params);
      if (ctx.cli) return imMessagesShape(await ctx.cli(imMessagesArgs(params)));
      if (thread) {
        return imMessagesShape(await ctx.http(imThreadTarget(params, await resolveThreadId(thread, ctx.http))));
      }
      const chatId = params.chatId || params.chat_id;
      const resolved = chatId ? String(chatId) : await resolveP2pChat(params.userId || params.user_id, ctx.http);
      return imMessagesShape(await ctx.http(imMessagesTarget({ ...params, chatId: resolved })));
    },
  },

  "im.search": {
    scope: "im:message:readonly",
    risk: "read",
    args: (params) => [
      "im",
      "+messages-search",
      "--query",
      required(params.query || params.keyword, "query"),
      "--page-size",
      String(clampPageSize(params.pageSize, 50, 20)),
      ...(params.chatId ? ["--chat-id", String(params.chatId)] : []),
      ...(params.sender ? ["--sender", String(params.sender)] : []),
      ...(params.start ? ["--start", String(params.start)] : []),
      ...(params.end ? ["--end", String(params.end)] : []),
      ...(params.pageToken ? ["--page-token", String(params.pageToken)] : []),
      ...(params.includeReactions ? [] : ["--no-reactions"]),
    ],
    http: (params) => ({
      method: "POST",
      path: "/open-apis/im/v1/messages/search",
      params: { page_size: clampPageSize(params.pageSize, 50, 20), ...(params.pageToken ? { page_token: String(params.pageToken) } : {}) },
      data: { query: String(required(params.query || params.keyword, "query")) },
    }),
    shape: (data) => ({
      messages: (data?.messages || data?.items || []).map(normalizeMessage),
      has_more: data?.has_more === true,
      page_token: data?.page_token || "",
      total: data?.total ?? null,
    }),
  },

  "im.send": {
    scope: "im:message",
    risk: "write",
    // Text, markdown, image, file, voice or video: one message, one content kind.
    args: (params) => (replyToOf(params) ? replyArgs(params) : sendArgs(params)),
    // Only the cli route needs a working directory (relative attachment paths).
    cwdOf: (params) => imMediaCwd(params),
    // The oauth route uploads the bytes first, so it cannot be a one-shot body.
    run: (ctx) => imSendRun(ctx),
    shape: (data, params) => imSendShape(data, params),
  },
};
