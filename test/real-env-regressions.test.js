'use strict';

// 真实 macOS 环境审查发现问题的回归测试
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runInstall } = require('../cli/lib/install');
const { runUninstall } = require('../cli/lib/uninstall');
const { runImport } = require('../cli/lib/import');
const { runSync, truncateLaunchdLogIfNeeded, LAUNCHD_LOG_MAX_BYTES } = require('../cli/lib/sync');
const { inspectOutgoingCommits, buildSafeGitEnv } = require('../cli/lib/sync-guards');
const { createBoundedRunner } = require('../cli/lib/sync');
const {
  buildLaunchdPlist,
  resolveStableNodePath,
  getLaunchdLogPath,
} = require('../cli/lib/launchd');
const { loadAdapters } = require('../cli/lib/adapters');
const { ensureCodexWritableRoot } = require('../cli/lib/permissions');
const { readState } = require('../cli/lib/state');
const { writeMemoryReadme } = require('../cli/lib/readme');

const KIT_ROOT = path.resolve(__dirname, '..');
const TEST_GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  AI_MEMORY_DISABLE_GITLEAKS: '1',
};
delete TEST_GIT_ENV.CODEX_HOME;

function git(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function countCommits(repoPath, ref = '--all') {
  return Number.parseInt(git(['rev-list', ref, '--count'], repoPath), 10);
}

function makeRoot(t, prefix) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

// 搭建记忆库 + 远端裸仓库；install 默认执行，可用 setupHome 预置工具目录
function createEnv(t, { tools = ['claude-code'], setupHome, install = true, beforeCommit } = {}) {
  const root = makeRoot(t, 'ai-mem-regress-');
  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  if (setupHome) {
    setupHome(home);
  }
  const bareRemote = path.join(root, 'remote.git');
  git(['init', '--bare', bareRemote], root);

  const memDir = path.join(root, 'my-ai-memory');
  for (const sub of ['rules', 'profile', 'projects']) {
    fs.mkdirSync(path.join(memDir, sub), { recursive: true });
  }
  git(['init'], memDir);
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'], memDir);
  git(['config', '--local', 'user.name', '记忆用户'], memDir);
  git(['config', '--local', 'user.email', 'mem@private.local'], memDir);
  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), 'regress-id-001\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({ tools, sync: { intervalMinutes: 10 }, skills: { exclude: {} } }),
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, '.gitignore'), '.obsidian/\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '默认中文回复。\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 身份\n', 'utf8');
  for (let i = 1; i <= 10; i += 1) {
    fs.writeFileSync(path.join(memDir, 'projects', `p-${i}.md`), `# 项目 ${i}\n`, 'utf8');
  }
  if (beforeCommit) {
    beforeCommit({ memDir, home });
  }
  writeMemoryReadme(memDir);
  git(['add', '.'], memDir);
  git(['commit', '-m', 'init'], memDir);
  git(['remote', 'add', 'origin', bareRemote], memDir);
  git(['push', '-u', 'origin', 'main'], memDir);

  const env = { ...TEST_GIT_ENV, AI_MEMORY_HOME: home };
  if (install) {
    runInstall({ memoryRoot: memDir, kitPath: KIT_ROOT, home, env, platform: 'darwin', stdout: null });
  }
  return { root, home, env, bareRemote, memDir };
}

// 模拟另一台电脑向远端推送一个提交
function pushFromOtherMachine(ctx) {
  const other = path.join(ctx.root, 'other');
  git(['clone', ctx.bareRemote, other], ctx.root);
  fs.writeFileSync(path.join(other, 'projects', 'remote.md'), '# 远端新增\n', 'utf8');
  git(['add', '.'], other);
  git(['-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-m', 'remote'], other);
  git(['push', 'origin', 'main'], other);
}

test('问题 1：暂存区已有白名单外文件时阻断本轮同步并通知，不提交、不推送、不取消暂存', async (t) => {
  const ctx = createEnv(t);
  const memBefore = countCommits(ctx.memDir);
  const remoteBefore = countCommits(ctx.bareRemote);

  fs.writeFileSync(path.join(ctx.memDir, 'notes.txt'), 'private notes\n', 'utf8');
  git(['add', 'notes.txt'], ctx.memDir);
  fs.appendFileSync(path.join(ctx.memDir, 'rules', 'shared.md'), '- 新规则\n', 'utf8');

  const notes = [];
  const res = await runSync({
    home: ctx.home,
    env: ctx.env,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notes.push(args.join(' ')),
  });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'STAGED_UNWHITELISTED');
  assert.match(res.message, /notes\.txt/);
  assert.equal(countCommits(ctx.memDir), memBefore);
  assert.equal(countCommits(ctx.bareRemote), remoteBefore);
  assert.equal(git(['diff', '--cached', '--name-only'], ctx.memDir), 'notes.txt');
  assert.equal(notes.length, 1);
});

