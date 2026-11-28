'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  findMissingExternalItems,
  installExternalSkills,
} = require('../cli/lib/external-skills');
const { runCli } = require('../cli/index');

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

test('installExternalSkills 列出本机未安装的第三方 skill 与插件，逐个询问后通过注入替身执行安装命令', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-ext-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const memDir = path.join(root, 'my-ai-memory');
  fs.mkdirSync(path.join(home, '.claude', 'skills', 'already-installed-skill'), { recursive: true });
  fs.mkdirSync(path.join(home, '.codex', 'skills'), { recursive: true });
  fs.mkdirSync(memDir, { recursive: true });

  fs.writeFileSync(
    path.join(memDir, 'skills-external.json'),
    JSON.stringify(
      {
        skills: [
          {
            name: 'already-installed-skill',
            source: 'https://example.com/already',
            install: 'echo install-already',
            tools: ['claude-code'],
          },
          {
            name: 'officecli',
            source: 'https://example.com/officecli',
            install: 'npm i -g @example/officecli',
            tools: ['claude-code', 'codex'],
          },
          {
            name: 'fireworks-tech-graph',
            source: 'https://example.com/fireworks',
            install: 'npx skills add fireworks-tech-graph',
            tools: ['codex'],
          },
        ],
        plugins: [
          {
            name: 'superpowers',
            tool: 'claude-code',
            install: 'claude plugin install superpowers',
          },
        ],
      },
      null,
      2
    ),
    'utf8'
  );

  const missing = findMissingExternalItems({
    memoryRoot: memDir,
    kitPath: KIT_ROOT,
    home,
    env: { AI_MEMORY_HOME: home },
  });

  // already-installed-skill 已在 claude-code 下存在，不应出现在未安装列表中
  assert.deepEqual(
    missing.missingSkills.map((s) => s.name),
    ['officecli', 'fireworks-tech-graph']
  );
  assert.deepEqual(
    missing.missingPlugins.map((p) => p.name),
    ['superpowers']
  );

  // 注入问答与命令执行替身：确认安装 officecli 和 superpowers，跳过 fireworks-tech-graph
  const executedCommands = [];
  const execCommand = (cmd, opts) => {
    executedCommands.push({ cmd, cwd: opts.cwd });
  };

  const ask = (q) => {
    if (q.includes('officecli')) {
      return 'y';
    }
    if (q.includes('fireworks-tech-graph')) {
      return 'n';
    }
    if (q.includes('superpowers')) {
      return 'yes';
    }
    return 'n';
  };

  const stdout = createMockStream();
  const res = installExternalSkills({
    memoryRoot: memDir,
    kitPath: KIT_ROOT,
    home,
    env: { AI_MEMORY_HOME: home },
    ask,
    execCommand,
    stdout,
  });

  assert.deepEqual(res.installedSkills, ['officecli']);
  assert.deepEqual(res.skippedSkills, ['fireworks-tech-graph']);
  assert.deepEqual(res.installedPlugins, ['superpowers']);
  assert.deepEqual(res.skippedPlugins, []);
  assert.deepEqual(
    executedCommands.map((e) => e.cmd),
    ['npm i -g @example/officecli', 'claude plugin install superpowers']
  );
  assert.ok(stdout.output().includes('已安装第三方 skill：officecli'));
  assert.ok(stdout.output().includes('已安装插件：superpowers'));
});

test('CLI 端到端串联：ai-memory init -> ai-memory import -> ai-memory install 触发 installExternalSkills', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-cli-flow-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const memDir = path.join(root, 'my-ai-memory');
  const bareRemote = path.join(root, 'remote.git');
  const cleanEnv = { PATH: process.env.PATH, AI_MEMORY_HOME: home, GIT_TERMINAL_PROMPT: '0' };

  // 1. 通过 CLI 执行 init
  const initAnswers = ['林远舟', 'lin@example.com'];
  const outInit = createMockStream();
  const errInit = createMockStream();
  const codeInit = runCli(['init', memDir], {
    env: cleanEnv,
    stdout: outInit,
    stderr: errInit,
    kitPath: KIT_ROOT,
    ask: () => initAnswers.shift(),
  });
  assert.equal(codeInit, 0, errInit.output());

  // 2. 准备本机工具目录与待导入内容
  const claudeDir = path.join(home, '.claude');
  const codexSkillsDir = path.join(home, '.codex', 'skills');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(codexSkillsDir, { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'CLAUDE.md'), '# 原有 Claude 规则\n', 'utf8');

  const extSourceDir = path.join(root, 'ext-source', 'tdd-helper');
  fs.mkdirSync(extSourceDir, { recursive: true });
  fs.writeFileSync(path.join(extSourceDir, 'SKILL.md'), '# TDD Helper\n', 'utf8');
  fs.symlinkSync(extSourceDir, path.join(codexSkillsDir, 'tdd-helper'), 'dir');

  // 3. 通过 CLI 执行 import，将 tdd-helper 归类为第三方 skill
  const outImport = createMockStream();
  const errImport = createMockStream();
  const codeImport = runCli(['import', memDir], {
    env: cleanEnv,
    stdout: outImport,
    stderr: errImport,
    kitPath: KIT_ROOT,
    ask: (q) => {
      if (q.includes('请选择归属')) return '2';
      if (q.includes('来源地址')) return 'https://example.com/tdd-helper';
      if (q.includes('安装命令')) return 'npx skills install tdd-helper';
      return '';
    },
  });
  assert.equal(codeImport, 0, errImport.output());

  // 模拟换到新电脑（移除刚才本机 codex 下的 tdd-helper 软链接），并关联本地裸远程仓库以执行 install
  fs.unlinkSync(path.join(codexSkillsDir, 'tdd-helper'));
  execFileSync('git', ['init', '--bare', bareRemote], { env: TEST_GIT_ENV, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: memDir, env: TEST_GIT_ENV, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', '首次建档提交'], {
    cwd: memDir,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });
  execFileSync('git', ['remote', 'add', 'origin', bareRemote], {
    cwd: memDir,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });
  execFileSync('git', ['push', '-u', 'origin', 'main'], {
    cwd: memDir,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });

  // 4. 通过 CLI 执行 install，验证第 4 步 installExternalSkills 被调用
  const executedInstallCmds = [];
  const outInstall = createMockStream();
  const errInstall = createMockStream();
  const codeInstall = runCli(['install', memDir], {
    env: cleanEnv,
    stdout: outInstall,
    stderr: errInstall,
    kitPath: KIT_ROOT,
    ask: (q) => (q.includes('tdd-helper') ? 'y' : 'n'),
    execCommand: (cmd) => executedInstallCmds.push(cmd),
  });

  assert.equal(codeInstall, 0, errInstall.output());
  assert.deepEqual(executedInstallCmds, ['npx skills install tdd-helper']);
  assert.ok(outInstall.output().includes('已安装第三方 skill：tdd-helper'));
});
