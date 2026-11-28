'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  MAX_SINGLE_FILE_BYTES,
  MAX_ADDED_OR_MODIFIED,
  MAX_DELETED,
  MAX_DELETED_RATIO,
  isWhitelistedPath,
  buildSafeGitEnv,
  verifyLocalGitIdentity,
  inspectWorkspaceChanges,
} = require('../cli/lib/sync-guards');

const TEST_GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

function gitSync(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function runGitLocal(args, { cwd, env } = {}) {
  const res = spawnSync('git', args, {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    status: typeof res.status === 'number' ? res.status : 1,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
  };
}

test('isWhitelistedPath 精确匹配第 7.5 节全部白名单路径并拒绝非白名单路径', () => {
  const allowed = [
    'rules/shared.md',
    'rules/sub/extra.md',
    'profile/identity.md',
    'projects/_index.md',
    'projects/team/service-a.md',
    'skills/my-skill/SKILL.md',
    'skills/my-skill/assets/icon.png',
    'memory.config.json',
    'skills-external.json',
    '.ai-memory-repo',
    '.gitignore',
    'README.md',
  ];
  for (const p of allowed) {
    assert.equal(isWhitelistedPath(p), true, `应允许白名单路径：${p}`);
  }

  const denied = [
    'notes.txt',
    '.env',
    'rules/not-markdown.txt',
    'profile/avatar.png',
    'projects/dump.sql',
    'scripts/deploy.sh',
    '../outside.md',
  ];
  for (const p of denied) {
    assert.equal(isWhitelistedPath(p), false, `应拒绝非白名单路径：${p}`);
  }

  assert.equal(MAX_SINGLE_FILE_BYTES, 1024 * 1024);
  assert.equal(MAX_ADDED_OR_MODIFIED, 50);
  assert.equal(MAX_DELETED, 5);
  assert.equal(MAX_DELETED_RATIO, 0.2);
});

test('inspectWorkspaceChanges 检查非 skills 二进制文件、50 新增修改、20% 删除比例护栏与 --allow-large', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-guards-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const memDir = path.join(root, 'mem');
  fs.mkdirSync(path.join(memDir, 'projects'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'skills', 'bin-skill'), { recursive: true });
  gitSync(['init'], memDir);
  gitSync(['symbolic-ref', 'HEAD', 'refs/heads/main'], memDir);
  gitSync(['config', 'user.name', '测试'], memDir);
  gitSync(['config', 'user.email', 'test@local'], memDir);

  // 初始化 10 个已跟踪文件
  for (let i = 1; i <= 10; i += 1) {
    fs.writeFileSync(path.join(memDir, 'projects', `p${i}.md`), `# P${i}\n`, 'utf8');
  }
  gitSync(['add', '.'], memDir);
  gitSync(['commit', '-m', 'init 10 files'], memDir);

  const gitEnv = buildSafeGitEnv(memDir, { ...TEST_GIT_ENV, LC_ALL: 'zh_CN.UTF-8' });
  assert.equal(gitEnv.GIT_TERMINAL_PROMPT, '0');
  assert.equal(gitEnv.LC_ALL, 'C');

  // 0. 存在白名单以外文件时，不阻断白名单内文件检查，单独记录在 unwhitelistedFiles 中
  fs.writeFileSync(path.join(memDir, 'stray-note.txt'), 'unwhitelisted note\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'projects', 'p1.md'), '# P1 updated\n', 'utf8');
  const withUnwhitelisted = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(withUnwhitelisted.ok, true);
  assert.deepEqual(withUnwhitelisted.unwhitelistedFiles, ['stray-note.txt']);
  assert.deepEqual(withUnwhitelisted.allChangedFiles, ['projects/p1.md']);
  fs.unlinkSync(path.join(memDir, 'stray-note.txt'));
  gitSync(['checkout', '--', '.'], memDir);

  // 1. skills/ 内含小于 1 MB 的二进制文件允许通过；projects/*.md 为二进制则阻断
  fs.writeFileSync(path.join(memDir, 'skills', 'bin-skill', 'icon.bin'), Buffer.from([0x89, 0x50, 0x00, 0x01]));
  const okSkillBin = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(okSkillBin.ok, true);

  fs.writeFileSync(path.join(memDir, 'projects', 'bad.md'), Buffer.from([0x41, 0x00, 0x42]));
  const badBin = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(badBin.ok, false);
  assert.equal(badBin.code, 'UNEXPECTED_BINARY');
  fs.unlinkSync(path.join(memDir, 'projects', 'bad.md'));
  fs.rmSync(path.join(memDir, 'skills'), { recursive: true, force: true });

  // 2. 删除 3 个文件（<= 5 个，但 3 / 10 = 30% > 20%）：触发 20% 比例护栏，--allow-large 可放行
  fs.unlinkSync(path.join(memDir, 'projects', 'p1.md'));
  fs.unlinkSync(path.join(memDir, 'projects', 'p2.md'));
  fs.unlinkSync(path.join(memDir, 'projects', 'p3.md'));

  const blockedRatio = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    allowLarge: false,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(blockedRatio.ok, false);
  assert.equal(blockedRatio.code, 'TOO_HIGH_DELETE_RATIO');

  const allowedRatio = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    allowLarge: true,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(allowedRatio.ok, true);

  // 恢复删除并写入 51 个新文件：触发 > 50 新增修改护栏，--allow-large 可放行
  gitSync(['checkout', '--', '.'], memDir);
  for (let i = 1; i <= 51; i += 1) {
    fs.writeFileSync(path.join(memDir, 'projects', `extra-${i}.md`), `# Extra ${i}\n`, 'utf8');
  }

  const blocked51 = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    allowLarge: false,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(blocked51.ok, false);
  assert.equal(blocked51.code, 'TOO_MANY_MODIFIED');

  const allowed51 = await inspectWorkspaceChanges({
    memoryPath: memDir,
    gitEnv,
    allowLarge: true,
    env: { ...TEST_GIT_ENV, AI_MEMORY_DISABLE_GITLEAKS: '1' },
    runGit: runGitLocal,
  });
  assert.equal(allowed51.ok, true);
});

test('verifyLocalGitIdentity 强制要求仓库级 user.name 与 user.email，不沿用全局 git 配置', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-author-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fakeHome = path.join(root, 'home');
  const memDir = path.join(root, 'mem');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.mkdirSync(memDir, { recursive: true });

  // 在 fakeHome 的全局 .gitconfig 中写入公司邮箱，但不在 memDir 仓库级设置
  fs.writeFileSync(
    path.join(fakeHome, '.gitconfig'),
    '[user]\n\tname = Global Corp User\n\temail = corp@company.com\n',
    'utf8'
  );
  gitSync(['init'], memDir);

  const gitEnv = buildSafeGitEnv(memDir, { ...TEST_GIT_ENV, HOME: fakeHome });

  const missingLocal = await verifyLocalGitIdentity({
    memoryPath: memDir,
    gitEnv,
    runGit: runGitLocal,
  });
  assert.equal(missingLocal.ok, false);
  assert.equal(missingLocal.code, 'MISSING_LOCAL_AUTHOR');

  // 写入仓库级配置后核验通过
  gitSync(['config', '--local', 'user.name', '个人记忆身份'], memDir);
  gitSync(['config', '--local', 'user.email', 'personal@noreply.local'], memDir);

  const validLocal = await verifyLocalGitIdentity({
    memoryPath: memDir,
    gitEnv,
    runGit: runGitLocal,
  });
  assert.equal(validLocal.ok, true);
  assert.equal(validLocal.userName, '个人记忆身份');
  assert.equal(validLocal.userEmail, 'personal@noreply.local');
});
