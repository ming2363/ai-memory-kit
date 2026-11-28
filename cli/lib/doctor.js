'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { loadAdapters, getEnabledAdapters } = require('./adapters');
const {
  readRepoId,
  readMemoryConfig,
  readExternalManifest,
  listSkillDirs,
} = require('./memory');
const { MAX_BLOCK_BYTES, parseBlock } = require('./block');
const { readLocalConfig, readState } = require('./state');
const { getBackupsDir } = require('./backup');
const {
  getClaudeSettingsPath,
  getCodexConfigTomlPath,
  hasClaudeDirPermission,
  hasCodexWritableRoot,
} = require('./permissions');
const { planToolSkillLinks } = require('./links');
const { collectSyncChecks, formatSyncReportLines } = require('./doctor-sync');

const IDENTITY_MAX_LINES = 80;
const ANTIGRAVITY_MAX_FILE_BYTES = 24000;

// 计算文本有效行数（忽略文件末尾单个换行符）
function countLines(text) {
  const str = String(text ?? '');
  if (str === '') {
    return 0;
  }
  return str.replace(/\r?\n$/, '').split(/\r?\n/).length;
}

// 递归统计目录内所有普通文件的总字节数（不追踪符号链接）
function getDirSizeBytes(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) {
    return 0;
  }

  let total = 0;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink()) {
      continue;
    }
    if (stat.isDirectory()) {
      total += getDirSizeBytes(fullPath);
    } else if (stat.isFile()) {
      total += stat.size;
    }
  }
  return total;
}

// 读取 ~/.claude/plugins/installed_plugins.json 判断指定 Claude 插件是否已安装
function isClaudePluginInstalled(installedPluginsPath, pluginName) {
  if (!installedPluginsPath || !fs.existsSync(installedPluginsPath)) {
    return false;
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(installedPluginsPath, 'utf8'));
  } catch {
    return false;
  }

  const target = String(pluginName || '').trim();
  if (!target) {
    return false;
  }

  const isActiveEntry = (val) => (Array.isArray(val) ? val.length > 0 : Boolean(val));
  const container =
    parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.plugins !== undefined
      ? parsed.plugins
      : parsed;

  if (Array.isArray(container)) {
    return container.some((entry) => {
      if (typeof entry === 'string') {
        return entry === target || entry.startsWith(`${target}@`);
      }
      if (entry && typeof entry === 'object' && typeof entry.name === 'string') {
        return entry.name === target || entry.name.startsWith(`${target}@`);
      }
      return false;
    });
  }

  if (container && typeof container === 'object') {
    for (const [key, val] of Object.entries(container)) {
      if ((key === target || key.startsWith(`${target}@`)) && isActiveEntry(val)) {
        return true;
      }
    }
  }

  return false;
}

// 检查 skills-external.json 中哪些第三方 skill 和插件在本机尚未安装
function findMissingExternalItems({ memoryRoot, kitPath, home, env = process.env }) {
  const manifest = readExternalManifest(memoryRoot);
  const adapterMap = loadAdapters(kitPath, { home, env });

  const missingSkills = [];
  for (const item of manifest.skills) {
    if (!item || !item.name || !item.install) {
      continue;
    }
    const targetTools =
      Array.isArray(item.tools) && item.tools.length > 0
        ? item.tools
        : [...adapterMap.keys()];

    const missingInTools = [];
    for (const toolId of targetTools) {
      const adapter = adapterMap.get(toolId);
      if (!adapter) {
        continue;
      }
      const skillPath = path.join(adapter.skillsDir, item.name);
      if (!fs.existsSync(skillPath)) {
        missingInTools.push(toolId);
      }
    }

    if (missingInTools.length > 0) {
      missingSkills.push({
        name: item.name,
        source: item.source || '',
        install: item.install,
        tools: targetTools,
        missingInTools,
      });
    }
  }

  const missingPlugins = [];
  for (const plugin of manifest.plugins) {
    if (!plugin || !plugin.name || !plugin.install) {
      continue;
    }
    const adapter = plugin.tool ? adapterMap.get(plugin.tool) : adapterMap.get('claude-code');
    const installedPluginsPath = adapter
      ? path.join(adapter.toolDir, 'plugins', 'installed_plugins.json')
      : path.join(home, '.claude', 'plugins', 'installed_plugins.json');

    if (!isClaudePluginInstalled(installedPluginsPath, plugin.name)) {
      missingPlugins.push({
        name: plugin.name,
        tool: plugin.tool || 'claude-code',
        install: plugin.install,
      });
    }
  }

  return {
    missingSkills,
    missingPlugins,
  };
}

