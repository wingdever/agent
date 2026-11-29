"use strict";

// send_message 控制工具（docs/agents/subagent.md）。
// 向 subagent 树内的另一个 agent 发消息：idle 目标立刻起一轮，运行中的目标
// 进入 steer 队列在下一步收到（§17）。返回投递回执，不返回回答。
// 不能发给自己：运行时校验同树与目标存在性。

async function run(args, exec) {
  const { agent, message } = args || {};
  const grant = exec && exec.capabilities && exec.capabilities["delegation.send"];
  if (!grant || typeof grant.send !== "function") {
    return { text: "Error: agent messaging is unavailable in this context", isError: true };
  }
  await grant.send({ senderSessionId: exec.sessionId, agent, message });
  return `message delivered to agent ${agent}`;
}

const __exports = { run };
export { run };
export default __exports;