test('问题 11：sync 提交不运行用户钩子、不做 GPG 签名，且只提交本轮白名单文件', async (t) => {
  const ctx = createEnv(t);
  const hookPath = path.join(ctx.memDir, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hookPath, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  git(['config', '--local', 'commit.gpgsign', 'true'], ctx.memDir);
  git(['config', '--local', 'gpg.program', '/nonexistent/gpg'], ctx.memDir);

  fs.appendFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '工程师。\n', 'utf8');
  const res = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT, platform: 'linux' });
  assert.equal(res.ok, true, res.message);
  assert.equal(res.pushed, true);
  assert.equal(
    git(['show', '--name-only', '--format=', 'HEAD'], ctx.memDir),
    'README.md\nprofile/identity.md'
  );
});

test('问题 2：非本工具产生的本地提交含白名单外文件或密钥时阻断推送、保留本地提交并通知', async (t) => {
  const ctx = createEnv(t);
  const remoteBefore = countCommits(ctx.bareRemote);

  // 2a. 手动提交白名单外文件
  fs.writeFileSync(path.join(ctx.memDir, 'dump.log'), 'debug dump\n', 'utf8');
  git(['add', '-f', 'dump.log'], ctx.memDir);
  git(['commit', '-m', 'ai commit'], ctx.memDir);
  const localAfterManual = countCommits(ctx.memDir);

  const notes = [];
  const runner = (args) => notes.push(args.join(' '));
  const resA = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT, platform: 'darwin', osascriptRunner: runner });
  assert.equal(resA.ok, false);
  assert.equal(resA.code, 'OUTGOING_UNWHITELISTED');
  assert.match(resA.message, /dump\.log/);
  assert.equal(countCommits(ctx.bareRemote), remoteBefore);
  assert.equal(countCommits(ctx.memDir), localAfterManual);
  assert.equal(notes.length, 1);

  // 2b. 撤掉该提交后，手动提交含密钥的白名单文件
  git(['reset', '--hard', 'HEAD~1'], ctx.memDir);
  fs.writeFileSync(
    path.join(ctx.memDir, 'rules', 'tokens.md'),
    'token=ghp_abcdefghijklmnopqrstuvwxyz0123456789\n',
    'utf8'
  );
  git(['add', 'rules/tokens.md'], ctx.memDir);
  git(['commit', '-m', 'ai commit secret'], ctx.memDir);
  const resB = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT, platform: 'linux' });
  assert.equal(resB.ok, false);
  assert.equal(resB.code, 'OUTGOING_SECRET_DETECTED');
  assert.match(resB.message, /rules\/tokens\.md:1/);
  assert.equal(countCommits(ctx.bareRemote), remoteBefore);
});

test('问题 2：待推送提交中的外部软链接、超大文件、嵌套仓库均被推送前检查拦下', async (t) => {
  const ctx = createEnv(t, { install: false });
  const baseSha = git(['rev-parse', 'HEAD'], ctx.memDir);
  const gitEnv = buildSafeGitEnv(ctx.memDir, ctx.env);
  const bounded = createBoundedRunner();
  t.after(() => bounded.dispose());
  const inspect = () =>
    inspectOutgoingCommits({ memoryPath: ctx.memDir, gitEnv, runGit: bounded.runGit, remoteSha: baseSha, env: ctx.env });

  fs.mkdirSync(path.join(ctx.memDir, 'skills'), { recursive: true });
  fs.symlinkSync('../../outside', path.join(ctx.memDir, 'skills', 'ext'));
  git(['add', 'skills/ext'], ctx.memDir);
  git(['commit', '-m', 'link'], ctx.memDir);
  assert.equal((await inspect()).code, 'OUTGOING_EXTERNAL_SYMLINK');

  git(['reset', '--hard', baseSha], ctx.memDir);
  fs.writeFileSync(path.join(ctx.memDir, 'projects', 'huge.md'), Buffer.alloc(1024 * 1024 + 1, 0x61));
  git(['add', 'projects/huge.md'], ctx.memDir);
  git(['commit', '-m', 'huge'], ctx.memDir);
  assert.equal((await inspect()).code, 'OUTGOING_FILE_TOO_LARGE');

  git(['reset', '--hard', baseSha], ctx.memDir);
  git(['update-index', '--add', '--cacheinfo', `160000,${baseSha},skills/sub-repo`], ctx.memDir);
  git(['commit', '-m', 'gitlink'], ctx.memDir);
  assert.equal((await inspect()).code, 'OUTGOING_NESTED_GIT');

  git(['reset', '--hard', baseSha], ctx.memDir);
  fs.writeFileSync(path.join(ctx.memDir, 'projects', 'ok.md'), '# 正常\n', 'utf8');
  git(['add', 'projects/ok.md'], ctx.memDir);
  git(['commit', '-m', 'ok'], ctx.memDir);
  const ok = await inspect();
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.files, ['projects/ok.md']);
});

