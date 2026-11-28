'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readLocalConfig, readState, writeState } = require('../cli/lib/state');
const {
  MAX_BACKUPS_PER_FILE,
  getBackupsDir,
  getOriginalBackupsDir,
  listBackupsForFile,
} = require('../cli/lib/backup');
const { hasClaudeDirPermission, hasCodexWritableRoot } = require('../cli/lib/permissions');
const { runCli } = require('../cli/index');

const KIT_ROOT = path.resolve(__dirname, '..');
const CLI_BIN = path.join(KIT_ROOT, 'cli', 'index.js');
const TEST_GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };

function runGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    env: TEST_GIT_ENV,
    stdio: 'ignore',
  });
}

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

function initGitMemoryRepo(rootDir) {
  const bareRemote = path.join(rootDir, 'remote-bare.git');
  const memDir = path.join(rootDir, 'my-ai-memory');

  runGit(['init', '--bare', bareRemote]);
  fs.mkdirSync(memDir, { recursive: true });
  runGit(['init'], memDir);
  runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], memDir);
  runGit(['config', '--local', 'user.name', '测试用户'], memDir);
  runGit(['config', '--local', 'user.email', 'test@example.com'], memDir);

  fs.mkdirSync(path.join(memDir, 'rules'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'profile'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'skills', 'my-writer'), { recursive: true });
  fs.mkdirSync(path.join(memDir, 'skills', 'conflict-skill'), { recursive: true });

  fs.writeFileSync(path.join(memDir, '.ai-memory-repo'), 'mem-repo-uuid-999\n', 'utf8');
  fs.writeFileSync(
    path.join(memDir, 'memory.config.json'),
    JSON.stringify({
      tools: ['claude-code', 'codex', 'antigravity'],
      sync: { intervalMinutes: 10 },
      skills: { exclude: {} },
      author: { name: '配置作者', email: 'config-author@example.com' },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(memDir, 'rules', 'shared.md'), '统一使用中文回复。', 'utf8');
  fs.writeFileSync(path.join(memDir, 'rules', 'codex.md'), '禁止自动 git commit。', 'utf8');
  fs.writeFileSync(path.join(memDir, 'profile', 'identity.md'), '# 我是谁\nJava 架构师。\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'skills', 'my-writer', 'SKILL.md'), '# My Writer\n', 'utf8');
  fs.writeFileSync(path.join(memDir, 'skills', 'conflict-skill', 'SKILL.md'), '# 记忆库版本\n', 'utf8');

  runGit(['add', '.'], memDir);
  runGit(['commit', '-m', '初始化测试记忆库'], memDir);
  runGit(['remote', 'add', 'origin', bareRemote], memDir);
  runGit(['push', '-u', 'origin', 'main'], memDir);

  return { bareRemote, memDir };
}

test('install 写入 local.json、配置 Claude/Codex 目录写权限、处理普通/已导入/新建文件与冲突，uninstall 完整恢复安装前状态', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-e2e-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const { bareRemote, memDir } = initGitMemoryRepo(root);
  const cleanEnv = { PATH: process.env.PATH, AI_MEMORY_HOME: home };

  const claudeFile = path.join(home, '.claude', 'CLAUDE.md');
  const claudeSettings = path.join(home, '.claude', 'settings.json');
  const claudeSkillsDir = path.join(home, '.claude', 'skills');
  const codexFile = path.join(home, '.codex', 'AGENTS.md');
  const codexToml = path.join(home, '.codex', 'config.toml');
  const geminiDir = path.join(home, '.gemini');
  const geminiFile = path.join(geminiDir, 'GEMINI.md');

  fs.mkdirSync(claudeSkillsDir, { recursive: true });
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });
  fs.mkdirSync(geminiDir, { recursive: true });

  const originalClaudeContent = '# Claude 原有个人说明\n保留这段内容。\n';
  const originalClaudeSettings = '{\n  "model": "opus"\n}\n';
  const originalCodexContent = '# Codex 旧全局说明（已被 import 导入 rules）\n不应重复出现。\n';
  const originalCodexToml = 'model = "gpt-5-codex"\n';
  fs.writeFileSync(claudeFile, originalClaudeContent, 'utf8');
  fs.writeFileSync(claudeSettings, originalClaudeSettings, 'utf8');
  fs.writeFileSync(codexFile, originalCodexContent, 'utf8');
  fs.writeFileSync(codexToml, originalCodexToml, 'utf8');

  // 真实目录冲突与外部自建软链接
  const conflictRealDir = path.join(claudeSkillsDir, 'conflict-skill');
  fs.mkdirSync(conflictRealDir, { recursive: true });
  fs.writeFileSync(path.join(conflictRealDir, 'SKILL.md'), '本地真实目录内容', 'utf8');

  const externalTarget = path.join(root, 'external-skill');
  fs.mkdirSync(externalTarget, { recursive: true });
  fs.writeFileSync(path.join(externalTarget, 'SKILL.md'), '外部技能', 'utf8');
  const externalLink = path.join(claudeSkillsDir, 'keep-me-link');
  fs.symlinkSync(externalTarget, externalLink, 'dir');

  // 在 state.json 预置 imported 字段
  const preState = readState(home);
  preState.imported = [codexFile];
  writeState(home, preState);

  // 执行 install
  const outInstall = createMockStream();
  const errInstall = createMockStream();
  const codeInstall = runCli(['install', memDir], {
    env: cleanEnv,
    stdout: outInstall,
    stderr: errInstall,
    kitPath: KIT_ROOT,
  });

  assert.equal(codeInstall, 0, errInstall.output());
  assert.ok(outInstall.output().includes('链接冲突：claude-code/conflict-skill'));
  assert.ok(outInstall.output().includes('[正常]'));

  const localCfg = readLocalConfig(home);
  assert.equal(localCfg.memoryPath, fs.realpathSync(memDir));
  assert.equal(localCfg.kitPath, fs.realpathSync(KIT_ROOT));
  assert.equal(localCfg.remoteUrl, bareRemote);
  assert.ok(localCfg.normalizedRemote.endsWith('remote-bare'));
  assert.equal(localCfg.branch, 'main');
  assert.equal(localCfg.repoId, 'mem-repo-uuid-999');

  // 验证 Claude settings.json 与 Codex config.toml 均已写入记忆库目录写权限
  assert.equal(hasClaudeDirPermission(claudeSettings, localCfg.memoryPath), true);
  assert.equal(hasCodexWritableRoot(codexToml, localCfg.memoryPath), true);
  assert.equal(readState(home).permissions.length, 2);

  // 验证三份全局文件状态
  assert.ok(fs.readFileSync(claudeFile, 'utf8').startsWith(originalClaudeContent));
  assert.ok(!fs.readFileSync(codexFile, 'utf8').includes('Codex 旧全局说明'));
  assert.ok(fs.readFileSync(codexFile, 'utf8').startsWith('<!-- ai-memory-kit:begin'));
  assert.equal(fs.existsSync(geminiFile), true);
  assert.equal(fs.lstatSync(path.join(claudeSkillsDir, 'my-writer')).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(conflictRealDir, 'SKILL.md'), 'utf8'), '本地真实目录内容');

  // 验证 CLI render 与 --force
  const tamperedClaude = fs.readFileSync(claudeFile, 'utf8').replace('统一使用中文回复。', '手动改动');
  fs.writeFileSync(claudeFile, tamperedClaude, 'utf8');

  const outRenderFail = createMockStream();
  const errRenderFail = createMockStream();
  assert.equal(
    runCli(['render'], { env: cleanEnv, stdout: outRenderFail, stderr: errRenderFail, kitPath: KIT_ROOT }),
    1
  );
  assert.match(errRenderFail.output(), /入口区块已被手动修改/);

  const outRenderForce = createMockStream();
  const errRenderForce = createMockStream();
  assert.equal(
    runCli(['render', '--force'], {
      env: cleanEnv,
      stdout: outRenderForce,
      stderr: errRenderForce,
      kitPath: KIT_ROOT,
    }),
    0
  );

  // 通过真实 Node 子进程执行 uninstall，验证端到端 CLI 可执行性
  const uninstallStdout = execFileSync(process.execPath, [CLI_BIN, 'uninstall'], {
    env: cleanEnv,
    encoding: 'utf8',
  });
  assert.match(uninstallStdout, /已卸载/);

  // 验证三个全局规则文件与两个权限配置文件全部恢复到安装前状态
  assert.equal(fs.readFileSync(claudeFile, 'utf8'), originalClaudeContent);
  assert.equal(fs.readFileSync(claudeSettings, 'utf8'), originalClaudeSettings);
  assert.equal(fs.readFileSync(codexFile, 'utf8'), originalCodexContent);
  assert.equal(fs.readFileSync(codexToml, 'utf8'), originalCodexToml);
  assert.equal(fs.existsSync(geminiFile), false);

  // 验证只删除了 state 记录中的链接，真实目录与外部链接完好无损
  assert.equal(fs.lstatSync(path.join(claudeSkillsDir, 'my-writer'), { throwIfNoEntry: false }), undefined);
  assert.equal(fs.existsSync(conflictRealDir), true);
  assert.equal(fs.lstatSync(externalLink).isSymbolicLink(), true);

  // 验证记忆库和备份文件未被删除
  assert.equal(fs.existsSync(memDir), true);
  assert.ok(fs.readdirSync(getBackupsDir(home)).length > 0);
});

