'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { readState } = require('./state');
const { RECENT_SYNC_LIMIT, getSyncLogsBytes, readRecentSyncLogs } = require('./sync-log');
const { scanFilesForSecrets } = require('./secrets');
const {
  MAX_SINGLE_FILE_BYTES,
  isWhitelistedPath,
  buildSafeGitEnv,
  hasUnfinishedGitState,
} = require('./sync-guards');
const { checkLaunchdStatus } = require('./launchd');

// 递归收集记忆库中白名单内的文件（相对路径，POSIX 分隔符），供密钥扫描使用
function collectWhitelistedFiles(memoryPath) {
  const result = [];
  function walk(currentDir, isRoot) {
    if (!fs.existsSync(currentDir)) {
      return;
    }
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (isRoot && entry.name === '.git') {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!stat || stat.isSymbolicLink()) {
        continue;
      }
      if (stat.isDirectory()) {
        walk(fullPath, false);
      } else if (stat.isFile() && stat.size <= MAX_SINGLE_FILE_BYTES) {
        const relPosix = path.relative(memoryPath, fullPath).split(path.sep).join('/');
        if (isWhitelistedPath(relPosix)) {
          result.push(relPosix);
        }
      }
    }
  }
  walk(memoryPath, true);
  return result.sort();
}

// 列出工作区中未被 .gitignore 忽略、且不在白名单内的改动或新文件
function listUnwhitelistedFiles(memoryPath, env) {
  if (!fs.existsSync(path.join(memoryPath, '.git'))) {
    return [];
  }
  const res = spawnSync('git', ['status', '--porcelain', '-z', '--untracked-files=all'], {
    cwd: memoryPath,
    env: buildSafeGitEnv(memoryPath, env),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000,
  });
  if (res.status !== 0 || !res.stdout) {
    return [];
  }
  const files = new Set();
  const entries = res.stdout.split('\0');
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.length < 4) {
      continue;
    }
    const code = entry.slice(0, 2);
    const relPath = entry.slice(3);
    // 重命名和复制记录后面紧跟原路径，跳过
    if (code[0] === 'R' || code[0] === 'C') {
      i += 1;
    }
    if (!isWhitelistedPath(relPath)) {
      files.add(relPath);
    }
  }
  return [...files].sort();
}

// 从 launchd plist 中读取 ProgramArguments 的前两项（node 路径与 cli 入口路径）
function readPlistProgramPaths(plistPath) {
  const xml = fs.readFileSync(plistPath, 'utf8');
  const arrayMatch = xml.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/);
  if (!arrayMatch) {
    return [];
  }
  const unescape = (s) =>
    s
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&');
  return [...arrayMatch[1].matchAll(/<string>([\s\S]*?)<\/string>/g)]
    .map((m) => unescape(m[1]))
    .slice(0, 2);
}

