"use strict";
// UI feature registry.
//
// Declarative assembly only: add a view here plus its own script file, or
// append a named init* function to `init`, instead of editing app.js. A script
// not already loaded by index.html is loaded by app.js in registry order.
// View-specific mount/header implementations still live in their own files and
// register themselves later; App.registerView merges those specs.

window.AppFeatures = {
  views: [
    { name: "chat", title: "聊天", sessionHeader: true, script: "session-sync.js" },
    { name: "router", title: "路由", script: "router-ui.js" },
    { name: "channels", title: "通道", script: "channel-ui.js" },
    { name: "android", title: "设备", scripts: ["android-ui.js", "remote-ui.js"] },
    { name: "agents", title: "智能", script: "agent-ui.js" },
    { name: "flow", title: "流程", script: "flow-canvas.js" },
    { name: "models", title: "模型", script: "models.js" },
    { name: "tools", title: "工具", script: "tools-ui.js" },
    { name: "skills", title: "技能", script: "skills-ui.js" },
    { name: "permissions", title: "权限", script: "permissions.js" },
    { name: "meta", title: "本体", scripts: ["graph-ui.js", "control-ui.js"] },
    { name: "settings", title: "设置", script: "settings.js" },
  ],
  // DOMContentLoaded 装配顺序。新功能只追加；不要改动已有项的相对顺序。
  init: [
    "initTabSwitch",       // modals.js：左栏主视图切换 + 折叠按钮
    "initToolDetail",      // modals.js：tool-call 检视器 DOM 缓存
    "initArtifactPreview", // modals.js：产物预览 DOM 缓存
    "initSidebar",         // sidebar.js：工作区/会话树/回收站/搜索 绑定
    "initRouterUI",         // router-ui.js：路由治理页
    "initControlUI",       // control-ui.js：控制面目录页
    "initTerminalPanel",   // terminal-panel.js：右栏终端页
    "initChannelsUI",      // channel-ui.js：通道主视图页
    "initAgentsUI",        // agent-ui.js：智能配置档页
    "initWeb",      // web.js：网页面板 DOM 缓存
    "initGraph",           // graph-ui.js：本体模态框入口（meta-btn）与代码图页
    "initPresence",        // context-panel.js：presence/autonomy/activity 绑定
    "initRefs",            // composer.js：@ 引用
    "initPermissionSelector",
    "initModelSelector",
    "initEffortSelector",
    "initReasoningControl",
    "initSwitches",
    "initComposer",        // composer.js：发送按钮 / 输入框
    "initRegenerate",      // composer.js：重新生成本轮回复
    "initPauseUi",         // pause-ui.js：暂停 / 继续
    "initRemoteUI",        // remote-ui.js：手机远程访问的配对请求提示（任何视图下）
    "initSessionSync",     // session-sync.js：多 UI 会话与列表变更订阅
  ],
  boot: [
    "loadWorkspaces",            // sidebar.js：拉取工作区/会话树
    "renderStatusBar",           // state.js：初始空态
    "renderSessionModeIndicator",// context-panel.js：启动时按当前模式渲染
    "initHeaderCompact",         // composer.js：表头紧凑（覆盖 scheduleHeaderEval 真实实现）
  ],
};