test('新克隆仓库缺少仓库级 user.name/email 时 install 自动从 memory.config.json 写入，且 --author-* 可覆盖', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-clone-author-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const { bareRemote } = initGitMemoryRepo(root);

  const clonedDir = path.join(root, 'cloned-memory');
  runGit(['clone', bareRemote, clonedDir], root);

  const cleanEnv = { PATH: process.env.PATH, AI_MEMORY_HOME: home };

  // 1. 新克隆仓库无本地身份，install 自动从 memory.config.json 的 author 写入
  assert.equal(
    runCli(['install', clonedDir], {
      env: cleanEnv,
      stdout: createMockStream(),
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
    }),
    0
  );
  assert.equal(
    execFileSync('git', ['config', '--local', '--get', 'user.name'], {
      cwd: clonedDir,
      env: TEST_GIT_ENV,
      encoding: 'utf8',
    }).trim(),
    '配置作者'
  );
  assert.equal(
    execFileSync('git', ['config', '--local', '--get', 'user.email'], {
      cwd: clonedDir,
      env: TEST_GIT_ENV,
      encoding: 'utf8',
    }).trim(),
    'config-author@example.com'
  );

  // 2. 传入 --author-name / --author-email 可显式覆盖
  assert.equal(
    runCli(
      ['install', clonedDir, '--author-name', '覆盖姓名', '--author-email', 'override@example.com'],
      {
        env: cleanEnv,
        stdout: createMockStream(),
        stderr: createMockStream(),
        kitPath: KIT_ROOT,
      }
    ),
    0
  );
  assert.equal(
    execFileSync('git', ['config', '--local', '--get', 'user.name'], {
      cwd: clonedDir,
      env: TEST_GIT_ENV,
      encoding: 'utf8',
    }).trim(),
    '覆盖姓名'
  );
  assert.equal(
    execFileSync('git', ['config', '--local', '--get', 'user.email'], {
      cwd: clonedDir,
      env: TEST_GIT_ENV,
      encoding: 'utf8',
    }).trim(),
    'override@example.com'
  );
});