test('问题 3：工作区有未提交改动导致 pull 失败时报 error 并通知，不归为 offline', async (t) => {
  const ctx = createEnv(t, {
    beforeCommit: ({ memDir }) => fs.writeFileSync(path.join(memDir, 'notes.txt'), 'v1\n', 'utf8'),
  });
  pushFromOtherMachine(ctx);
  fs.appendFileSync(path.join(ctx.memDir, 'notes.txt'), 'v2\n', 'utf8');

  const notes = [];
  const res = await runSync({
    home: ctx.home,
    env: ctx.env,
    kitPath: KIT_ROOT,
    platform: 'darwin',
    osascriptRunner: (args) => notes.push(args.join(' ')),
  });
  assert.equal(res.ok, false);
  assert.equal(res.status, 'error');
  assert.equal(res.code, 'DIRTY_WORKTREE');
  assert.equal(res.message, '工作区有未提交的改动，无法拉取');
  assert.equal(readState(ctx.home).sync.lastSyncStatus, 'error');
  assert.equal(notes.length, 1);
});

test('问题 4：launchd 使用 PATH 中未解析的稳定 node 路径，日志写入 launchd.log，sync 时超过 1 MB 截断', (t) => {
  const root = makeRoot(t, 'ai-mem-node-');
  const binDir = path.join(root, 'bin');
  fs.mkdirSync(binDir);
  fs.symlinkSync(process.execPath, path.join(binDir, 'node'));
  const emptyDir = path.join(root, 'empty');
  fs.mkdirSync(emptyDir);

  const env = { PATH: `${emptyDir}${path.delimiter}${binDir}` };
  assert.equal(resolveStableNodePath({ env }), path.join(binDir, 'node'));
  assert.equal(resolveStableNodePath({ env: { PATH: emptyDir } }), process.execPath);

  const home = path.join(root, 'home');
  const xml = buildLaunchdPlist({ kitPath: KIT_ROOT, home, env });
  const logPath = getLaunchdLogPath(home);
  assert.ok(xml.includes(`<string>${path.join(binDir, 'node')}</string>`));
  assert.ok(xml.includes(`<key>StandardOutPath</key>\n  <string>${logPath}</string>`));
  assert.ok(xml.includes(`<key>StandardErrorPath</key>\n  <string>${logPath}</string>`));

  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.writeFileSync(logPath, 'small\n');
  assert.equal(truncateLaunchdLogIfNeeded(home), false);
  assert.equal(fs.statSync(logPath).size, 6);
  fs.writeFileSync(logPath, Buffer.alloc(LAUNCHD_LOG_MAX_BYTES + 1, 0x61));
  assert.equal(truncateLaunchdLogIfNeeded(home), true);
  assert.equal(fs.statSync(logPath).size, 0);
});

