'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runInstall } = require('../cli/lib/install');
const { runDoctor, formatDoctorReport } = require('../cli/lib/doctor');
const { runSync } = require('../cli/lib/sync');
const { readRecentSyncLogs } = require('../cli/lib/sync-log');
const { writeMemoryReadme } = require('../cli/lib/readme');

const KIT_ROOT = path.resolve(__dirname, '..');
const TEST_GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  AI_MEMORY_DISABLE_GITLEAKS: '1',
};

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function countCommits(repoPath) {
  return Number.parseInt(git(['rev-list', '--all', '--count'], repoPath), 10);
}

// 搭建标准记忆库 + 远端裸仓库 + 已安装环境（预置 30 个已跟踪文件以便独立测试 >5 删除而不触发 20% 比例）
function createInstalledEnv(t, { parentIsGitRepo = false, remoteOverrideUrl = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-miscommit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const bareRemote = path.join(root, 'remote.git');
  git(['init', '--bare', bareRemote], root);

  const containerDir = parentIsGitRepo ? path.join(root, 'parent-dotfiles-repo') : root;
  if (parentIsGitRepo) {
    fs.mkdirSync(containerDir, { recursive: true });
    git(['init'], containerDir);
    git(['symbolic-ref', 'HEAD', 'refs/heads/main'], containerDir);
    git(['config', 'user.name', 'Parent Owner'], containerDir);
    git(['config', 'user.email', 'parent@local'], containerDir);
    fs.writeFileSync(path.join(containerDir, 'zshrc'), '# parent file\n', 'utf8');
    git(['add', 'zshrc'], containerDir);
    git(['commit', '-m', 'parent init'], containerDir);
  }

  const memDir = path.join(containerDir, 'my-ai-memory');
  fs.mkdirSync(path.join(memDir, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'projects'), { recursive: true });

  git(['init'], memDir);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], memDir);
  git(['config', '--local', 'user.name', '记忆用户'], memDir);
  git(['config', '--local', 'user.email', 'mem@private.local'], memDir);

  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), 'repo-guard-id-001\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({ tools: ['claude-code'], sync: { intervalMinutes: 10 }, skills: { exclude: {} } }),
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '默认中文回复。\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 身份\n工程师。\n', 'utf8');
  for (let i = 1; i <= 26; i += 1) {
    fs.writeFileSync(path.join(memDir, 'projects', `proj-${i}.md`), `# 项目 ${i}\n`, 'utf8');
  }
  writeMemoryReadme(memDir);

  git(['add', '.'], memDir);
  git(['commit', '-m', 'initial memory commit'], memDir);
  git(['remote', 'add', 'origin', bareRemote], memDir);
  git(['push', '-u', 'origin', 'main'], memDir);

  const env = { ...TEST_GIT_ENV, AI_MEMORY_HOME: home };
  runInstall({
    memoryRoot: memDir,
    kitPath: KIT_ROOT,
    home,
    env,
    platform: 'darwin',
  });

  if (remoteOverrideUrl) {
    // 用于模拟已安装的 GitHub 远程地址场景
    const localPath = path.join(home, '.config', 'ai-memory-kit', 'local.json');
    const localCfg = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    localCfg.remoteUrl = remoteOverrideUrl;
    localCfg.normalizedRemote = 'github.com/org/public-memory';
    fs.writeFileSync(localPath, JSON.stringify(localCfg, null, 2), 'utf8');
    git(['remote', 'set-url', 'origin', remoteOverrideUrl], memDir);
  }

  return {
    root,
    home,
    env,
    bareRemote,
    containerDir,
    memDir,
    initialBareCount: countCommits(bareRemote),
    initialMemCount: countCommits(memDir),
  };
}