// 读取记忆库仓库级（--local）Git user.name 与 user.email
function checkLocalGitAuthor(memoryPath, env) {
  const gitDir = path.join(memoryPath, '.git');
  if (!fs.existsSync(gitDir)) {
    return { userName: '', userEmail: '' };
  }
  const gitEnv = {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_SSH_COMMAND: (env && env.GIT_SSH_COMMAND) || 'ssh -o BatchMode=yes',
    GIT_CEILING_DIRECTORIES: path.dirname(path.resolve(memoryPath)),
  };
  const nameRes = spawnSync('git', ['config', '--local', '--get', 'user.name'], {
    cwd: memoryPath,
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });
  const emailRes = spawnSync('git', ['config', '--local', '--get', 'user.email'], {
    cwd: memoryPath,
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });
  return {
    userName: nameRes.status === 0 && nameRes.stdout ? nameRes.stdout.trim() : '',
    userEmail: emailRes.status === 0 && emailRes.stdout ? emailRes.stdout.trim() : '',
  };
}

// 执行健康检查并返回结构化报告
function runDoctor({
  home,
  env = process.env,
  kitPath,
  platform = process.platform,
  launchctlRunner,
  secretScanOptions = {},
}) {
  const checks = [];
  const backupsBytes = getDirSizeBytes(getBackupsDir(home));
  const local = readLocalConfig(home);

  if (!local) {
    checks.push({
      category: 'config',
      target: 'local.json',
      status: 'error',
      message: '未找到本地安装配置 local.json',
    });
    return {
      ok: false,
      checks,
      stats: { memoryBytes: 0, backupsBytes },
    };
  }

  const memoryPath = local.memoryPath;
  const effectiveKitPath = kitPath || local.kitPath;

  if (!memoryPath || !fs.existsSync(memoryPath)) {
    checks.push({
      category: 'config',
      target: 'memoryPath',
      status: 'error',
      message: `记忆库目录不存在：${memoryPath}`,
    });
    return {
      ok: false,
      checks,
      stats: { memoryBytes: 0, backupsBytes },
    };
  }

  const memoryBytes = getDirSizeBytes(memoryPath);

  let currentRepoId = '';
  try {
    currentRepoId = readRepoId(memoryPath);
  } catch (err) {
    checks.push({
      category: 'config',
      target: '.ai-memory-repo',
      status: 'error',
      message: err.message,
    });
  }

  if (currentRepoId) {
    if (currentRepoId !== local.repoId) {
      checks.push({
        category: 'config',
        target: '.ai-memory-repo',
        status: 'error',
        message: `记忆库标识不一致（当前：${currentRepoId}，记录：${local.repoId}）`,
      });
    } else {
      checks.push({
        category: 'config',
        target: '.ai-memory-repo',
        status: 'ok',
        message: '记忆库标识核对通过',
      });
    }
  }

  // 检查仓库级提交者身份
  const { userName, userEmail } = checkLocalGitAuthor(memoryPath, env);
  if (!userName || !userEmail) {
    checks.push({
      category: 'git',
      target: 'git-author',
      status: 'error',
      message: '记忆库未配置仓库级 user.name 或 user.email',
    });
  } else {
    checks.push({
      category: 'git',
      target: 'git-author',
      status: 'ok',
      message: `仓库级提交者身份已配置（${userName} <${userEmail}>）`,
    });
  }

  const config = readMemoryConfig(memoryPath);
  const adapters = getEnabledAdapters(effectiveKitPath, config.tools, { home, env });
  const memorySkills = listSkillDirs(path.join(memoryPath, 'skills'));
  const kitSkills = listSkillDirs(path.join(effectiveKitPath, 'skills'));

  for (const adapter of adapters) {
    if (!fs.existsSync(adapter.toolDir)) {
      checks.push({
        category: 'tool',
        target: adapter.id,
        status: 'error',
        message: `工具目录不存在：${adapter.toolDir}`,
      });
      continue;
    }

    // 检查 Codex 是否存在 AGENTS.override.md 屏蔽 AGENTS.md
    if (adapter.id === 'codex') {
      const overridePath = path.join(path.dirname(adapter.rulesFile), 'AGENTS.override.md');
      if (fs.existsSync(overridePath)) {
        checks.push({
          category: 'block',
          target: 'codex',
          status: 'error',
          message: `存在 AGENTS.override.md，会屏蔽 AGENTS.md 中的记忆库入口区块：${overridePath}`,
        });
      }
    }

    // 检查 Claude Code 与 Codex 的记忆库目录写权限
    if (adapter.id === 'claude-code') {
      const settingsPath = getClaudeSettingsPath(adapter.toolDir);
      if (hasClaudeDirPermission(settingsPath, memoryPath)) {
        checks.push({
          category: 'permission',
          target: 'claude-code',
          status: 'ok',
          message: '记忆库目录写权限已配置（settings.json）',
        });
      } else {
        checks.push({
          category: 'permission',
          target: 'claude-code',
          status: 'error',
          message: `记忆库目录未加入 Claude 写权限配置：${settingsPath}`,
        });
      }
    } else if (adapter.id === 'codex') {
      const tomlPath = getCodexConfigTomlPath(adapter.toolDir);
      if (hasCodexWritableRoot(tomlPath, memoryPath)) {
        checks.push({
          category: 'permission',
          target: 'codex',
          status: 'ok',
          message: '记忆库目录写权限已配置（config.toml）',
        });
      } else {
        checks.push({
          category: 'permission',
          target: 'codex',
          status: 'error',
          message: `记忆库目录未加入 Codex writable_roots：${tomlPath}`,
        });
      }
    }

    if (!fs.existsSync(adapter.rulesFile)) {
      checks.push({
        category: 'block',
        target: adapter.id,
        status: 'error',
        message: `全局规则文件不存在：${adapter.rulesFile}`,
      });
    } else {
      const content = fs.readFileSync(adapter.rulesFile, 'utf8');
      const totalFileBytes = Buffer.byteLength(content, 'utf8');
      if (adapter.id === 'antigravity' && totalFileBytes > ANTIGRAVITY_MAX_FILE_BYTES) {
        checks.push({
          category: 'size',
          target: adapter.id,
          status: 'warn',
          message: `全局规则文件总大小超出 24,000 字节上限（${totalFileBytes} > ${ANTIGRAVITY_MAX_FILE_BYTES} 字节），末尾内容可能被截断`,
        });
      }

      const parsed = parseBlock(content);
      if (!parsed.found) {
        checks.push({
          category: 'block',
          target: adapter.id,
          status: 'error',
          message: `入口区块缺失：${adapter.rulesFile}`,
        });
      } else if (parsed.malformed || parsed.headerHash !== parsed.actualHash) {
        checks.push({
          category: 'block',
          target: adapter.id,
          status: 'error',
          message: `入口区块已被手动修改（hash 不一致）：${adapter.rulesFile}`,
        });
      } else {
        const blockBytes = Buffer.byteLength(parsed.rawBlock, 'utf8');
        checks.push({
          category: 'block',
          target: adapter.id,
          status: 'ok',
          message: `入口区块正常（${blockBytes} / ${MAX_BLOCK_BYTES} 字节）`,
        });
        if (blockBytes > MAX_BLOCK_BYTES) {
          checks.push({
            category: 'size',
            target: adapter.id,
            status: 'warn',
            message: `入口区块超出 8 KB 上限（${blockBytes} > ${MAX_BLOCK_BYTES} 字节），请精简 rules/`,
          });
        }
      }
    }

    // 检查工具 skills 目录中是否存在未覆盖的同名真实目录冲突
    const excludeNames = (config.skills.exclude && config.skills.exclude[adapter.id]) || [];
    const desired = planToolSkillLinks({
      toolId: adapter.id,
      skillsDir: adapter.skillsDir,
      memorySkills,
      kitSkills,
      excludeNames,
    });
    for (const item of desired) {
      const stat = fs.lstatSync(item.linkPath, { throwIfNoEntry: false });
      if (stat && !stat.isSymbolicLink()) {
        checks.push({
          category: 'links',
          target: `${adapter.id}/${item.name}`,
          status: 'warn',
          message: `链接冲突：已存在同名真实目录或文件（${item.linkPath}）`,
        });
      }
    }
  }

  // 检查 state.json 中已记录链接的有效性
  const state = readState(home);
  let linkErrorCount = 0;
  for (const item of state.links) {
    const stat = fs.lstatSync(item.linkPath, { throwIfNoEntry: false });
    if (!stat) {
      linkErrorCount += 1;
      checks.push({
        category: 'links',
        target: `${item.tool}/${item.name}`,
        status: 'error',
        message: `链接缺失：${item.linkPath}`,
      });
      continue;
    }
    if (!stat.isSymbolicLink()) {
      linkErrorCount += 1;
      checks.push({
        category: 'links',
        target: `${item.tool}/${item.name}`,
        status: 'error',
        message: `链接已被替换为非符号链接：${item.linkPath}`,
      });
      continue;
    }
    const rawTarget = fs.readlinkSync(item.linkPath);
    const resolvedTarget = path.resolve(path.dirname(item.linkPath), rawTarget);
    if (!fs.existsSync(resolvedTarget)) {
      linkErrorCount += 1;
      checks.push({
        category: 'links',
        target: `${item.tool}/${item.name}`,
        status: 'error',
        message: `链接目标不存在：${resolvedTarget}`,
      });
    } else if (resolvedTarget !== path.resolve(item.targetPath)) {
      linkErrorCount += 1;
      checks.push({
        category: 'links',
        target: `${item.tool}/${item.name}`,
        status: 'error',
        message: `链接指向与记录不一致：${resolvedTarget}`,
      });
    }
  }

  if (linkErrorCount === 0) {
    checks.push({
      category: 'links',
      target: 'skills',
      status: 'ok',
      message: `已记录链接 ${state.links.length} 个，全部有效`,
    });
  }

  // 检查 profile/identity.md 是否超过 80 行
  const identityPath = path.join(memoryPath, 'profile', 'identity.md');
  if (fs.existsSync(identityPath)) {
    const lines = countLines(fs.readFileSync(identityPath, 'utf8'));
    if (lines > IDENTITY_MAX_LINES) {
      checks.push({
        category: 'memory',
        target: 'profile/identity.md',
        status: 'warn',
        message: `超出 80 行限制（当前 ${lines} 行），请执行整理记忆`,
      });
    } else {
      checks.push({
        category: 'memory',
        target: 'profile/identity.md',
        status: 'ok',
        message: `行数正常（${lines} / ${IDENTITY_MAX_LINES} 行）`,
      });
    }
  }

  // 检查 skills-external.json 中尚未安装的第三方 skill 与插件
  const missingExternal = findMissingExternalItems({
    memoryRoot: memoryPath,
    kitPath: effectiveKitPath,
    home,
    env,
  });
  for (const skill of missingExternal.missingSkills) {
    checks.push({
      category: 'external',
      target: `external-skill/${skill.name}`,
      status: 'warn',
      message: `第三方 skill 未安装（缺失工具：${skill.missingInTools.join(', ')}）`,
    });
  }
  for (const plugin of missingExternal.missingPlugins) {
    checks.push({
      category: 'external',
      target: `external-plugin/${plugin.name}`,
      status: 'warn',
      message: `第三方插件未安装（工具：${plugin.tool}）`,
    });
  }

  const syncPart = collectSyncChecks({
    home,
    env,
    memoryPath,
    platform,
    launchctlRunner,
    secretScanOptions,
  });
  checks.push(...syncPart.checks);

  const ok = !checks.some((c) => c.status === 'error');
  return {
    ok,
    checks,
    recentSyncs: syncPart.recentSyncs,
    stats: {
      memoryBytes,
      backupsBytes,
      logsBytes: syncPart.logsBytes,
      lastSyncDurationMs: syncPart.lastSyncDurationMs,
    },
  };
}

// 将健康检查报告格式化为中文终端文本
function formatDoctorReport(report) {
  const statusLabel = {
    ok: '[正常]',
    warn: '[提示]',
    error: '[异常]',
  };
  const lines = report.checks.map(
    (item) => `${statusLabel[item.status]} ${item.target}：${item.message}`
  );
  lines.push(
    `存储统计：记忆库 ${report.stats.memoryBytes} 字节，日志 ${report.stats.logsBytes ?? 0} 字节，备份 ${report.stats.backupsBytes} 字节`
  );
  if (Array.isArray(report.recentSyncs)) {
    lines.push(...formatSyncReportLines(report));
  }
  return lines.join('\n');
}

module.exports = {
  IDENTITY_MAX_LINES,
  ANTIGRAVITY_MAX_FILE_BYTES,
  countLines,
  getDirSizeBytes,
  isClaudePluginInstalled,
  findMissingExternalItems,
  runDoctor,
  formatDoctorReport,
};
