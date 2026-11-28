'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { acquireSyncLock } = require('./lock');
const { appendSyncLog } = require('./sync-log');
const { notifyIssueOnce, clearIssueNotification } = require('./notify');
const { checkGitHubRepoPrivacy } = require('./github-privacy');
const {
  hasUnfinishedGitState,
  verifyRepoIdentity,
  verifyLocalGitIdentity,
  inspectWorkspaceChanges,
  inspectOutgoingCommits,
} = require('./sync-guards');
const { getLaunchdLogPath } = require('./launchd');
const { readLocalConfig, readState, writeState } = require('./state');
const { runRender } = require('./render');
const { writeMemoryReadme } = require('./readme');

// 整次同步超时上限：2 分钟（毫秒）
const SYNC_TIMEOUT_MS = 2 * 60 * 1000;
const FORBIDDEN_GIT_FLAGS = new Set(['--force', '-f', '--force-with-lease']);

// 创建受总超时控制的子进程运行器；超时后杀灭整个进程组（含全部派生的孙进程）
function createBoundedRunner({ timeoutMs = SYNC_TIMEOUT_MS, gitBin = 'git' } = {}) {
  const activeChildren = new Set();
  let timedOut = false;
  const timeoutWaiters = new Set();

  function killChildTree(child) {
    if (!child || !child.pid) {
      return;
    }
    if (process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGKILL');
        return;
      } catch {
        // 进程组已退出时回退单进程终止
      }
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // 忽略已退出进程
    }
  }

  function killAll() {
    for (const child of activeChildren) {
      killChildTree(child);
    }
    activeChildren.clear();
  }

  const timer = setTimeout(() => {
    timedOut = true;
    killAll();
    for (const notifyTimeout of timeoutWaiters) {
      notifyTimeout();
    }
    timeoutWaiters.clear();
  }, timeoutMs);

  if (typeof timer.unref === 'function') {
    timer.unref();
  }

  function runGit(args, { cwd, env } = {}) {
    for (const arg of args) {
      if (FORBIDDEN_GIT_FLAGS.has(arg)) {
        return Promise.reject(new Error(`禁止使用强制同步参数：${arg}`));
      }
    }

    if (timedOut) {
      const err = new Error(`同步超时（超过 ${timeoutMs} 毫秒），已终止所有子进程`);
      err.code = 'SYNC_TIMEOUT';
      return Promise.reject(err);
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      const stdoutChunks = [];
      const stderrChunks = [];

      let child;
      try {
        child = spawn(gitBin, args, {
          cwd,
          env,
          detached: process.platform !== 'win32',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        reject(err);
        return;
      }

      activeChildren.add(child);

      const onTimeout = () => {
        if (settled) {
          return;
        }
        settled = true;
        killChildTree(child);
        const err = new Error(`同步超时（超过 ${timeoutMs} 毫秒），已终止所有子进程`);
        err.code = 'SYNC_TIMEOUT';
        reject(err);
      };
      timeoutWaiters.add(onTimeout);

      child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
      child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

      child.on('error', (err) => {
        activeChildren.delete(child);
        timeoutWaiters.delete(onTimeout);
        if (settled) {
          return;
        }
        settled = true;
        reject(err);
      });

      child.on('close', (code) => {
        activeChildren.delete(child);
        timeoutWaiters.delete(onTimeout);
        if (settled) {
          return;
        }
        settled = true;
        if (timedOut) {
          const err = new Error(`同步超时（超过 ${timeoutMs} 毫秒），已终止所有子进程`);
          err.code = 'SYNC_TIMEOUT';
          reject(err);
          return;
        }
        resolve({
          status: typeof code === 'number' ? code : 1,
          stdout: Buffer.concat(stdoutChunks).toString('utf8'),
          stderr: Buffer.concat(stderrChunks).toString('utf8'),
        });
      });
    });
  }

  function dispose() {
    clearTimeout(timer);
    timeoutWaiters.clear();
    killAll();
  }

  return { runGit, dispose };
}

