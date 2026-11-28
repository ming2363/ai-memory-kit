'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { runInit } = require('../cli/lib/init');

const KIT_ROOT = path.resolve(__dirname, '..');
const TEST_GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

function createMockStream() {
  let buf = '';
  return {
    write(chunk) {
      buf += String(chunk);
    },
    output() {
      return buf;
    },
  };
}

test('runInit 从 templates/ 生成完整记忆库骨架、执行 git init 并设置仓库级 user.name 和 user.email', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-init-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });

  const questions = [];
  const answers = ['林远舟', 'linyuanzhou@example.com'];
  const ask = (q) => {
    questions.push(q);
    return answers.shift() || '';
  };
  const stdout = createMockStream();

  const res = runInit({
    targetPath: '~/my-ai-memory',
    kitPath: KIT_ROOT,
    home,
    env: { ...TEST_GIT_ENV, AI_MEMORY_HOME: home },
    ask,
    stdout,
  });

  const expectedRoot = path.join(home, 'my-ai-memory');
  assert.equal(res.memoryRoot, expectedRoot);
  assert.match(res.repoId, /^[0-9a-f-]{36}$/);
  assert.equal(res.userName, '林远舟');
  assert.equal(res.userEmail, 'linyuanzhou@example.com');
  assert.equal(questions.length, 2);

  // 验证第 4.1 节要求的全部骨架文件与目录均已生成
  const expectedFiles = [
    '.ai-memory-repo',
    '.gitignore',
    'memory.config.json',
    'skills-external.json',
    'rules/shared.md',
    'rules/claude-code.md',
    'rules/codex.md',
    'rules/antigravity.md',
    'profile/identity.md',
    'profile/stack-and-tools.md',
    'projects/_index.md',
    'projects/_template.md',
  ];
  for (const rel of expectedFiles) {
    assert.equal(fs.existsSync(path.join(expectedRoot, rel)), true, `缺少骨架文件：${rel}`);
  }
  assert.equal(fs.existsSync(path.join(expectedRoot, 'skills')), true);

  // 验证配置文件与清单格式合法
  const memConfig = JSON.parse(fs.readFileSync(path.join(expectedRoot, 'memory.config.json'), 'utf8'));
  assert.deepEqual(memConfig.tools, ['claude-code', 'codex', 'antigravity']);
  assert.equal(memConfig.sync.intervalMinutes, 10);

  const extConfig = JSON.parse(fs.readFileSync(path.join(expectedRoot, 'skills-external.json'), 'utf8'));
  assert.deepEqual(extConfig, { skills: [], plugins: [] });

  // 验证项目模板包含第 4.2 节全部 6 个固定章节
  const projTpl = fs.readFileSync(path.join(expectedRoot, 'projects', '_template.md'), 'utf8');
  assert.ok(projTpl.includes('## 1. 目标与背景'));
  assert.ok(projTpl.includes('## 2. 架构'));
  assert.ok(projTpl.includes('## 3. 核心流程'));
  assert.ok(projTpl.includes('## 4. 关键决策'));
  assert.ok(projTpl.includes('## 5. 当前进展与下一步'));
  assert.ok(projTpl.includes('## 6. 代码在哪里'));

  // 验证 git 仓库已初始化、默认分支为 main、且仓库级 user.name / user.email 已写入
  const branch = execFileSync('git', ['symbolic-ref', '--short', 'HEAD'], {
    cwd: expectedRoot,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
  }).trim();
  assert.equal(branch, 'main');

  const gitName = execFileSync('git', ['config', '--local', 'user.name'], {
    cwd: expectedRoot,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
  }).trim();
  const gitEmail = execFileSync('git', ['config', '--local', 'user.email'], {
    cwd: expectedRoot,
    env: TEST_GIT_ENV,
    encoding: 'utf8',
  }).trim();
  assert.equal(gitName, '林远舟');
  assert.equal(gitEmail, 'linyuanzhou@example.com');

  // 验证输出包含仓库路径与远程仓库设置命令
  assert.ok(stdout.output().includes('已初始化记忆库'));
  assert.ok(stdout.output().includes('git remote add origin'));
});

test('runInit 在缺少路径或姓名邮箱为空时抛出中文错误，且所有 git 调用均设置 GIT_TERMINAL_PROMPT=0', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-init-err-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(home, { recursive: true });

  assert.throws(
    () => runInit({ targetPath: '', kitPath: KIT_ROOT, home, ask: () => 'a' }),
    /缺少记忆库路径参数/
  );

  assert.throws(
    () =>
      runInit({
        targetPath: path.join(root, 'empty-user'),
        kitPath: KIT_ROOT,
        home,
        ask: () => '   ',
        stdout: createMockStream(),
      }),
    /必须提供记忆库 git 提交姓名与邮箱/
  );

  if (process.platform !== 'win32') {
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const fakeBinDir = path.join(root, 'fake-bin');
    const promptLog = path.join(root, 'git-init-prompt.log');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const wrapperPath = path.join(fakeBinDir, 'git');
    fs.writeFileSync(
      wrapperPath,
      `#!/bin/sh\necho "\${GIT_TERMINAL_PROMPT:-UNSET}" >> "${promptLog}"\nexec "${realGit}" "$@"\n`,
      'utf8'
    );
    fs.chmodSync(wrapperPath, 0o755);

    const wrapEnv = {
      PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH}`,
      AI_MEMORY_HOME: home,
    };
    const answers = ['测试者', 'tester@example.com'];
    runInit({
      targetPath: path.join(root, 'wrapped-mem'),
      kitPath: KIT_ROOT,
      home,
      env: wrapEnv,
      ask: () => answers.shift(),
      stdout: createMockStream(),
    });

    const logged = fs.readFileSync(promptLog, 'utf8').trim().split('\n');
    assert.ok(logged.length >= 4);
    assert.ok(logged.every((v) => v === '0'));
  }
});