test('预先存在指向其他目录的同名软链接时，install 替换并记录 previousTarget，uninstall 恢复指向原目录', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-prev-link-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const { memDir } = initGitMemoryRepo(root);
  const cleanEnv = { PATH: process.env.PATH, AI_MEMORY_HOME: home };

  const claudeSkillsDir = path.join(home, '.claude', 'skills');
  fs.mkdirSync(claudeSkillsDir, { recursive: true });

  const otherWriterDir = path.join(root, 'other-skills', 'my-writer');
  fs.mkdirSync(otherWriterDir, { recursive: true });
  fs.writeFileSync(path.join(otherWriterDir, 'SKILL.md'), '# 原其他目录中的 Writer\n', 'utf8');
  const writerLinkPath = path.join(claudeSkillsDir, 'my-writer');
  fs.symlinkSync(otherWriterDir, writerLinkPath, 'dir');

  const codeInstall = runCli(['install', memDir], {
    env: cleanEnv,
    stdout: createMockStream(),
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
  });
  assert.equal(codeInstall, 0);
  assert.equal(fs.readFileSync(path.join(writerLinkPath, 'SKILL.md'), 'utf8'), '# My Writer\n');

  const stateAfterInstall = readState(home);
  const recordedLink = stateAfterInstall.links.find(
    (item) => item.tool === 'claude-code' && item.name === 'my-writer'
  );
  assert.ok(recordedLink);
  assert.equal(recordedLink.previousTarget, path.resolve(otherWriterDir));

  const codeUninstall = runCli(['uninstall'], {
    env: cleanEnv,
    stdout: createMockStream(),
    stderr: createMockStream(),
    kitPath: KIT_ROOT,
  });
  assert.equal(codeUninstall, 0);
  assert.equal(fs.lstatSync(writerLinkPath).isSymbolicLink(), true);
  assert.equal(
    path.resolve(path.dirname(writerLinkPath), fs.readlinkSync(writerLinkPath)),
    path.resolve(otherWriterDir)
  );
  assert.equal(
    fs.readFileSync(path.join(writerLinkPath, 'SKILL.md'), 'utf8'),
    '# 原其他目录中的 Writer\n'
  );
});

