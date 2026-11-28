'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { expandHome, getConfigDir } = require('./home');

const LAUNCHD_LABEL = 'com.ai-memory-kit.sync';

// XML 文本转义，确保含空格或特殊字符的路径安全写入 plist
function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// 返回 macOS LaunchAgent plist 路径 ~/Library/LaunchAgents/com.ai-memory-kit.sync.plist
function getLaunchAgentPlistPath(home) {
  return path.join(home, 'Library', 'LaunchAgents', `${LAUNCHD_LABEL}.plist`);
}

// 返回 launchd 标准输出与标准错误日志路径 ~/.config/ai-memory-kit/launchd.log
function getLaunchdLogPath(home) {
  return path.join(getConfigDir(home), 'launchd.log');
}

// 在 PATH 中找第一个真实路径与 execPath 相同的 node，返回其未解析路径（如 /opt/homebrew/bin/node），
// 避免写入 Homebrew Cellar 等带版本号、升级后会被清理的路径；找不到时回退 execPath
function resolveStableNodePath({ execPath = process.execPath, env = process.env } = {}) {
  let realExec;
  try {
    realExec = fs.realpathSync(execPath);
  } catch {
    return execPath;
  }
  const pathValue = env && typeof env.PATH === 'string' ? env.PATH : '';
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir || !path.isAbsolute(dir)) {
      continue;
    }
    const candidate = path.join(dir, 'node');
    try {
      if (fs.realpathSync(candidate) === realExec) {
        return candidate;
      }
    } catch {
      // 该目录下没有 node，继续查找
    }
  }
  return execPath;
}

// 生成每 intervalMinutes 分钟（默认 10 分钟）及登录时运行一次的 launchd plist XML
function buildLaunchdPlist({
  kitPath,
  home,
  intervalMinutes = 10,
  env = process.env,
  nodePath = resolveStableNodePath({ env }),
}) {
  const cliEntry = path.join(kitPath, 'cli', 'index.js');
  const logPath = getLaunchdLogPath(home);
  const codexHome =
    env && typeof env.CODEX_HOME === 'string' && env.CODEX_HOME.trim() !== ''
      ? path.resolve(expandHome(env.CODEX_HOME.trim(), home))
      : '';
  const extraEnvLines = codexHome
    ? ['    <key>CODEX_HOME</key>', `    <string>${escapeXml(codexHome)}</string>`]
    : [];
  const intervalSeconds = Math.max(1, Math.round(Number(intervalMinutes) || 10)) * 60;
  const basePath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin';
  const mergedPath =
    env && typeof env.PATH === 'string' && env.PATH.trim() !== ''
      ? `${env.PATH}:${basePath}`
      : basePath;

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(LAUNCHD_LABEL)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(nodePath)}</string>`,
    `    <string>${escapeXml(cliEntry)}</string>`,
    '    <string>sync</string>',
    '  </array>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>StartInterval</key>',
    `  <integer>${intervalSeconds}</integer>`,
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>HOME</key>',
    `    <string>${escapeXml(home)}</string>`,
    '    <key>PATH</key>',
    `    <string>${escapeXml(mergedPath)}</string>`,
    '    <key>GIT_TERMINAL_PROMPT</key>',
    '    <string>0</string>',
    ...extraEnvLines,
    '  </dict>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

// 判断是否处于 AI_MEMORY_HOME 测试隔离模式（未显式注入 launchctlRunner 时禁止调用真实 launchctl）
function isIsolatedTestHome(env) {
  return Boolean(env && typeof env.AI_MEMORY_HOME === 'string' && env.AI_MEMORY_HOME.trim() !== '');
}

// 注册 macOS launchd 后台同步任务（非 darwin 平台跳过）
function registerLaunchdJob({
  kitPath,
  home,
  intervalMinutes = 10,
  platform = process.platform,
  env = process.env,
  nodePath = resolveStableNodePath({ env }),
  launchctlRunner,
}) {
  if (platform !== 'darwin') {
    return { supported: false, registered: false, plistPath: null };
  }

  const plistPath = getLaunchAgentPlistPath(home);
  fs.mkdirSync(path.dirname(plistPath), { recursive: true });
  // launchd 不会自动创建日志所在目录
  fs.mkdirSync(path.dirname(getLaunchdLogPath(home)), { recursive: true });
  const xml = buildLaunchdPlist({ kitPath, home, intervalMinutes, nodePath, env });
  fs.writeFileSync(plistPath, xml, 'utf8');

  if (typeof launchctlRunner === 'function') {
    launchctlRunner(['unload', plistPath]);
    const loadRes = launchctlRunner(['load', plistPath]);
    if (loadRes && typeof loadRes.status === 'number' && loadRes.status !== 0) {
      throw new Error(`注册 launchd 任务失败：${loadRes.stderr || `退出码 ${loadRes.status}`}`);
    }
    return { supported: true, registered: true, plistPath };
  }

  if (isIsolatedTestHome(env)) {
    return { supported: true, registered: true, plistPath };
  }

  try {
    execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore', timeout: 5000 });
  } catch {
    // 首次注册尚未加载时忽略
  }

  execFileSync('launchctl', ['load', plistPath], {
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });

  return { supported: true, registered: true, plistPath };
}

// 注销 macOS launchd 后台同步任务并删除 plist 文件
function unregisterLaunchdJob({
  home,
  platform = process.platform,
  env = process.env,
  launchctlRunner,
}) {
  if (platform !== 'darwin') {
    return { supported: false, unregistered: false, plistPath: null };
  }

  const plistPath = getLaunchAgentPlistPath(home);
  const exists = fs.existsSync(plistPath);

  if (typeof launchctlRunner === 'function') {
    if (exists) {
      launchctlRunner(['unload', plistPath]);
    }
  } else if (!isIsolatedTestHome(env) && exists) {
    try {
      execFileSync('launchctl', ['unload', plistPath], { stdio: 'ignore', timeout: 5000 });
    } catch {
      // 未处于加载态时忽略
    }
  }

  if (exists) {
    fs.unlinkSync(plistPath);
    return { supported: true, unregistered: true, plistPath };
  }

  return { supported: true, unregistered: false, plistPath };
}

// 检查 launchd 后台同步任务是否已注册及已加载
function checkLaunchdStatus({
  home,
  platform = process.platform,
  env = process.env,
  launchctlRunner,
}) {
  if (platform !== 'darwin') {
    return { supported: false, registered: false, loaded: false, plistPath: null };
  }

  const plistPath = getLaunchAgentPlistPath(home);
  if (!fs.existsSync(plistPath)) {
    return { supported: true, registered: false, loaded: false, plistPath };
  }

  if (typeof launchctlRunner === 'function') {
    const res = launchctlRunner(['list', LAUNCHD_LABEL]);
    const loaded = Boolean(res && res.status === 0);
    return { supported: true, registered: true, loaded, plistPath };
  }

  if (isIsolatedTestHome(env)) {
    return { supported: true, registered: true, loaded: true, plistPath };
  }

  const res = spawnSync('launchctl', ['list', LAUNCHD_LABEL], {
    stdio: 'ignore',
    timeout: 5000,
  });
  return {
    supported: true,
    registered: true,
    loaded: res.status === 0,
    plistPath,
  };
}

module.exports = {
  LAUNCHD_LABEL,
  getLaunchAgentPlistPath,
  getLaunchdLogPath,
  resolveStableNodePath,
  buildLaunchdPlist,
  registerLaunchdJob,
  unregisterLaunchdJob,
  checkLaunchdStatus,
};
