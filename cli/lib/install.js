'use strict';

const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { expandHome } = require('./home');
const { getEnabledAdapters } = require('./adapters');
const { normalizeRemoteUrl, readRepoId, readMemoryConfig } = require('./memory');
const { readLocalConfig, writeLocalConfig, readState, writeState } = require('./state');
const { applyToolPermissions } = require('./permissions');
const { checkGitHubRepoPrivacy } = require('./github-privacy');
const { registerLaunchdJob } = require('./launchd');
const { runRender } = require('./render');
const { runDoctor } = require('./doctor');
const { installExternalSkills } = require('./external-skills');
const { runUninstall } = require('./uninstall');

// 统一构造带 GIT_TERMINAL_PROMPT=0 与 LC_ALL=C 的安全 Git 子进程环境变量
function buildBaseGitEnv(env = process.env, ceilingDir) {
  const result = {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_SSH_COMMAND: (env && env.GIT_SSH_COMMAND) || 'ssh -o BatchMode=yes',
  };
  if (ceilingDir) {
    result.GIT_CEILING_DIRECTORIES = ceilingDir;
  }
  return result;
}

// 读取仓库级 Git 配置项；不存在时返回空字符串
function readLocalGitConfigValue(memoryPath, key, gitEnv) {
  const res = spawnSync('git', ['config', '--local', '--get', key], {
    cwd: memoryPath,
    env: gitEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });
  return res.status === 0 && res.stdout ? res.stdout.trim() : '';
}

// 检查 Node 版本、git 可用性、记忆库已有提交且远程仓库已有对应分支（全部 git 调用强制设置 GIT_TERMINAL_PROMPT=0 与 LC_ALL=C）
function checkEnvironment({
  memoryRoot,
  home,
  env = process.env,
  nodeVersion = process.versions.node,
  httpGet,
}) {
  const major = Number.parseInt(String(nodeVersion).replace(/^v/, '').split('.')[0], 10);
  if (!Number.isFinite(major) || major < 18) {
    throw new Error(`需要 Node 18 及以上版本，当前版本：${nodeVersion}`);
  }

  const baseGitEnv = buildBaseGitEnv(env);

  try {
    execFileSync('git', ['--version'], {
      env: baseGitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  } catch {
    throw new Error('未检测到可用的 git 命令');
  }

  if (!memoryRoot || !fs.existsSync(memoryRoot)) {
    throw new Error(`记忆库目录不存在：${memoryRoot}`);
  }

  const realMemoryRoot = fs.realpathSync(memoryRoot);
  const gitEnv = buildBaseGitEnv(env, path.dirname(realMemoryRoot));

  let topLevel = '';
  try {
    topLevel = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: realMemoryRoot,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
  } catch {
    throw new Error(`目标目录不是有效的 git 仓库：${realMemoryRoot}`);
  }

  const canonicalMemoryPath = fs.realpathSync(topLevel);
  if (canonicalMemoryPath !== realMemoryRoot) {
    throw new Error(`记忆库路径必须是 git 仓库根目录：${realMemoryRoot}`);
  }

  const repoId = readRepoId(canonicalMemoryPath);
  const memoryConfig = readMemoryConfig(canonicalMemoryPath);

  let branch = '';
  try {
    branch = execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], {
      cwd: canonicalMemoryPath,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
  } catch {
    throw new Error('记忆库当前不在命名分支上');
  }

  try {
    execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: canonicalMemoryPath,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  } catch {
    throw new Error(
      `记忆库尚无提交记录，请先在记忆库完成首次提交并执行 git push -u origin ${branch}`
    );
  }

  const gitDir = path.join(canonicalMemoryPath, '.git');
  if (
    fs.existsSync(path.join(gitDir, 'rebase-merge')) ||
    fs.existsSync(path.join(gitDir, 'rebase-apply')) ||
    fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))
  ) {
    throw new Error('记忆库处于未完成的 rebase 或 merge 状态');
  }

  let remoteUrl = '';
  try {
    remoteUrl = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: canonicalMemoryPath,
      env: gitEnv,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    }).trim();
  } catch {
    throw new Error('记忆库未配置 origin 远程仓库');
  }

  let lsRemoteOut = '';
  try {
    lsRemoteOut = execFileSync(
      'git',
      ['ls-remote', '--heads', remoteUrl, `refs/heads/${branch}`],
      {
        cwd: canonicalMemoryPath,
        env: gitEnv,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 15000,
      }
    );
  } catch {
    throw new Error(`无法访问记忆库远程仓库：${remoteUrl}`);
  }

  if (!lsRemoteOut.trim()) {
    throw new Error(
      `远程仓库尚无分支 ${branch}，请先在记忆库完成首次提交并执行 git push -u origin ${branch}`
    );
  }

  if (home) {
    const privacy = checkGitHubRepoPrivacy({
      remoteUrl,
      home,
      mode: 'install',
      env,
      httpGet,
    });
    if (!privacy.allowed) {
      throw new Error(privacy.message);
    }
  }

  return {
    canonicalMemoryPath,
    remoteUrl,
    normalizedRemote: normalizeRemoteUrl(remoteUrl),
    branch,
    repoId,
    memoryConfig,
    intervalMinutes: memoryConfig.sync.intervalMinutes,
  };
}