// 收集同步相关的健康检查项与统计数据
function collectSyncChecks({
  home,
  env = process.env,
  memoryPath,
  platform = process.platform,
  launchctlRunner,
  secretScanOptions = {},
}) {
  const checks = [];
  const logsBytes = getSyncLogsBytes(home);
  const recentSyncs = readRecentSyncLogs(home, RECENT_SYNC_LIMIT);
  const state = readState(home);
  const syncMeta = state.sync && typeof state.sync === 'object' ? state.sync : null;
  const lastSyncDurationMs =
    syncMeta && typeof syncMeta.lastSyncDurationMs === 'number'
      ? syncMeta.lastSyncDurationMs
      : recentSyncs.length > 0 && typeof recentSyncs[recentSyncs.length - 1].durationMs === 'number'
        ? recentSyncs[recentSyncs.length - 1].durationMs
        : null;

  // 后台同步任务注册状态，以及 plist 中的 node 与 cli 路径是否仍然存在
  const launchd = checkLaunchdStatus({ home, platform, env, launchctlRunner });
  if (!launchd.supported) {
    checks.push({ category: 'sync', target: 'launchd', status: 'warn', message: '当前操作系统未启用后台定时任务注册' });
  } else if (!launchd.registered) {
    checks.push({ category: 'sync', target: 'launchd', status: 'error', message: '后台同步任务未注册' });
  } else if (!launchd.loaded) {
    checks.push({ category: 'sync', target: 'launchd', status: 'error', message: `后台同步任务 plist 已生成但未加载：${launchd.plistPath}` });
  } else {
    const missing = readPlistProgramPaths(launchd.plistPath).filter((p) => !fs.existsSync(p));
    if (missing.length > 0) {
      checks.push({ category: 'sync', target: 'launchd', status: 'error', message: `后台同步任务引用的路径不存在：${missing.join(', ')}，需重新运行 install` });
    } else {
      checks.push({ category: 'sync', target: 'launchd', status: 'ok', message: '后台同步任务已注册并处于加载状态' });
    }
  }

  if (!memoryPath || !fs.existsSync(memoryPath)) {
    return { checks, recentSyncs, logsBytes, lastSyncDurationMs };
  }

  // 同步冲突状态（state.json 记录与 .git 未完成的变基或合并）
  const gitDir = path.join(memoryPath, '.git');
  const gitUnfinished = fs.existsSync(gitDir) && hasUnfinishedGitState(gitDir);
  if ((syncMeta && syncMeta.conflict === true) || gitUnfinished) {
    checks.push({ category: 'sync', target: 'conflict', status: 'error', message: '存在未解决的同步冲突' });
  } else {
    checks.push({ category: 'sync', target: 'conflict', status: 'ok', message: '无未解决的同步冲突' });
  }

  // 最近一次同步运行结果
  if (syncMeta && syncMeta.lastSyncStatus === 'error') {
    checks.push({ category: 'sync', target: 'last-sync', status: 'error', message: `最近一次同步失败：${syncMeta.lastSyncError || '未知错误'}` });
  } else if (syncMeta && syncMeta.lastSyncStatus === 'offline') {
    checks.push({ category: 'sync', target: 'last-sync', status: 'warn', message: syncMeta.lastSyncError || '最近一次同步处于离线或延迟推送状态' });
  } else if (syncMeta && syncMeta.lastSyncStatus === 'ok') {
    checks.push({ category: 'sync', target: 'last-sync', status: 'ok', message: `最近一次同步成功（用时 ${syncMeta.lastSyncDurationMs ?? 0} 毫秒）` });
  }

  // 白名单外文件：不会被提交，持续列出
  const unwhitelisted = listUnwhitelistedFiles(memoryPath, env);
  if (unwhitelisted.length > 0) {
    checks.push({ category: 'sync', target: 'unwhitelisted', status: 'warn', message: `白名单外文件未被同步：${unwhitelisted.join(', ')}` });
  }

  // 白名单内文件的疑似密钥
  const secretScan = scanFilesForSecrets({
    memoryRoot: memoryPath,
    relativeFiles: collectWhitelistedFiles(memoryPath),
    env,
    ...secretScanOptions,
  });
  if (secretScan.findings.length > 0) {
    for (const item of secretScan.findings) {
      checks.push({ category: 'security', target: `${item.file}:${item.line}`, status: 'error', message: `发现疑似密钥（规则：${item.rule}）` });
    }
  } else {
    checks.push({ category: 'security', target: 'secrets', status: 'ok', message: '未发现疑似密钥' });
  }

  return { checks, recentSyncs, logsBytes, lastSyncDurationMs };
}

// 生成同步相关的报告文本行
function formatSyncReportLines(report) {
  const lines = [];
  const duration =
    typeof report.stats.lastSyncDurationMs === 'number' ? `${report.stats.lastSyncDurationMs} 毫秒` : '暂无记录';
  lines.push(`最近同步用时：${duration}`);
  const recent = Array.isArray(report.recentSyncs) ? report.recentSyncs : [];
  if (recent.length > 0) {
    lines.push(`最近同步记录（共 ${recent.length} 条）：`);
    for (const entry of recent) {
      const filesPart = Array.isArray(entry.files) && entry.files.length > 0 ? ` [${entry.files.join(', ')}]` : '';
      lines.push(`  - ${entry.time} | ${entry.status} | ${entry.durationMs}ms | ${entry.message}${filesPart}`);
    }
  }
  return lines;
}

module.exports = {
  collectWhitelistedFiles,
  listUnwhitelistedFiles,
  readPlistProgramPaths,
  collectSyncChecks,
  formatSyncReportLines,
};