test('防误提交 1：记忆库目录被删除（或内部 .git 丢失）且上级目录是另一个 git 仓库时，不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t, { parentIsGitRepo: true });
  const parentCommitsBefore = countCommits(ctx.containerDir);

  // 子场景 A：记忆库内的 .git 被删除，但保留未跟踪文件（最易误向上穿透父 git 仓库的高危情况）
  fs.rmSync(path.join(ctx.memDir, '.git'), { recursive: true, force: true });
  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 改动\n', 'utf8');

  const resNoGit = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resNoGit.ok, false);
  assert.equal(resNoGit.code, 'NOT_GIT_REPO');
  assert.equal(countCommits(ctx.containerDir), parentCommitsBefore);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);

  // 子场景 B：整个记忆库目录被删除
  fs.rmSync(ctx.memDir, { recursive: true, force: true });
  const resDeleted = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resDeleted.ok, false);
  assert.equal(resDeleted.code, 'MEMORY_DIR_MISSING');
  assert.equal(countCommits(ctx.containerDir), parentCommitsBefore);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
});

test('防误提交 2：路径上换成了另一个仓库（.ai-memory-repo ID 不一致）时，不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t);

  fs.writeFileSync(path.join(ctx.memDir, '.ai-memory-repo'), 'another-repo-id-999\n', 'utf8');
  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 新改动\n', 'utf8');

  const res = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'REPO_ID_MISMATCH');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
});

test('防误提交 3：origin 被改成了其他地址时，不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t);
  const evilBare = path.join(ctx.root, 'other-remote.git');
  git(['init', '--bare', evilBare], ctx.root);

  git(['remote', 'set-url', 'origin', evilBare], ctx.memDir);
  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 敏感记忆\n', 'utf8');

  const res = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'ORIGIN_MISMATCH');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
  assert.equal( git(['ls-remote', evilBare], ctx.root), '');
});

test('防误提交 4：处于其他分支或 rebase 未完成状态时，不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t);

  // 子场景 A：切换到非记录分支 feature-x
  git(['checkout', '-b', 'feature-x'], ctx.memDir);
  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 分支改动\n', 'utf8');

  const resBranch = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resBranch.ok, false);
  assert.equal(resBranch.code, 'BRANCH_MISMATCH');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);

  // 子场景 B：回到 main 分支，但存在未完成的 rebase-merge 目录
  git(['checkout', 'main'], ctx.memDir);
  const rebaseMergeDir = path.join(ctx.memDir, '.git', 'rebase-merge');
  fs.mkdirSync(rebaseMergeDir, { recursive: true });

  const resRebase = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resRebase.ok, false);
  assert.equal(resRebase.code, 'UNFINISHED_GIT_STATE');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
});

test('白名单以外的文件：不暂存、不提交，在通知和日志中列出，但不阻断白名单内文件的提交和推送，且 doctor 持续显示', async (t) => {
  const ctx = createInstalledEnv(t);
  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 白名单内新修改\n', 'utf8');

  const notifyMsgs = [];
  const strayFile = path.join(ctx.memDir, 'unexpected-dump.txt');
  fs.writeFileSync(strayFile, 'stray data', 'utf8');

  const resStray = await runSync({
    home: ctx.home,
    env: ctx.env,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notifyMsgs.push(args[args.length - 1]),
  });

  // 白名单内文件正常提交并推送
  assert.equal(resStray.ok, true);
  assert.equal(resStray.pushed, true);
  assert.deepEqual(resStray.committedFiles, ['README.md', 'profile/identity.md']);
  assert.deepEqual(resStray.unwhitelistedFiles, ['unexpected-dump.txt']);
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount + 1);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount + 1);

  // 验证白名单外文件没有被提交到仓库，而在通知和日志中被列出
  const remoteTreeFiles = git(
    ['ls-tree', '-r', '--name-only', 'refs/heads/main'],
    ctx.bareRemote
  ).split('\n');
  assert.ok(remoteTreeFiles.includes('profile/identity.md'));
  assert.ok(!remoteTreeFiles.includes('unexpected-dump.txt'));
  assert.equal(notifyMsgs.length, 1);
  assert.ok(notifyMsgs[0].includes('unexpected-dump.txt'));
  assert.ok(readRecentSyncLogs(ctx.home).pop().unwhitelisted.includes('unexpected-dump.txt'));

  // 下一轮白名单外文件仍存在时，不重复弹窗，且 doctor 持续显示该白名单外文件
  const resAgain = await runSync({
    home: ctx.home,
    env: ctx.env,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notifyMsgs.push(args[args.length - 1]),
  });
  assert.equal(resAgain.ok, true);
  assert.equal(notifyMsgs.length, 1);

  const docReport = runDoctor({
    home: ctx.home,
    env: ctx.env,
    kitPath: KIT_ROOT,
    platform: 'darwin',
  });
  assert.ok(
    docReport.checks.some(
      (c) =>
        c.target === 'unwhitelisted' &&
        c.status === 'warn' &&
        c.message.includes('unexpected-dump.txt')
    )
  );
  assert.ok(formatDoctorReport(docReport).includes('unexpected-dump.txt'));
});