// 格式化提交时间戳 YYYY-MM-DD HH:mm:ss
function formatSyncTimestamp(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

// 判断 git 错误输出是否属于凭据或鉴权失败
function isAuthFailure(stderr) {
  return /Authentication failed|Permission denied|could not read Username|terminal prompts disabled|Access denied|HTTP Basic: Access denied/i.test(
    String(stderr || '')
  );
}

// 判断 pull 失败是否因为工作区存在未提交改动（与网络无关）
function isDirtyWorktreeFailure(stderr) {
  return /cannot pull with rebase|cannot rebase|unstaged changes|uncommitted changes|would be overwritten|Please commit or stash|Your local changes/i.test(
    String(stderr || '')
  );
}

// launchd 标准输出日志超过上限时截断，避免无限增长
const LAUNCHD_LOG_MAX_BYTES = 1024 * 1024;
function truncateLaunchdLogIfNeeded(home, maxBytes = LAUNCHD_LOG_MAX_BYTES) {
  try {
    const logPath = getLaunchdLogPath(home);
    const stat = fs.statSync(logPath, { throwIfNoEntry: false });
    if (stat && stat.isFile() && stat.size > maxBytes) {
      fs.truncateSync(logPath, 0);
      return true;
    }
  } catch {
    // 截断失败不影响同步
  }
  return false;
}

// 读取 FETCH_HEAD 第一条记录的提交哈希
function readFetchHeadSha(gitDir) {
  const fetchHeadPath = path.join(gitDir, 'FETCH_HEAD');
  if (!fs.existsSync(fetchHeadPath)) {
    return '';
  }
  const firstLine = fs.readFileSync(fetchHeadPath, 'utf8').split(/\r?\n/)[0] || '';
  const match = /^([0-9a-f]{40,64})\b/i.exec(firstLine.trim());
  return match ? match[1].toLowerCase() : '';
}

// 更新 state.json 中的 sync 运行态元数据
function updateSyncState(home, patch) {
  const state = readState(home);
  state.sync = {
    ...(state.sync && typeof state.sync === 'object' ? state.sync : {}),
    ...patch,
  };
  writeState(home, state);
}

// 执行一次后台同步完整流程（第 7.5 节 1～7 步）
async function runSync({
  home,
  env = process.env,
  kitPath,
  dryRun = false,
  allowLarge = false,
  platform = process.platform,
  timeoutMs = SYNC_TIMEOUT_MS,
  hostname = os.hostname(),
  nowFn = Date.now,
  httpGet,
  osascriptRunner,
  secretScanOptions = {},
  lockOptions = {},
  gitBin = 'git',
  gitRunner,
} = {}) {
  const startedAt = nowFn();
  let lock = null;

  if (!dryRun) {
    truncateLaunchdLogIfNeeded(home);
    lock = acquireSyncLock(home, { now: startedAt, ...lockOptions });
    if (!lock.acquired) {
      return {
        ok: true,
        status: 'locked',
        skipped: true,
        message: `同步任务正在运行中（PID ${lock.holder && lock.holder.pid}），本轮跳过`,
      };
    }
  }

  const bounded = createBoundedRunner({ timeoutMs, gitBin });
  const runGit = gitRunner || bounded.runGit;

  const finishFailure = ({
    status = 'blocked',
    stage,
    code,
    message,
    issueKey,
    files = [],
    unwhitelisted = [],
    conflict = undefined,
    secretFindings = undefined,
  }) => {
    const durationMs = Math.max(0, nowFn() - startedAt);
    if (!dryRun) {
      const statePatch = {
        lastSyncAt: new Date(nowFn()).toISOString(),
        lastSyncStatus: status === 'conflict' ? 'conflict' : 'error',
        lastSyncDurationMs: durationMs,
        lastSyncError: message,
      };
      if (typeof conflict === 'boolean') {
        statePatch.conflict = conflict;
      }
      if (secretFindings !== undefined) {
        statePatch.secretFindings = secretFindings;
      }
      updateSyncState(home, statePatch);

      appendSyncLog(home, {
        time: new Date(nowFn()).toISOString(),
        status,
        durationMs,
        files,
        unwhitelisted,
        message,
      });

      if (issueKey) {
        notifyIssueOnce({
          home,
          issueKey,
          message,
          platform,
          env,
          osascriptRunner,
        });
      }
    }

    return {
      ok: false,
      status,
      stage,
      code,
      files,
      unwhitelisted,
      message,
    };
  };

  try {
    const localConfig = readLocalConfig(home);

    // 第 2 步：第一关仓库身份核对
    const identity = await verifyRepoIdentity({ localConfig, env, runGit });
    if (!identity.ok) {
      if (dryRun) {
        return {
          ok: false,
          status: 'dry-run',
          checks: [{ stage: 'identity', ok: false, code: identity.code, message: identity.message }],
          filesToCommit: [],
          unwhitelistedFiles: [],
          message: identity.message,
        };
      }
      return finishFailure({
        status: 'blocked',
        stage: 'identity',
        code: identity.code,
        message: identity.message,
        issueKey: `identity:${identity.code}`,
      });
    }

    const { canonicalMemoryPath, gitDir, gitEnv } = identity;
    const currentState = readState(home);
    const inRecordedConflict = Boolean(
      !dryRun && currentState.sync && currentState.sync.conflict === true
    );

    let committedFiles = [];
    let unwhitelistedFiles = [];
    let privacyCheckCacheResult = null;
    const dryRunChecks = [
      { stage: 'identity', ok: true, code: 'OK', message: '第一关仓库身份核对通过' },
    ];

    const syncUnwhitelistedNotification = () => {
      if (dryRun) {
        return;
      }
      if (unwhitelistedFiles.length > 0) {
        notifyIssueOnce({
          home,
          issueKey: `unwhitelisted:${unwhitelistedFiles.join(',')}`,
          message: `发现白名单以外的文件（未提交）：${unwhitelistedFiles.join(', ')}`,
          slot: 'notifiedUnwhitelistedKey',
          platform,
          env,
          osascriptRunner,
        });
      } else {
        clearIssueNotification(home, 'notifiedUnwhitelistedKey');
      }
    };

    // 若上轮未处于冲突态，执行第 3 步第二关内容检查与第 4 步本地提交；
    // 若上轮已记录冲突（conflict === true），按设计文档第 7.5 节第 5 步直接只重试 pull
    if (!inRecordedConflict) {
      if (!dryRun) {
        writeMemoryReadme(canonicalMemoryPath);
      }
      const inspected = await inspectWorkspaceChanges({
        memoryPath: canonicalMemoryPath,
        gitEnv,
        allowLarge,
        env,
        runGit,
        secretScanOptions,
      });
      unwhitelistedFiles = inspected.unwhitelistedFiles || [];

      if (!inspected.ok) {
        if (dryRun) {
          dryRunChecks.push({
            stage: 'content',
            ok: false,
            code: inspected.code,
            message: inspected.message,
          });
          return {
            ok: false,
            status: 'dry-run',
            checks: dryRunChecks,
            filesToCommit: [],
            unwhitelistedFiles,
            message: inspected.message,
          };
        }

        const issueSuffix =
          inspected.code === 'SECRET_DETECTED'
            ? inspected.secretFindings.map((f) => `${f.file}:${f.line}`).join(',')
            : inspected.code;

        return finishFailure({
          status: 'blocked',
          stage: 'content',
          code: inspected.code,
          message: inspected.message,
          issueKey: `content:${inspected.code}:${issueSuffix}`,
          unwhitelisted: unwhitelistedFiles,
          secretFindings: inspected.secretFindings || [],
        });
      }

      const contentNote =
        unwhitelistedFiles.length > 0
          ? `，未暂存白名单外文件：${unwhitelistedFiles.join(', ')}`
          : '';
      dryRunChecks.push({
        stage: 'content',
        ok: true,
        code: 'OK',
        message: `第二关内容检查通过（待提交 ${inspected.allChangedFiles.length} 个文件${contentNote}）`,
      });

      if (inspected.allChangedFiles.length > 0) {
        // 核验仓库级提交者身份（不沿用全局 git 配置）
        const author = await verifyLocalGitIdentity({
          memoryPath: canonicalMemoryPath,
          gitEnv,
          runGit,
        });
        if (!author.ok) {
          if (dryRun) {
            dryRunChecks.push({
              stage: 'author',
              ok: false,
              code: author.code,
              message: author.message,
            });
            return {
              ok: false,
              status: 'dry-run',
              checks: dryRunChecks,
              filesToCommit: inspected.allChangedFiles,
              unwhitelistedFiles,
              message: author.message,
            };
          }
          return finishFailure({
            status: 'blocked',
            stage: 'author',
            code: author.code,
            message: author.message,
            issueKey: `author:${author.code}`,
            unwhitelisted: unwhitelistedFiles,
          });
        }
        dryRunChecks.push({
          stage: 'author',
          ok: true,
          code: 'OK',
          message: `仓库级提交者身份核对通过（${author.userName} <${author.userEmail}>）`,
        });

        // 在产生提交前预检远程仓库是否为公开仓库（返回 200 时零提交零推送直接阻断；限流无法判断时允许本地提交）
        privacyCheckCacheResult = checkGitHubRepoPrivacy({
          remoteUrl: localConfig.remoteUrl,
          home,
          mode: 'sync',
          now: nowFn(),
          env,
          httpGet,
          persistCache: !dryRun,
        });

        if (privacyCheckCacheResult.status === 'public') {
          if (dryRun) {
            dryRunChecks.push({
              stage: 'privacy',
              ok: false,
              code: 'PUBLIC_REPO',
              message: privacyCheckCacheResult.message,
            });
            return {
              ok: false,
              status: 'dry-run',
              checks: dryRunChecks,
              filesToCommit: inspected.allChangedFiles,
              unwhitelistedFiles,
              message: privacyCheckCacheResult.message,
            };
          }
          return finishFailure({
            status: 'blocked',
            stage: 'privacy',
            code: 'PUBLIC_REPO',
            message: privacyCheckCacheResult.message,
            issueKey: `privacy:public:${privacyCheckCacheResult.slug || localConfig.normalizedRemote}`,
            unwhitelisted: unwhitelistedFiles,
          });
        }

        dryRunChecks.push({
          stage: 'privacy',
          ok: privacyCheckCacheResult.allowed,
          code: privacyCheckCacheResult.status.toUpperCase(),
          message: privacyCheckCacheResult.message,
        });

        if (dryRun) {
          return {
            ok: true,
            status: 'dry-run',
            checks: dryRunChecks,
            filesToCommit: inspected.allChangedFiles,
            unwhitelistedFiles,
            message: `干跑检查通过，待提交 ${inspected.allChangedFiles.length} 个文件`,
          };
        }

        // 第 4 步：严格按白名单逐路径暂存并提交（绝不使用 git add -A）
        const addRes = await runGit(['add', '--', ...inspected.allChangedFiles], {
          cwd: canonicalMemoryPath,
          env: gitEnv,
        });
        if (addRes.status !== 0) {
          return finishFailure({
            status: 'error',
            stage: 'stage',
            code: 'GIT_ADD_FAILED',
            message: `白名单暂存失败：${addRes.stderr.trim()}`,
            issueKey: 'git:add_failed',
            unwhitelisted: unwhitelistedFiles,
          });
        }

        const diffCached = await runGit(['diff', '--cached', '--quiet'], {
          cwd: canonicalMemoryPath,
          env: gitEnv,
        });
        if (diffCached.status === 1) {
          const commitMsg = `自动同步：${hostname} ${formatSyncTimestamp(nowFn())}`;
          const commitEnv = {
            ...gitEnv,
            GIT_CONFIG_NOSYSTEM: '1',
            GIT_AUTHOR_NAME: author.userName,
            GIT_AUTHOR_EMAIL: author.userEmail,
            GIT_COMMITTER_NAME: author.userName,
            GIT_COMMITTER_EMAIL: author.userEmail,
          };
          // 只提交本轮白名单文件；不运行用户钩子、不做 GPG 签名，避免后台环境挂起
          const commitRes = await runGit(
            [
              '-c',
              `user.name=${author.userName}`,
              '-c',
              `user.email=${author.userEmail}`,
              '-c',
              'commit.gpgsign=false',
              'commit',
              '--no-verify',
              '-m',
              commitMsg,
              '--',
              ...inspected.allChangedFiles,
            ],
            {
              cwd: canonicalMemoryPath,
              env: commitEnv,
            }
          );
          if (commitRes.status !== 0) {
            return finishFailure({
              status: 'error',
              stage: 'commit',
              code: 'GIT_COMMIT_FAILED',
              message: `本地提交失败：${commitRes.stderr.trim()}`,
              issueKey: 'git:commit_failed',
              unwhitelisted: unwhitelistedFiles,
            });
          }
          committedFiles = inspected.allChangedFiles;
        }
      } else if (dryRun) {
        return {
          ok: true,
          status: 'dry-run',
          checks: dryRunChecks,
          filesToCommit: [],
          unwhitelistedFiles,
          message: '干跑检查通过，无待提交的白名单改动',
        };
      }
    }

    // 第 5 步：从记录的地址和分支执行 git pull --rebase
    const pullRes = await runGit(
      ['pull', '--rebase', localConfig.remoteUrl, localConfig.branch],
      {
        cwd: canonicalMemoryPath,
        env: gitEnv,
      }
    );

    let remoteBranchMissing = false;
    if (pullRes.status !== 0) {
      if (hasUnfinishedGitState(gitDir)) {
        // 发生变基冲突：立即中止 rebase，保留本地提交，记录冲突并只发一次通知
        await runGit(['rebase', '--abort'], {
          cwd: canonicalMemoryPath,
          env: gitEnv,
        });
        return finishFailure({
          status: 'conflict',
          stage: 'pull',
          code: 'REBASE_CONFLICT',
          message: '同步拉取发生冲突，已执行 rebase --abort 并保留本地提交',
          issueKey: 'sync:rebase_conflict',
          files: committedFiles,
          conflict: true,
        });
      }

      if (/couldn't find remote ref/i.test(pullRes.stderr)) {
        remoteBranchMissing = true;
      } else if (isDirtyWorktreeFailure(pullRes.stderr)) {
        return finishFailure({
          status: 'error',
          stage: 'pull',
          code: 'DIRTY_WORKTREE',
          message: '工作区有未提交的改动，无法拉取',
          issueKey: 'sync:dirty_worktree',
          files: committedFiles,
          unwhitelisted: unwhitelistedFiles,
        });
      } else if (isAuthFailure(pullRes.stderr)) {
        return finishFailure({
          status: 'error',
          stage: 'pull',
          code: 'AUTH_FAILED',
          message: '访问远程仓库需要登录认证，同步已停止',
          issueKey: 'sync:auth_failed',
          files: committedFiles,
        });
      } else {
        // 网络不可用：本轮仅保留已完成的本地提交
        const durationMs = Math.max(0, nowFn() - startedAt);
        const offlineMsg =
          committedFiles.length > 0
            ? `网络不可用，已完成本地提交（${committedFiles.length} 个文件）`
            : '网络不可用，未执行远程同步';
        updateSyncState(home, {
          lastSyncAt: new Date(nowFn()).toISOString(),
          lastSyncStatus: 'offline',
          lastSyncDurationMs: durationMs,
          lastSyncError: null,
          secretFindings: [],
        });
        syncUnwhitelistedNotification();
        appendSyncLog(home, {
          time: new Date(nowFn()).toISOString(),
          status: 'offline',
          durationMs,
          files: committedFiles,
          unwhitelisted: unwhitelistedFiles,
          message: offlineMsg,
        });
        return {
          ok: true,
          status: 'offline',
          committedFiles,
          unwhitelistedFiles,
          pushed: false,
          message: offlineMsg,
        };
      }
    }

    // pull --rebase 成功：若此前处于冲突状态则自动解除
    if (inRecordedConflict) {
      updateSyncState(home, { conflict: false });
    }

    // 第 6 步：检查是否有待推送提交，通过私有仓库检查后推送到记录的地址和分支
    const headRes = await runGit(['rev-parse', 'HEAD'], {
      cwd: canonicalMemoryPath,
      env: gitEnv,
    });
    const localHeadSha = headRes.status === 0 ? headRes.stdout.trim().toLowerCase() : '';
    const remoteHeadSha = remoteBranchMissing ? '' : readFetchHeadSha(gitDir);
    const hasCommitsToPush = Boolean(localHeadSha && localHeadSha !== remoteHeadSha);

    let pushed = false;
    if (hasCommitsToPush) {
      // 推送前对 <远端 sha>..HEAD 的全部待推送提交再过一遍内容闸（含非本工具产生的本地提交）
      const outgoing = await inspectOutgoingCommits({
        memoryPath: canonicalMemoryPath,
        gitEnv,
        runGit,
        remoteSha: remoteHeadSha,
        env,
        secretScanOptions,
      });
      if (!outgoing.ok) {
        return finishFailure({
          status: 'blocked',
          stage: 'push-guard',
          code: outgoing.code,
          message: outgoing.message,
          issueKey: `push-guard:${outgoing.code}:${(outgoing.files || []).join(',')}`,
          files: committedFiles,
          unwhitelisted: unwhitelistedFiles,
          secretFindings: outgoing.secretFindings,
        });
      }

      const privacy =
        privacyCheckCacheResult ||
        checkGitHubRepoPrivacy({
          remoteUrl: localConfig.remoteUrl,
          home,
          mode: 'sync',
          now: nowFn(),
          env,
          httpGet,
        });

      if (privacy.status === 'public') {
        return finishFailure({
          status: 'blocked',
          stage: 'privacy',
          code: 'PUBLIC_REPO',
          message: privacy.message,
          issueKey: `privacy:public:${privacy.slug || localConfig.normalizedRemote}`,
          files: committedFiles,
        });
      }

      if (!privacy.allowed) {
        // 被限流或网络异常无法确认且无 7 天内私有记录：本轮不推送，只保留本地提交
        const durationMs = Math.max(0, nowFn() - startedAt);
        updateSyncState(home, {
          conflict: false,
          lastSyncAt: new Date(nowFn()).toISOString(),
          lastSyncStatus: 'offline',
          lastSyncDurationMs: durationMs,
          lastSyncError: privacy.message,
          secretFindings: [],
        });
        syncUnwhitelistedNotification();
        appendSyncLog(home, {
          time: new Date(nowFn()).toISOString(),
          status: 'deferred-push',
          durationMs,
          files: committedFiles,
          unwhitelisted: unwhitelistedFiles,
          message: `${privacy.message}；已保留本地提交`,
        });
        return {
          ok: true,
          status: 'deferred-push',
          committedFiles,
          unwhitelistedFiles,
          pushed: false,
          message: privacy.message,
        };
      }

      const pushRes = await runGit(
        ['push', localConfig.remoteUrl, `HEAD:refs/heads/${localConfig.branch}`],
        {
          cwd: canonicalMemoryPath,
          env: gitEnv,
        }
      );

      if (pushRes.status !== 0) {
        if (isAuthFailure(pushRes.stderr)) {
          return finishFailure({
            status: 'error',
            stage: 'push',
            code: 'AUTH_FAILED',
            message: '推送远程仓库需要登录认证，同步已停止',
            issueKey: 'sync:auth_failed',
            files: committedFiles,
            unwhitelisted: unwhitelistedFiles,
          });
        }
        const durationMs = Math.max(0, nowFn() - startedAt);
        updateSyncState(home, {
          conflict: false,
          lastSyncAt: new Date(nowFn()).toISOString(),
          lastSyncStatus: 'offline',
          lastSyncDurationMs: durationMs,
          lastSyncError: null,
          secretFindings: [],
        });
        syncUnwhitelistedNotification();
        appendSyncLog(home, {
          time: new Date(nowFn()).toISOString(),
          status: 'offline',
          durationMs,
          files: committedFiles,
          unwhitelisted: unwhitelistedFiles,
          message: '推送失败：网络不可用，已保留本地提交',
        });
        return {
          ok: true,
          status: 'offline',
          committedFiles,
          unwhitelistedFiles,
          pushed: false,
          message: '推送失败：网络不可用，已保留本地提交',
        };
      }

      pushed = true;
    }

    // 第 7 步：计算当前应有的入口区块与链接，不一致或区块丢失时自动重新渲染
    const effectiveKitPath = kitPath || localConfig.kitPath;
    let renderResult = null;
    try {
      renderResult = runRender({
        home,
        env,
        kitPath: effectiveKitPath,
        memoryPath: canonicalMemoryPath,
        force: false,
        platform,
      });
    } catch (renderErr) {
      return finishFailure({
        status: 'error',
        stage: 'render',
        code: renderErr.code || 'RENDER_FAILED',
        message: renderErr.message,
        issueKey: `render:${renderErr.code || 'failed'}`,
        files: committedFiles,
        unwhitelisted: unwhitelistedFiles,
        conflict: false,
      });
    }

    const durationMs = Math.max(0, nowFn() - startedAt);
    clearIssueNotification(home);
    syncUnwhitelistedNotification();
    updateSyncState(home, {
      conflict: false,
      secretFindings: [],
      lastSyncAt: new Date(nowFn()).toISOString(),
      lastSyncStatus: 'ok',
      lastSyncDurationMs: durationMs,
      lastSyncError: null,
    });

    const baseSummary =
      committedFiles.length > 0
        ? `已提交并推送 ${committedFiles.length} 个文件`
        : pushed
          ? '已推送历史待同步提交'
          : '同步完成，无新增提交';
    const summaryMsg =
      unwhitelistedFiles.length > 0
        ? `${baseSummary}（忽略白名单外文件：${unwhitelistedFiles.join(', ')}）`
        : baseSummary;

    appendSyncLog(home, {
      time: new Date(nowFn()).toISOString(),
      status: 'ok',
      durationMs,
      files: committedFiles,
      unwhitelisted: unwhitelistedFiles,
      message: summaryMsg,
    });

    return {
      ok: true,
      status: 'ok',
      committedFiles,
      unwhitelistedFiles,
      pushed,
      renderResult,
      durationMs,
      message: summaryMsg,
    };
  } catch (err) {
    const code = err && err.code ? err.code : 'SYNC_EXCEPTION';
    return finishFailure({
      status: code === 'SYNC_TIMEOUT' ? 'timeout' : 'error',
      stage: 'runtime',
      code,
      message: err.message,
      issueKey: `runtime:${code}`,
    });
  } finally {
    bounded.dispose();
    if (lock) {
      lock.release();
    }
  }
}

module.exports = {
  LAUNCHD_LOG_MAX_BYTES,
  truncateLaunchdLogIfNeeded,
  isDirtyWorktreeFailure,
  SYNC_TIMEOUT_MS,
  FORBIDDEN_GIT_FLAGS,
  createBoundedRunner,
  runSync,
};