test('已导入文件在连续触发 11 次以上普通备份轮转后，uninstall 仍能从 backups/original/ 恢复导入前原文', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-orig-restore-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const { memDir } = initGitMemoryRepo(root);
  const cleanEnv = { PATH: process.env.PATH, AI_MEMORY_HOME: home };

  const codexFile = path.join(home, '.codex', 'AGENTS.md');
  fs.mkdirSync(path.dirname(codexFile), { recursive: true });
  const originalImportedText = '# 导入前的原始 AGENTS.md 全文\n严禁自动提交推送。\n';
  fs.writeFileSync(codexFile, originalImportedText, 'utf8');

  const preState = readState(home);
  preState.imported = [codexFile];
  writeState(home, preState);

  assert.equal(
    runCli(['install', memDir], {
      env: cleanEnv,
      stdout: createMockStream(),
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
    }),
    0
  );
  const stateAfterInstall = readState(home);
  assert.equal(path.dirname(stateAfterInstall.rewritten[codexFile]), getOriginalBackupsDir(home));

  // 连续触发 12 次不同内容的普通备份（超过每个文件 10 份普通备份的轮转上限）
  for (let i = 1; i <= 12; i += 1) {
    const current = fs.readFileSync(codexFile, 'utf8');
    const modified = current.replace('统一使用中文回复。', `第 ${i} 次手动改动区块`);
    fs.writeFileSync(codexFile, modified, 'utf8');

    const codeForce = runCli(['render', '--force'], {
      env: cleanEnv,
      stdout: createMockStream(),
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
    });
    assert.equal(codeForce, 0);
  }

  assert.equal(listBackupsForFile(codexFile, home).length, MAX_BACKUPS_PER_FILE);
  assert.equal(fs.existsSync(stateAfterInstall.rewritten[codexFile]), true);

  assert.equal(
    runCli(['uninstall'], {
      env: cleanEnv,
      stdout: createMockStream(),
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
    }),
    0
  );
  assert.equal(fs.readFileSync(codexFile, 'utf8'), originalImportedText);
});