test('问题 5：设置 CODEX_HOME 时写入 plist 环境变量，Codex skills 目录跟随 CODEX_HOME', (t) => {
  const root = makeRoot(t, 'ai-mem-codexhome-');
  const home = path.join(root, 'home');
  const codexHome = path.join(root, 'cx');

  const withCodex = buildLaunchdPlist({ kitPath: KIT_ROOT, home, env: { PATH: '/usr/bin', CODEX_HOME: codexHome } });
  assert.ok(withCodex.includes(`<key>CODEX_HOME</key>\n    <string>${codexHome}</string>`));
  const withoutCodex = buildLaunchdPlist({ kitPath: KIT_ROOT, home, env: { PATH: '/usr/bin' } });
  assert.equal(withoutCodex.includes('CODEX_HOME'), false);

  const codexWith = loadAdapters(KIT_ROOT, { home, env: { CODEX_HOME: codexHome } }).get('codex');
  assert.equal(codexWith.skillsDir, path.join(codexHome, 'skills'));
  assert.equal(codexWith.rulesFile, path.join(codexHome, 'AGENTS.md'));
  const codexDefault = loadAdapters(KIT_ROOT, { home, env: {} }).get('codex');
  assert.equal(codexDefault.skillsDir, path.join(home, '.codex', 'skills'));
});

test('问题 6：config.toml 已用内联表或点号键定义 sandbox_workspace_write 时拒绝修改并提示文件路径', (t) => {
  const root = makeRoot(t, 'ai-mem-toml-');
  const tomlPath = path.join(root, 'config.toml');
  for (const src of [
    'sandbox_workspace_write = { network_access = true }\n',
    'model = "x"\nsandbox_workspace_write.network_access = true\n',
    '"sandbox_workspace_write".network_access = true\n',
  ]) {
    fs.writeFileSync(tomlPath, src, 'utf8');
    assert.throws(
      () => ensureCodexWritableRoot(tomlPath, '/m', { home: root }),
      (err) => err.message.includes(tomlPath) && err.message.includes('writable_roots')
    );
    assert.equal(fs.readFileSync(tomlPath, 'utf8'), src);
  }

  // 其他表内的同名点号键属于不同的键路径，仍可正常追加
  const nested = '[profiles.dev]\nsandbox_workspace_write.network_access = true\n';
  fs.writeFileSync(tomlPath, nested, 'utf8');
  const res = ensureCodexWritableRoot(tomlPath, '/m', { home: root });
  assert.equal(res.changed, true);
  assert.ok(fs.readFileSync(tomlPath, 'utf8').endsWith('[sandbox_workspace_write]\nwritable_roots = ["/m"]\n'));
});

test('问题 7：uninstall 恢复已导入文件的备份时，把安装后在区块外新增的内容追加回去', (t) => {
  const ctx = createEnv(t, {
    install: false,
    setupHome: (home) => fs.writeFileSync(path.join(home, '.claude', 'CLAUDE.md'), '# 我的原始规则\n', 'utf8'),
  });
  runImport({ memoryRoot: ctx.memDir, kitPath: KIT_ROOT, home: ctx.home, env: ctx.env, ask: () => '3', stdout: null });
  git(['add', '.'], ctx.memDir);
  git(['commit', '-m', 'import'], ctx.memDir);
  git(['push', 'origin', 'main'], ctx.memDir);
  runInstall({ memoryRoot: ctx.memDir, kitPath: KIT_ROOT, home: ctx.home, env: ctx.env, platform: 'darwin', stdout: null });

  const claudeMd = path.join(ctx.home, '.claude', 'CLAUDE.md');
  assert.ok(fs.readFileSync(claudeMd, 'utf8').startsWith('<!-- ai-memory-kit:begin'));
  fs.appendFileSync(claudeMd, '- 安装后追加的偏好\n', 'utf8');

  runUninstall({ home: ctx.home, platform: 'darwin', env: ctx.env });
  assert.equal(fs.readFileSync(claudeMd, 'utf8'), '# 我的原始规则\n\n- 安装后追加的偏好\n');
});

test('问题 8：被忽略目录中指向外部的软链接不阻断同步', async (t) => {
  const ctx = createEnv(t);
  const outside = path.join(ctx.root, 'outside');
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(ctx.memDir, '.obsidian'));
  fs.symlinkSync(outside, path.join(ctx.memDir, '.obsidian', 'link'));
  fs.appendFileSync(path.join(ctx.memDir, 'profile', 'identity.md'), '新内容\n', 'utf8');

  const res = await runSync({ home: ctx.home, env: ctx.env, kitPath: KIT_ROOT, platform: 'linux' });
  assert.equal(res.ok, true, res.message);
  assert.deepEqual(res.committedFiles, ['README.md', 'profile/identity.md']);
});

