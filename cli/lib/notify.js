'use strict';

const { execFileSync } = require('node:child_process');
const { readState, writeState } = require('./state');

const NOTIFY_TITLE = 'ai-memory-kit';

// 通过 macOS osascript 发送系统桌面通知（使用 argv 传参防止引号转义或注入问题）
function sendMacNotification({
  title = NOTIFY_TITLE,
  message,
  platform = process.platform,
  env = process.env,
  osascriptRunner,
}) {
  const args = [
    '-e',
    'on run argv',
    '-e',
    'display notification (item 2 of argv) with title (item 1 of argv)',
    '-e',
    'end run',
    '--',
    String(title),
    String(message),
  ];

  if (typeof osascriptRunner === 'function') {
    osascriptRunner(args);
    return true;
  }

  if (platform !== 'darwin') {
    return false;
  }

  // 测试沙箱隔离：设置 AI_MEMORY_HOME 且未显式注入替身时，不弹出真实宿主机通知
  if (env && typeof env.AI_MEMORY_HOME === 'string' && env.AI_MEMORY_HOME.trim() !== '') {
    return false;
  }

  try {
    execFileSync('osascript', args, {
      stdio: 'ignore',
      timeout: 5000,
    });
    return true;
  } catch {
    return false;
  }
}

// 针对同一问题（issueKey）在指定状态槽位（slot）只发送一次系统通知；问题解决前重复触发不再通知
function notifyIssueOnce({
  home,
  issueKey,
  message,
  title = NOTIFY_TITLE,
  slot = 'notifiedIssueKey',
  platform = process.platform,
  env = process.env,
  osascriptRunner,
}) {
  const state = readState(home);
  state.sync = state.sync && typeof state.sync === 'object' ? state.sync : {};

  if (state.sync[slot] === issueKey) {
    return { notified: false, suppressed: true };
  }

  sendMacNotification({
    title,
    message,
    platform,
    env,
    osascriptRunner,
  });

  state.sync[slot] = issueKey;
  writeState(home, state);
  return { notified: true, suppressed: false };
}

// 问题解决后清除指定槽位的已通知标记，使后续若再次发生问题时可正常重新通知
function clearIssueNotification(home, slot = 'notifiedIssueKey') {
  const state = readState(home);
  if (state.sync && state.sync[slot]) {
    delete state.sync[slot];
    writeState(home, state);
  }
}

module.exports = {
  NOTIFY_TITLE,
  sendMacNotification,
  notifyIssueOnce,
  clearIssueNotification,
};