test('install 检查无提交报错、远程无对应分支报错、Node 版本过低与远程不可达，且所有 git 调用携带 GIT_TERMINAL_PROMPT=0 与 LC_ALL=C', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-err-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const { memDir } = initGitMemoryRepo(root);
  const cleanEnv = { PATH: process.env.PATH, AI_MEMORY_HOME: home };

  // 1. 核验 install 与 doctor 的每一次 git 调用都设置了 GIT_TERMINAL_PROMPT=0 和 LC_ALL=C（覆盖宿主机的 zh_CN.UTF-8）
  if (process.platform !== 'win32') {
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    const fakeBinDir = path.join(root, 'fake-bin');
    const promptLog = path.join(root, 'git-prompt-env.log');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const wrapperPath = path.join(fakeBinDir, 'git');
    fs.writeFileSync(
      wrapperPath,
      `#!/bin/sh\necho "\${GIT_TERMINAL_PROMPT:-UNSET}:\${LC_ALL:-UNSET}" >> "${promptLog}"\nexec "${realGit}" "$@"\n`,
      'utf8'
    );
    fs.chmodSync(wrapperPath, 0o755);

    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    const wrapEnv = {
      PATH: `${fakeBinDir}${path.delimiter}${process.env.PATH}`,
      AI_MEMORY_HOME: home,
      LC_ALL: 'zh_CN.UTF-8',
    };
    const codeWrap = runCli(['install', memDir], {
      env: wrapEnv,
      stdout: createMockStream(),
      stderr: createMockStream(),
      kitPath: KIT_ROOT,
    });
    assert.equal(codeWrap, 0);

    const loggedPrompts = fs.readFileSync(promptLog, 'utf8').trim().split('\n');
    assert.ok(loggedPrompts.length >= 6);
    assert.ok(loggedPrompts.every((val) => val === '0:C'));
  }

  // 2. 记忆库尚无任何提交记录时报错提示先完成首次提交和推送
  const uncommittedMem = path.join(root, 'uncommitted-mem');
  const emptyBare = path.join(root, 'empty-bare.git');
  runGit(['init', '--bare', emptyBare]);
  fs.mkdirSync(uncommittedMem, { recursive: true });
  runGit(['init'], uncommittedMem);
  runGit(['symbolic-ref', 'HEAD', 'refs/heads/main'], uncommittedMem);
  runGit(['remote', 'add', 'origin', emptyBare], uncommittedMem);
  fs.writeFileSync(path.join(uncommittedMem, '.ai-memory-repo'), 'id-no-commit\n', 'utf8');
  fs.writeFileSync(
    path.join(uncommittedMem, 'memory.config.json'),
    JSON.stringify({ tools: ['claude-code'] }),
    'utf8'
  );

  const errNoCommit = createMockStream();
  assert.equal(
    runCli(['install', uncommittedMem], {
      env: cleanEnv,
      stdout: createMockStream(),
      stderr: errNoCommit,
      kitPath: KIT_ROOT,
    }),
    1
  );
  assert.match(errNoCommit.output(), /记忆库尚无提交记录.*首次提交/);

  // 3. 本地已有提交，但尚未推送到远程仓库（远程无 main 分支）时报错
  runGit(['config', '--local', 'user.name', '测试'], uncommittedMem);
  runGit(['config', '--local', 'user.email', 'test@example.com'], uncommittedMem);
  runGit(['add', '.'], uncommittedMem);
  runGit(['commit', '-m', '本地提交未推送'], uncommittedMem);

  const errNoRemoteBranch = createMockStream();
  assert.equal(
    runCli(['install', uncommittedMem], {
      env: cleanEnv,
      stdout: createMockStream(),
      stderr: errNoRemoteBranch,
      kitPath: KIT_ROOT,
    }),
    1
  );
  assert.match(errNoRemoteBranch.output(), /远程仓库尚无分支 main.*首次提交/);

  // 4. Node 版本低于 18
  const errLowNode = createMockStream();
  const codeLowNode = runCli(['install', memDir], {
    env: cleanEnv,
    stdout: createMockStream(),
    stderr: errLowNode,
    kitPath: KIT_ROOT,
    nodeVersion: '16.20.2',
  });
  assert.equal(codeLowNode, 1);
  assert.match(errLowNode.output(), /需要 Node 18 及以上版本/);

  // 5. 远程仓库不可达
  runGit(['remote', 'set-url', 'origin', path.join(root, 'missing-remote.git')], memDir);
  const errBadRemote = createMockStream();
  const codeBadRemote = runCli(['install', memDir], {
    env: cleanEnv,
    stdout: createMockStream(),
    stderr: errBadRemote,
    kitPath: KIT_ROOT,
  });
  assert.equal(codeBadRemote, 1);
  assert.match(errBadRemote.output(), /无法访问记忆库远程仓库/);
});