// 执行核心安装：环境与首次提交核验 -> 补齐或覆盖仓库级身份 -> 写入 local.json -> 配置目录权限 -> 渲染 -> 运行 doctor
function runInstall({
  memoryRoot,
  kitPath,
  home,
  env = process.env,
  force = false,
  platform = process.platform,
  nodeVersion = process.versions.node,
  ask,
  execCommand,
  stdout = null,
  authorName,
  authorEmail,
  httpGet,
  launchctlRunner,
}) {
  const existingLocal = readLocalConfig(home);
  const rawMemoryRoot = memoryRoot || (existingLocal && existingLocal.memoryPath);
  if (!rawMemoryRoot) {
    throw new Error('缺少记忆库路径参数，用法：ai-memory install <记忆库路径>');
  }

  const expandedMemory = expandHome(rawMemoryRoot, home);
  const identity = checkEnvironment({
    memoryRoot: expandedMemory,
    home,
    env,
    nodeVersion,
    httpGet,
  });

  const gitEnv = buildBaseGitEnv(env, path.dirname(identity.canonicalMemoryPath));
  const existingName = readLocalGitConfigValue(identity.canonicalMemoryPath, 'user.name', gitEnv);
  const existingEmail = readLocalGitConfigValue(identity.canonicalMemoryPath, 'user.email', gitEnv);
  const configAuthor = identity.memoryConfig.author || { name: '', email: '' };

  const targetName =
    authorName !== undefined && String(authorName).trim() !== ''
      ? String(authorName).trim()
      : !existingName && configAuthor.name
        ? configAuthor.name
        : '';
  const targetEmail =
    authorEmail !== undefined && String(authorEmail).trim() !== ''
      ? String(authorEmail).trim()
      : !existingEmail && configAuthor.email
        ? configAuthor.email
        : '';

  if (targetName) {
    execFileSync('git', ['config', '--local', 'user.name', targetName], {
      cwd: identity.canonicalMemoryPath,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  }
  if (targetEmail) {
    execFileSync('git', ['config', '--local', 'user.email', targetEmail], {
      cwd: identity.canonicalMemoryPath,
      env: gitEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000,
    });
  }

  const localConfig = {
    memoryPath: identity.canonicalMemoryPath,
    kitPath: fs.realpathSync(kitPath),
    remoteUrl: identity.remoteUrl,
    normalizedRemote: identity.normalizedRemote,
    branch: identity.branch,
    repoId: identity.repoId,
  };

  const adapters = getEnabledAdapters(localConfig.kitPath, identity.memoryConfig.tools, {
    home,
    env,
  });
  const stateBeforeRender = readState(home);
  const importedBefore = [...stateBeforeRender.imported];
  let permissionResult;
  let renderResult;
  let externalResult;
  let launchdResult;
  try {
    permissionResult = applyToolPermissions({
      adapters,
      memoryPath: localConfig.memoryPath,
      home,
      previousPermissions: stateBeforeRender.permissions,
    });
    stateBeforeRender.permissions = permissionResult.permissions;
    writeState(home, stateBeforeRender);

    renderResult = runRender({
      home,
      env,
      kitPath: localConfig.kitPath,
      memoryPath: localConfig.memoryPath,
      force,
      platform,
    });
    externalResult = installExternalSkills({ memoryRoot: localConfig.memoryPath, kitPath: localConfig.kitPath, home, env, ask, execCommand, stdout });

    launchdResult = registerLaunchdJob({
      kitPath: localConfig.kitPath,
      home,
      intervalMinutes: identity.intervalMinutes,
      platform,
      env,
      launchctlRunner,
    });
  } catch (err) {
    // 首次安装中途失败：按 state.json 记录回滚已做的改动，保留 import 记录，不留半装状态；
    // 已有安装时不回滚（避免破坏上一次成功的安装），改动均已记录在 state.json 中可由 uninstall 撤销
    if (!existingLocal) {
      try {
        runUninstall({ home, platform, env, launchctlRunner });
        const rolledBack = readState(home);
        rolledBack.imported = importedBefore;
        writeState(home, rolledBack);
        err.message = `${err.message}\n安装未完成，已回滚本次改动`;
      } catch (rollbackErr) {
        err.message = `${err.message}\n安装未完成，回滚失败：${rollbackErr.message}`;
      }
    }
    throw err;
  }

  // 全部步骤成功后才写入 local.json，避免失败时留下半装状态（后台同步依赖 local.json 才会运行）
  writeLocalConfig(home, localConfig);

  const doctorReport = runDoctor({
    home,
    env,
    kitPath: localConfig.kitPath,
    platform,
    launchctlRunner,
  });

  return {
    externalResult,
    localConfig,
    permissionResult,
    renderResult,
    launchdResult,
    doctorReport,
  };
}

module.exports = {
  buildBaseGitEnv,
  checkEnvironment,
  runInstall,
};