test('防误提交 5：出现超过 1 MB 的文件、skills/ 以外的二进制文件、嵌套 .git、指向外部的软链接时，均不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t);
  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 合法修改伴随异常项\n', 'utf8');

  // 5a. 超过 1 MB 的文件
  const hugeFile = path.join(ctx.memDir, 'projects', 'huge.md');
  fs.writeFileSync(hugeFile, Buffer.alloc(1024 * 1024 + 10, 0x61));
  const resHuge = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resHuge.ok, false);
  assert.equal(resHuge.code, 'FILE_TOO_LARGE');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
  fs.unlinkSync(hugeFile);

  // 5b. skills/ 以外的二进制文件
  const binMd = path.join(ctx.memDir, 'projects', 'binary.md');
  fs.writeFileSync(binMd, Buffer.from([0x00, 0x01, 0x02, 0xff]));
  const resBin = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resBin.ok, false);
  assert.equal(resBin.code, 'UNEXPECTED_BINARY');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
  fs.unlinkSync(binMd);

  // 5c. 嵌套 .git 目录
  const nestedGit = path.join(ctx.memDir, 'skills', 'sub-repo', '.git');
  fs.mkdirSync(nestedGit, { recursive: true });
  const resNested = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resNested.ok, false);
  assert.equal(resNested.code, 'NESTED_GIT');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
  fs.rmSync(path.join(ctx.memDir, 'skills'), { recursive: true, force: true });

  // 5d. 指向记忆库外部的软链接
  const outsideTarget = path.join(ctx.root, 'outside-secret-dir');
  fs.mkdirSync(outsideTarget, { recursive: true });
  fs.mkdirSync(path.join(ctx.memDir, 'skills'), { recursive: true });
  fs.symlinkSync(outsideTarget, path.join(ctx.memDir, 'skills', 'ext-link'), 'dir');

  const resSymlink = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(resSymlink.ok, false);
  assert.equal(resSymlink.code, 'EXTERNAL_SYMLINK');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
});

test('防误提交 6：一次删除超过 5 个文件时，不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t);

  // 删除 6 个已跟踪项目档案（总已跟踪文件 30 个，6/30 = 20% 未超比例，精确命中 > 5 个删除上限）
  for (let i = 1; i <= 6; i += 1) {
    fs.unlinkSync(path.join(ctx.memDir, 'projects', `proj-${i}.md`));
  }

  const res = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'TOO_MANY_DELETED');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
});

test('防误提交 7：远程仓库是公开的（GitHub API 返回 200）时，不产生任何提交和推送', async (t) => {
  const ctx = createInstalledEnv(t, {
    remoteOverrideUrl: 'https://github.com/org/public-memory.git',
  });

  fs.writeFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '# 绝不进入公开仓库的内容\n', 'utf8');

  const res = await runSync({
    home: ctx.home,
    env: ctx.env,
    kitPath: KIT_ROOT,
    httpGet: () => ({ statusCode: 200, headers: {} }),
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'PUBLIC_REPO');
  assert.equal(countCommits(ctx.memDir), ctx.initialMemCount);
  assert.equal(countCommits(ctx.bareRemote), ctx.initialBareCount);
});