test('问题 9：配置文件解析失败时报错带文件路径，且不改动任何文件、不写 local.json', (t) => {
  // 9a. settings.json 含注释
  const ctxA = createEnv(t, {
    install: false,
    setupHome: (home) =>
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{\n  // 注释\n  "theme": "dark",\n}\n', 'utf8'),
  });
  const settingsPath = path.join(ctxA.home, '.claude', 'settings.json');
  assert.throws(
    () => runInstall({ memoryRoot: ctxA.memDir, kitPath: KIT_ROOT, home: ctxA.home, env: ctxA.env, platform: 'darwin', stdout: null }),
    (err) => err.message.includes(settingsPath)
  );
  assert.equal(fs.existsSync(path.join(ctxA.home, '.config', 'ai-memory-kit', 'local.json')), false);

  // 9b. Claude 配置合法、Codex 配置无法自动修改：两者都不改动，且回滚后不留下区块文件
  const settingsText = '{"theme":"dark"}\n';
  const tomlText = 'sandbox_workspace_write = { network_access = true }\n';
  const ctxB = createEnv(t, {
    tools: ['claude-code', 'codex'],
    install: false,
    setupHome: (home) => {
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), settingsText, 'utf8');
      fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
      fs.writeFileSync(path.join(home, '.codex', 'config.toml'), tomlText, 'utf8');
    },
  });
  const tomlPath = path.join(ctxB.home, '.codex', 'config.toml');
  assert.throws(
    () => runInstall({ memoryRoot: ctxB.memDir, kitPath: KIT_ROOT, home: ctxB.home, env: ctxB.env, platform: 'darwin', stdout: null }),
    (err) => err.message.includes(tomlPath)
  );
  assert.equal(fs.readFileSync(path.join(ctxB.home, '.claude', 'settings.json'), 'utf8'), settingsText);
  assert.equal(fs.readFileSync(tomlPath, 'utf8'), tomlText);
  assert.equal(fs.existsSync(path.join(ctxB.home, '.claude', 'CLAUDE.md')), false);
  assert.equal(fs.existsSync(path.join(ctxB.home, '.config', 'ai-memory-kit', 'local.json')), false);
});

test('问题 9：首次 install 在渲染阶段失败时回滚已写入的权限、区块与链接', (t) => {
  const ctx = createEnv(t, {
    install: false,
    setupHome: (home) => {
      fs.writeFileSync(path.join(home, '.claude', 'settings.json'), '{"theme":"dark"}\n', 'utf8');
      // 区块被手改（哈希不符），首次 install 渲染时抛 BLOCK_MODIFIED
      fs.writeFileSync(
        path.join(home, '.claude', 'CLAUDE.md'),
        `# 原文\n\n<!-- ai-memory-kit:begin hash=${'0'.repeat(64)} -->\n手改\n<!-- ai-memory-kit:end -->\n`,
        'utf8'
      );
    },
  });
  assert.throws(
    () => runInstall({ memoryRoot: ctx.memDir, kitPath: KIT_ROOT, home: ctx.home, env: ctx.env, platform: 'darwin', stdout: null }),
    /已回滚本次改动/
  );
  const settings = JSON.parse(fs.readFileSync(path.join(ctx.home, '.claude', 'settings.json'), 'utf8'));
  assert.equal(settings.permissions, undefined);
  assert.equal(fs.existsSync(path.join(ctx.home, '.config', 'ai-memory-kit', 'local.json')), false);
  assert.deepEqual(readState(ctx.home).permissions, []);
});

test('问题 10：install 新建的 skills 目录在 uninstall 时若为空则删除，已存在的目录保留', (t) => {
  const ctx = createEnv(t, {
    tools: ['claude-code', 'antigravity'],
    install: false,
    setupHome: (home) => {
      fs.mkdirSync(path.join(home, '.gemini', 'config', 'skills'), { recursive: true });
    },
  });
  runInstall({ memoryRoot: ctx.memDir, kitPath: KIT_ROOT, home: ctx.home, env: ctx.env, platform: 'darwin', stdout: null });
  const claudeSkills = path.join(ctx.home, '.claude', 'skills');
  const geminiSkills = path.join(ctx.home, '.gemini', 'config', 'skills');
  assert.ok(fs.readdirSync(claudeSkills).length > 0);

  runUninstall({ home: ctx.home, platform: 'darwin', env: ctx.env });
  assert.equal(fs.existsSync(claudeSkills), false);
  assert.equal(fs.existsSync(path.join(ctx.home, '.claude')), true);
  assert.equal(fs.existsSync(geminiSkills), true);
});
