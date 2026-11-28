'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { normalizeRemoteUrl, readRepoId } = require('./memory');
const { scanFilesForSecrets } = require('./secrets');

// 第二关精确护栏阈值
const MAX_SINGLE_FILE_BYTES = 1024 * 1024;
const MAX_ADDED_OR_MODIFIED = 50;
const MAX_DELETED = 5;
const MAX_DELETED_RATIO = 0.2;

const WHITELIST_PATTERNS = [
  'rules/**/*.md',
  'profile/**/*.md',
  'projects/**/*.md',
  'skills/**',
  'memory.config.json',
  'skills-external.json',
  '.ai-memory-repo',
  '.gitignore',
  'README.md',
];

const EXACT_WHITELIST_FILES = new Set([
  'memory.config.json',
  'skills-external.json',
  '.ai-memory-repo',
  '.gitignore',
  'README.md',
]);

// 判断相对路径（POSIX 斜杠格式）是否属于第二关白名单
function isWhitelistedPath(relPosixPath) {
  const normalized = String(relPosixPath || '')
    .split(path.sep)
    .join('/')
    .replace(/^\.\//, '');

  if (!normalized || normalized.includes('..') || normalized.startsWith('/')) {
    return false;
  }

  if (EXACT_WHITELIST_FILES.has(normalized)) {
    return true;
  }

  if (/^(?:rules|profile|projects)\/(?:.+\/)?[^/]+\.md$/.test(normalized)) {
    return true;
  }

  if (/^skills\/.+/.test(normalized)) {
    return true;
  }

  return false;
}

// 构造隔离安全的 git 环境变量（防凭据弹窗挂起 + GIT_CEILING_DIRECTORIES 防向上穿透父仓库）
function buildSafeGitEnv(memoryPath, env = process.env) {
  const parentDir = path.dirname(path.resolve(memoryPath));
  const ceilings = [parentDir];
  if (fs.existsSync(parentDir)) {
    try {
      const realParent = fs.realpathSync(parentDir);
      if (!ceilings.includes(realParent)) {
        ceilings.push(realParent);
      }
    } catch {
      // 忽略父目录不可读情况
    }
  }

  return {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
    GIT_SSH_COMMAND: (env && env.GIT_SSH_COMMAND) || 'ssh -o BatchMode=yes',
    GIT_CEILING_DIRECTORIES: ceilings.join(path.delimiter),
  };
}

// 检查 git 目录中是否存在 rebase / merge / cherry-pick / revert 未完成状态
function hasUnfinishedGitState(gitDir) {
  const markers = [
    'rebase-merge',
    'rebase-apply',
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
  ];
  return markers.some((name) => fs.existsSync(path.join(gitDir, name)));
}

// 第一关：逐项核对记忆库四项身份信息，防止操作错误仓库
async function verifyRepoIdentity({ localConfig, env = process.env, runGit }) {
  if (!localConfig || !localConfig.memoryPath) {
    return {
      ok: false,
      code: 'MISSING_LOCAL_CONFIG',
      message: '缺少本地安装配置 local.json',
    };
  }

  const recordedPath = localConfig.memoryPath;
  if (!fs.existsSync(recordedPath) || !fs.statSync(recordedPath).isDirectory()) {
    return {
      ok: false,
      code: 'MEMORY_DIR_MISSING',
      message: `记忆库目录不存在：${recordedPath}`,
    };
  }

  const canonicalMemoryPath = fs.realpathSync(recordedPath);
  const expectedMemoryPath = path.resolve(recordedPath);
  const gitEnv = buildSafeGitEnv(canonicalMemoryPath, env);

  // 1. 核对 git rev-parse --show-toplevel（配合 GIT_CEILING_DIRECTORIES 拦截上级目录仓库）
  const topRes = await runGit(['rev-parse', '--show-toplevel'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  if (topRes.status !== 0 || !topRes.stdout.trim()) {
    return {
      ok: false,
      code: 'NOT_GIT_REPO',
      message: `目标路径不是独立的 git 仓库：${canonicalMemoryPath}`,
    };
  }

  const actualTopLevel = fs.realpathSync(topRes.stdout.trim());
  if (actualTopLevel !== canonicalMemoryPath || canonicalMemoryPath !== fs.realpathSync(expectedMemoryPath)) {
    return {
      ok: false,
      code: 'TOPLEVEL_MISMATCH',
      message: `仓库顶层目录与记录不一致（当前：${actualTopLevel}，记录：${recordedPath}）`,
    };
  }

  // 2. 核对 .ai-memory-repo 唯一标识
  let actualRepoId = '';
  try {
    actualRepoId = readRepoId(canonicalMemoryPath);
  } catch (err) {
    return {
      ok: false,
      code: 'REPO_ID_MISSING',
      message: err.message,
    };
  }
  if (actualRepoId !== localConfig.repoId) {
    return {
      ok: false,
      code: 'REPO_ID_MISMATCH',
      message: `记忆库 ID 不一致（当前：${actualRepoId}，记录：${localConfig.repoId}）`,
    };
  }

  // 3. 核对 origin 规范化地址
  const originRes = await runGit(['remote', 'get-url', 'origin'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  if (originRes.status !== 0 || !originRes.stdout.trim()) {
    return {
      ok: false,
      code: 'ORIGIN_MISSING',
      message: '记忆库未配置 origin 远程地址',
    };
  }
  const actualNormalizedOrigin = normalizeRemoteUrl(originRes.stdout.trim());
  const expectedNormalizedOrigin =
    localConfig.normalizedRemote || normalizeRemoteUrl(localConfig.remoteUrl);
  if (actualNormalizedOrigin !== expectedNormalizedOrigin) {
    return {
      ok: false,
      code: 'ORIGIN_MISMATCH',
      message: `origin 远程地址与记录不一致（当前：${actualNormalizedOrigin}，记录：${expectedNormalizedOrigin}）`,
    };
  }

  // 4. 核对当前分支与未完成变基/合并状态
  const gitDirRes = await runGit(['rev-parse', '--git-dir'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  const gitDir =
    gitDirRes.status === 0 && gitDirRes.stdout.trim()
      ? path.resolve(canonicalMemoryPath, gitDirRes.stdout.trim())
      : path.join(canonicalMemoryPath, '.git');

  if (hasUnfinishedGitState(gitDir)) {
    return {
      ok: false,
      code: 'UNFINISHED_GIT_STATE',
      message: '记忆库处于未完成的 rebase 或 merge 状态',
    };
  }

  const branchRes = await runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  const currentBranch = branchRes.status === 0 ? branchRes.stdout.trim() : '';
  if (!currentBranch || currentBranch !== localConfig.branch) {
    return {
      ok: false,
      code: 'BRANCH_MISMATCH',
      message: `当前分支与记录不一致（当前：${currentBranch || '游离 HEAD'}，记录：${localConfig.branch}）`,
    };
  }

  return {
    ok: true,
    canonicalMemoryPath,
    gitDir,
    gitEnv,
  };
}

// 第三关前置：检查记忆库单独配置的仓库级（--local）提交者姓名与邮箱，严禁沿用全局配置
async function verifyLocalGitIdentity({ memoryPath, gitEnv, runGit }) {
  const nameRes = await runGit(['config', '--local', '--get', 'user.name'], {
    cwd: memoryPath,
    env: gitEnv,
  });
  const emailRes = await runGit(['config', '--local', '--get', 'user.email'], {
    cwd: memoryPath,
    env: gitEnv,
  });

  const userName = nameRes.status === 0 ? nameRes.stdout.trim() : '';
  const userEmail = emailRes.status === 0 ? emailRes.stdout.trim() : '';

  if (!userName || !userEmail) {
    return {
      ok: false,
      code: 'MISSING_LOCAL_AUTHOR',
      message: '记忆库未单独设置仓库级 user.name 或 user.email',
    };
  }

  return {
    ok: true,
    userName,
    userEmail,
  };
}

// 递归扫描记忆库目录树，检查是否存在嵌套 .git 或指向记忆库外部的软链接（跳过被 .gitignore 忽略的路径）
function scanDirectoryHazards(canonicalMemoryPath, { ignoredPaths = new Set() } = {}) {
  const nestedGitPaths = [];
  const externalSymlinks = [];

  function isInsideMemory(targetAbsPath) {
    return (
      targetAbsPath === canonicalMemoryPath ||
      targetAbsPath.startsWith(`${canonicalMemoryPath}${path.sep}`)
    );
  }

  function walk(currentDir, isRoot) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (isRoot && entry.name === '.git') {
        continue;
      }

      const fullPath = path.join(currentDir, entry.name);
      const relPosix = path.relative(canonicalMemoryPath, fullPath).split(path.sep).join('/');
      // 被忽略的文件或目录不会进入提交，不再检查也不再向下遍历
      if (ignoredPaths.has(relPosix)) {
        continue;
      }
      const lstat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
      if (!lstat) {
        continue;
      }

      if (!isRoot && entry.name === '.git') {
        nestedGitPaths.push(relPosix);
        continue;
      }

      if (lstat.isSymbolicLink()) {
        const rawTarget = fs.readlinkSync(fullPath);
        const resolvedTarget = path.resolve(path.dirname(fullPath), rawTarget);
        if (!isInsideMemory(resolvedTarget)) {
          externalSymlinks.push(relPosix);
          continue;
        }
        if (fs.existsSync(fullPath)) {
          const realTarget = fs.realpathSync(fullPath);
          if (!isInsideMemory(realTarget)) {
            externalSymlinks.push(relPosix);
          }
        }
        continue;
      }

      if (lstat.isDirectory()) {
        walk(fullPath, false);
      }
    }
  }

  walk(canonicalMemoryPath, true);
  return { nestedGitPaths, externalSymlinks };
}

// 解析 git status --porcelain=v1 -z -uall 的 NUL 分隔输出
function parsePorcelainZ(stdout) {
  if (!stdout) {
    return [];
  }
  const tokens = stdout.split('\0');
  const items = [];
  let i = 0;

  while (i < tokens.length) {
    const entry = tokens[i];
    i += 1;
    if (!entry || entry.length < 4) {
      continue;
    }

    const x = entry[0];
    const y = entry[1];
    const primaryPath = entry.slice(3).split(path.sep).join('/');

    if (x === 'R' || x === 'C') {
      const origPath = (tokens[i] || '').split(path.sep).join('/');
      i += 1;
      if (x === 'R' && origPath) {
        items.push({ relPath: origPath, kind: 'deleted' });
      }
      items.push({ relPath: primaryPath, kind: 'modified' });
      continue;
    }

    if (x === 'D' || y === 'D') {
      items.push({ relPath: primaryPath, kind: 'deleted' });
    } else {
      items.push({ relPath: primaryPath, kind: 'modified' });
    }
  }

  return items;
}

// 判断文件前 8192 字节是否为二进制内容
function isBinaryFile(fullPath) {
  const fd = fs.openSync(fullPath, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const bytesRead = fs.readSync(fd, buf, 0, 8192, 0);
    for (let i = 0; i < bytesRead; i += 1) {
      if (buf[i] === 0) {
        return true;
      }
    }
    return false;
  } finally {
    fs.closeSync(fd);
  }
}

// 第二关：检查工作区内容合规性（嵌套仓库、外部软链接、白名单、1MB、二进制、数量护栏与密钥扫描）
async function inspectWorkspaceChanges({
  memoryPath,
  gitEnv,
  allowLarge = false,
  env = process.env,
  runGit,
  secretScanOptions = {},
}) {
  const canonicalMemoryPath = fs.realpathSync(memoryPath);

  // 0. 暂存区中已有白名单外条目时直接阻断（提交会带上整个暂存区，不替用户取消暂存）
  const stagedRes = await runGit(['diff', '--cached', '--name-only', '--no-renames', '-z'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  if (stagedRes.status !== 0) {
    return {
      ok: false,
      code: 'GIT_STATUS_FAILED',
      message: `无法读取暂存区状态：${stagedRes.stderr.trim()}`,
    };
  }
  const stagedUnwhitelisted = stagedRes.stdout
    .split('\0')
    .filter(Boolean)
    .filter((p) => !isWhitelistedPath(p))
    .sort();
  if (stagedUnwhitelisted.length > 0) {
    return {
      ok: false,
      code: 'STAGED_UNWHITELISTED',
      stagedUnwhitelisted,
      unwhitelistedFiles: stagedUnwhitelisted,
      message: `暂存区中有白名单以外的文件，本轮不同步：${stagedUnwhitelisted.join(', ')}`,
    };
  }

  // 1. 检查嵌套 .git 与外部软链接（只覆盖 git 会跟踪的路径，跳过被忽略的目录）
  const ignoredRes = await runGit(
    ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory'],
    { cwd: canonicalMemoryPath, env: gitEnv }
  );
  const ignoredPaths = new Set(
    ignoredRes.status === 0
      ? ignoredRes.stdout
          .split('\0')
          .filter(Boolean)
          .map((p) => p.replace(/\/+$/, ''))
      : []
  );
  const hazards = scanDirectoryHazards(canonicalMemoryPath, { ignoredPaths });
  if (hazards.nestedGitPaths.length > 0) {
    return {
      ok: false,
      code: 'NESTED_GIT',
      nestedGitPaths: hazards.nestedGitPaths,
      message: `检测到嵌套 .git 仓库：${hazards.nestedGitPaths.join(', ')}`,
    };
  }
  if (hazards.externalSymlinks.length > 0) {
    return {
      ok: false,
      code: 'EXTERNAL_SYMLINK',
      externalSymlinks: hazards.externalSymlinks,
      message: `检测到指向记忆库外部的软链接：${hazards.externalSymlinks.join(', ')}`,
    };
  }

  // 2. 获取工作区状态与已跟踪文件总数
  const statusRes = await runGit(['status', '--porcelain=v1', '-z', '-uall'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  if (statusRes.status !== 0) {
    return {
      ok: false,
      code: 'GIT_STATUS_FAILED',
      message: `无法读取工作区状态：${statusRes.stderr.trim()}`,
    };
  }

  const trackedRes = await runGit(['ls-files', '-z'], {
    cwd: canonicalMemoryPath,
    env: gitEnv,
  });
  const trackedFiles =
    trackedRes.status === 0 && trackedRes.stdout
      ? trackedRes.stdout.split('\0').filter(Boolean)
      : [];
  const trackedCount = trackedFiles.length;

  const parsedItems = parsePorcelainZ(statusRes.stdout);
  const unwhitelistedSet = new Set();
  const modifiedSet = new Set();
  const deletedSet = new Set();

  for (const item of parsedItems) {
    if (!isWhitelistedPath(item.relPath)) {
      unwhitelistedSet.add(item.relPath);
      continue;
    }
    if (item.kind === 'deleted') {
      deletedSet.add(item.relPath);
    } else {
      modifiedSet.add(item.relPath);
    }
  }

  // 若同一路径先删后建以磁盘实际存在为准
  for (const p of [...deletedSet]) {
    const full = path.join(canonicalMemoryPath, ...p.split('/'));
    if (fs.lstatSync(full, { throwIfNoEntry: false })) {
      deletedSet.delete(p);
      modifiedSet.add(p);
    }
  }

  const unwhitelistedFiles = [...unwhitelistedSet].sort();
  const toStageAdd = [...modifiedSet].sort();
  const toStageDelete = [...deletedSet].sort();

  // 3. 检查单文件大小（不超过 1 MB）与非 skills/ 目录下的二进制文件
  const oversizedFiles = [];
  const unexpectedBinaryFiles = [];

  for (const relPosix of toStageAdd) {
    const fullPath = path.join(canonicalMemoryPath, ...relPosix.split('/'));
    const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
    if (!stat) {
      continue;
    }
    if (stat.size > MAX_SINGLE_FILE_BYTES) {
      oversizedFiles.push(relPosix);
      continue;
    }
    if (stat.isFile() && !relPosix.startsWith('skills/') && isBinaryFile(fullPath)) {
      unexpectedBinaryFiles.push(relPosix);
    }
  }

  if (oversizedFiles.length > 0) {
    return {
      ok: false,
      code: 'FILE_TOO_LARGE',
      oversizedFiles,
      unwhitelistedFiles,
      message: `单个文件超过 1 MB 上限：${oversizedFiles.join(', ')}`,
    };
  }

  if (unexpectedBinaryFiles.length > 0) {
    return {
      ok: false,
      code: 'UNEXPECTED_BINARY',
      unexpectedBinaryFiles,
      unwhitelistedFiles,
      message: `skills/ 以外出现二进制文件：${unexpectedBinaryFiles.join(', ')}`,
    };
  }

  // 4. 数量护栏（--allow-large 时放行）
  if (!allowLarge) {
    if (toStageAdd.length > MAX_ADDED_OR_MODIFIED) {
      return {
        ok: false,
        code: 'TOO_MANY_MODIFIED',
        unwhitelistedFiles,
        message: `单次新增或修改文件数超过上限（${toStageAdd.length} > ${MAX_ADDED_OR_MODIFIED}）`,
      };
    }
    if (toStageDelete.length > MAX_DELETED) {
      return {
        ok: false,
        code: 'TOO_MANY_DELETED',
        unwhitelistedFiles,
        message: `单次删除文件数超过上限（${toStageDelete.length} > ${MAX_DELETED}）`,
      };
    }
    if (trackedCount > 0 && toStageDelete.length > 0 && toStageDelete.length * 5 > trackedCount) {
      return {
        ok: false,
        code: 'TOO_HIGH_DELETE_RATIO',
        unwhitelistedFiles,
        message: `删除文件占比超过已跟踪文件的 20%（${toStageDelete.length} / ${trackedCount}）`,
      };
    }
  }

  // 5. 对将要提交的文件执行密钥扫描
  const secretResult = scanFilesForSecrets({
    memoryRoot: canonicalMemoryPath,
    relativeFiles: toStageAdd,
    env,
    ...secretScanOptions,
  });

  if (secretResult.findings.length > 0) {
    const summary = secretResult.findings.map((f) => `${f.file}:${f.line}`).join(', ');
    return {
      ok: false,
      code: 'SECRET_DETECTED',
      secretFindings: secretResult.findings,
      unwhitelistedFiles,
      scanner: secretResult.scanner,
      message: `检测到疑似密钥：${summary}`,
    };
  }

  return {
    ok: true,
    toStageAdd,
    toStageDelete,
    allChangedFiles: [...toStageAdd, ...toStageDelete].sort(),
    unwhitelistedFiles,
    trackedCount,
    scanner: secretResult.scanner,
  };
}

// 推送前检查 <远端 sha>..HEAD 之间待推送提交涉及的文件（白名单、单文件大小、嵌套仓库、外部软链接、二进制与密钥）
async function inspectOutgoingCommits({
  memoryPath,
  gitEnv,
  runGit,
  remoteSha = '',
  env = process.env,
  secretScanOptions = {},
}) {
  const canonicalMemoryPath = fs.realpathSync(memoryPath);
  const opts = { cwd: canonicalMemoryPath, env: gitEnv };

  // 1. 列出待推送提交改动的路径；远端分支不存在时以 HEAD 中全部文件为准
  const listRes = remoteSha
    ? await runGit(['diff', '--name-only', '--no-renames', '-z', remoteSha, 'HEAD'], opts)
    : await runGit(['ls-tree', '-r', '--name-only', '-z', 'HEAD'], opts);
  if (listRes.status !== 0) {
    return {
      ok: false,
      code: 'OUTGOING_LIST_FAILED',
      files: [],
      message: `无法读取待推送提交的文件列表：${listRes.stderr.trim()}`,
    };
  }
  const changedPaths = [...new Set(listRes.stdout.split('\0').filter(Boolean))].sort();
  if (changedPaths.length === 0) {
    return { ok: true, files: [] };
  }

  const unwhitelisted = changedPaths.filter((p) => !isWhitelistedPath(p));
  if (unwhitelisted.length > 0) {
    return {
      ok: false,
      code: 'OUTGOING_UNWHITELISTED',
      files: unwhitelisted,
      message: `待推送提交中包含白名单以外的文件，已停止推送并保留本地提交：${unwhitelisted.join(', ')}`,
    };
  }

  // 2. 读取 HEAD 中这些文件的类型、大小与对象哈希（已删除的路径不在 HEAD 中，跳过）
  const treeRes = await runGit(['ls-tree', '-r', '-l', '-z', 'HEAD'], opts);
  if (treeRes.status !== 0) {
    return {
      ok: false,
      code: 'OUTGOING_LIST_FAILED',
      files: [],
      message: `无法读取 HEAD 文件树：${treeRes.stderr.trim()}`,
    };
  }
  const changedSet = new Set(changedPaths);
  const entries = [];
  for (const record of treeRes.stdout.split('\0')) {
    const tabIdx = record.indexOf('\t');
    if (tabIdx === -1) {
      continue;
    }
    const relPath = record.slice(tabIdx + 1);
    if (!changedSet.has(relPath)) {
      continue;
    }
    const [mode, type, sha, size] = record.slice(0, tabIdx).trim().split(/\s+/);
    entries.push({ relPath, mode, type, sha, size: Number.parseInt(size, 10) });
  }

  const nested = entries.filter((e) => e.mode === '160000' || e.type === 'commit').map((e) => e.relPath);
  if (nested.length > 0) {
    return {
      ok: false,
      code: 'OUTGOING_NESTED_GIT',
      files: nested,
      message: `待推送提交中包含嵌套仓库，已停止推送并保留本地提交：${nested.join(', ')}`,
    };
  }

  const externalLinks = [];
  for (const entry of entries.filter((e) => e.mode === '120000')) {
    const targetRes = await runGit(['cat-file', 'blob', entry.sha], opts);
    const target = targetRes.status === 0 ? targetRes.stdout : '';
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(entry.relPath), target));
    if (!target || path.posix.isAbsolute(target) || resolved === '..' || resolved.startsWith('../')) {
      externalLinks.push(entry.relPath);
    }
  }
  if (externalLinks.length > 0) {
    return {
      ok: false,
      code: 'OUTGOING_EXTERNAL_SYMLINK',
      files: externalLinks,
      message: `待推送提交中包含指向记忆库外部的软链接，已停止推送并保留本地提交：${externalLinks.join(', ')}`,
    };
  }

  const blobs = entries.filter((e) => e.type === 'blob' && e.mode !== '120000');
  const oversized = blobs.filter((e) => e.size > MAX_SINGLE_FILE_BYTES).map((e) => e.relPath);
  if (oversized.length > 0) {
    return {
      ok: false,
      code: 'OUTGOING_FILE_TOO_LARGE',
      files: oversized,
      message: `待推送提交中有超过 1 MB 的文件，已停止推送并保留本地提交：${oversized.join(', ')}`,
    };
  }

  // 3. 把 HEAD 中这些文件的内容导出到临时目录后做二进制与密钥扫描
  const scanRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-memory-outgoing-'));
  try {
    const binaries = [];
    const scanFiles = [];
    for (const entry of blobs) {
      const blobRes = await runGit(['cat-file', 'blob', entry.sha], opts);
      if (blobRes.status !== 0) {
        return {
          ok: false,
          code: 'OUTGOING_LIST_FAILED',
          files: [entry.relPath],
          message: `无法读取待推送文件内容：${entry.relPath}`,
        };
      }
      if (!entry.relPath.startsWith('skills/') && blobRes.stdout.slice(0, 8192).includes('\0')) {
        binaries.push(entry.relPath);
        continue;
      }
      const dest = path.join(scanRoot, ...entry.relPath.split('/'));
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, blobRes.stdout, 'utf8');
      scanFiles.push(entry.relPath);
    }
    if (binaries.length > 0) {
      return {
        ok: false,
        code: 'OUTGOING_UNEXPECTED_BINARY',
        files: binaries,
        message: `待推送提交中 skills/ 以外出现二进制文件，已停止推送并保留本地提交：${binaries.join(', ')}`,
      };
    }

    const secretResult = scanFilesForSecrets({
      memoryRoot: scanRoot,
      relativeFiles: scanFiles,
      env,
      ...secretScanOptions,
    });
    if (secretResult.findings.length > 0) {
      const summary = secretResult.findings.map((f) => `${f.file}:${f.line}`).join(', ');
      return {
        ok: false,
        code: 'OUTGOING_SECRET_DETECTED',
        files: [...new Set(secretResult.findings.map((f) => f.file))],
        secretFindings: secretResult.findings,
        message: `待推送提交中检测到疑似密钥，已停止推送并保留本地提交：${summary}`,
      };
    }
  } finally {
    fs.rmSync(scanRoot, { recursive: true, force: true });
  }

  return { ok: true, files: changedPaths };
}

module.exports = {
  inspectOutgoingCommits,
  MAX_SINGLE_FILE_BYTES,
  MAX_ADDED_OR_MODIFIED,
  MAX_DELETED,
  MAX_DELETED_RATIO,
  WHITELIST_PATTERNS,
  isWhitelistedPath,
  buildSafeGitEnv,
  parsePorcelainZ,
  hasUnfinishedGitState,
  verifyRepoIdentity,
  verifyLocalGitIdentity,
  scanDirectoryHazards,
  inspectWorkspaceChanges,
};
