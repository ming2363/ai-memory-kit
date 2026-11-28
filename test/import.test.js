'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { readState } = require('../cli/lib/state');
const { runInit } = require('../cli/lib/init');
const { runImport } = require('../cli/lib/import');

const KIT_ROOT = path.resolve(__dirname, '..');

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

test('runImport 导入已有全局规则文件、按真实路径对软链接去重、分类处理自研与第三方 skill、列出失效链接且不修改任何原文件', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-import-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const memDir = path.join(root, 'my-ai-memory');
  const workspaceSkills = path.join(home, 'Documents', 'workspace', 'skills');
  fs.mkdirSync(workspaceSkills, { recursive: true });

  // 1. 先初始化空白记忆库
  const initAnswers = ['林远舟', 'lin@example.com'];
  runInit({
    targetPath: memDir,
    kitPath: KIT_ROOT,
    home,
    env: { ...process.env, AI_MEMORY_HOME: home, GIT_TERMINAL_PROMPT: '0' },
    ask: () => initAnswers.shift(),
    stdout: createMockStream(),
  });

  // 2. 准备三个工具的现有全局规则文件（Claude 和 Codex 存在，Antigravity 的 GEMINI.md 不存在）
  const claudeRulesPath = path.join(home, '.claude', 'CLAUDE.md');
  const codexRulesPath = path.join(home, '.codex', 'AGENTS.md');
  const claudeSkillsDir = path.join(home, '.claude', 'skills');
  const codexSkillsDir = path.join(home, '.codex', 'skills');
  const agySkillsDir = path.join(home, '.gemini', 'config', 'skills');

  fs.mkdirSync(claudeSkillsDir, { recursive: true });
  fs.mkdirSync(codexSkillsDir, { recursive: true });
  fs.mkdirSync(agySkillsDir, { recursive: true });

  const claudeOriginalText = '# Claude 全局规则\n默认使用中文回复。\n';
  const codexOriginalText = '# Codex 全局规则\n禁止未经授权执行 git commit。\n';
  fs.writeFileSync(claudeRulesPath, claudeOriginalText, 'utf8');
  fs.writeFileSync(codexRulesPath, codexOriginalText, 'utf8');

  // 3. 准备 skills：
  // (a) workspace 中的自研 skill：java-conventions，同时通过软链接挂在 Claude 和 Codex 下（测试按真实路径去重）
  const sharedSelfSkillDir = path.join(workspaceSkills, 'java-conventions');
  fs.mkdirSync(sharedSelfSkillDir, { recursive: true });
  fs.writeFileSync(path.join(sharedSelfSkillDir, 'SKILL.md'), '# Java 编码规范\n', 'utf8');
  fs.symlinkSync(sharedSelfSkillDir, path.join(claudeSkillsDir, 'java-conventions'), 'dir');
  fs.symlinkSync(sharedSelfSkillDir, path.join(codexSkillsDir, 'java-conventions'), 'dir');

  // (b) Codex 目录下的自研真实目录：git-commit-push
  const codexSelfDir = path.join(codexSkillsDir, 'git-commit-push');
  fs.mkdirSync(codexSelfDir, { recursive: true });
  fs.writeFileSync(path.join(codexSelfDir, 'SKILL.md'), '# Git 提交并推送\n', 'utf8');

  // (c) Codex 与 Claude 下的第三方 skill：officecli
  const thirdPartyRealDir = path.join(root, 'opt-skills', 'officecli');
  fs.mkdirSync(thirdPartyRealDir, { recursive: true });
  fs.writeFileSync(path.join(thirdPartyRealDir, 'SKILL.md'), '# OfficeCLI\n', 'utf8');
  fs.symlinkSync(thirdPartyRealDir, path.join(claudeSkillsDir, 'officecli'), 'dir');
  fs.symlinkSync(thirdPartyRealDir, path.join(codexSkillsDir, 'officecli'), 'dir');

  // (d) 指向不存在目录的失效软链接：skip-maven-cli-validation
  const missingTarget = path.join(workspaceSkills, 'skip-maven-cli-validation');
  const brokenLinkPath = path.join(claudeSkillsDir, 'skip-maven-cli-validation');
  fs.symlinkSync(missingTarget, brokenLinkPath, 'dir');

  // (e) 没有 SKILL.md 的目录（如 Claude 桌面端自管的 synced/）不应被当作 skill 询问
  fs.mkdirSync(path.join(claudeSkillsDir, 'synced', 'bucket-a'), { recursive: true });

  // 4. 构造注入式问答函数：验证每个去重后的真实路径只被询问一次归属
  const askedSkillQuestions = [];
  const ask = (question) => {
    if (question.includes('请选择归属')) {
      askedSkillQuestions.push(question);
      if (question.includes('java-conventions')) {
        return '1'; // 自研
      }
      if (question.includes('git-commit-push')) {
        return '1'; // 自研
      }
      if (question.includes('officecli')) {
        return '2'; // 第三方
      }
    }
    if (question.includes('来源地址') && question.includes('officecli')) {
      return 'https://github.com/example/officecli';
    }
    if (question.includes('安装命令') && question.includes('officecli')) {
      return 'npm install -g @example/officecli';
    }
    return '';
  };

  const stdout = createMockStream();
  const importRes = runImport({
    memoryRoot: memDir,
    kitPath: KIT_ROOT,
    home,
    env: { AI_MEMORY_HOME: home },
    ask,
    stdout,
  });

  // 5. 验证软链接去重：3 个真实 skill（其中 2 个跨工具软链接）总共只询问了 3 次归属
  assert.equal(askedSkillQuestions.length, 3);

  // 6. 验证全局规则已复制到 rules/<工具>.md
  assert.equal(importRes.importedRules.length, 2);
  assert.equal(
    fs.readFileSync(path.join(memDir, 'rules', 'claude-code.md'), 'utf8'),
    claudeOriginalText
  );
  assert.equal(
    fs.readFileSync(path.join(memDir, 'rules', 'codex.md'), 'utf8'),
    codexOriginalText
  );

  // 7. 验证 state.json 的 imported 字段写入了已导入全局文件的绝对路径
  const state = readState(home);
  assert.deepEqual(state.imported.sort(), [claudeRulesPath, codexRulesPath].sort());

  // 8. 验证自研 skill 已拷入记忆库 skills/，第三方 skill 已记入 skills-external.json
  assert.equal(
    fs.readFileSync(path.join(memDir, 'skills', 'java-conventions', 'SKILL.md'), 'utf8'),
    '# Java 编码规范\n'
  );
  assert.equal(
    fs.readFileSync(path.join(memDir, 'skills', 'git-commit-push', 'SKILL.md'), 'utf8'),
    '# Git 提交并推送\n'
  );
  assert.equal(fs.existsSync(path.join(memDir, 'skills', 'officecli')), false);

  const externalManifest = JSON.parse(
    fs.readFileSync(path.join(memDir, 'skills-external.json'), 'utf8')
  );
  assert.deepEqual(externalManifest.skills, [
    {
      name: 'officecli',
      source: 'https://github.com/example/officecli',
      install: 'npm install -g @example/officecli',
      tools: ['claude-code', 'codex'],
    },
  ]);

  // 9. 验证失效链接已被检出并在输出中列出
  assert.equal(importRes.brokenLinks.length, 1);
  assert.equal(importRes.brokenLinks[0].name, 'skip-maven-cli-validation');
  assert.equal(importRes.brokenLinks[0].tool, 'claude-code');
  assert.ok(stdout.output().includes('失效链接：claude-code/skip-maven-cli-validation'));

  // 10. 验证所有原文件、原目录、原软链接（包括失效软链接）均保持原样，未被修改或删除
  assert.equal(fs.readFileSync(claudeRulesPath, 'utf8'), claudeOriginalText);
  assert.equal(fs.readFileSync(codexRulesPath, 'utf8'), codexOriginalText);
  assert.equal(fs.existsSync(path.join( home, '.gemini', 'GEMINI.md')), false);
  assert.equal(fs.readFileSync(path.join(sharedSelfSkillDir, 'SKILL.md'), 'utf8'), '# Java 编码规范\n');
  assert.equal(fs.readFileSync(path.join(codexSelfDir, 'SKILL.md'), 'utf8'), '# Git 提交并推送\n');
  assert.equal(fs.lstatSync(path.join(claudeSkillsDir, 'java-conventions')).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(brokenLinkPath).isSymbolicLink(), true);
});

test('init 把提交者身份写入 memory.config.json；import 将同名但真实路径不同的 skill 归并为一次询问并按选择保留其中一份', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-import-dup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const home = path.join(root, 'home');
  const memDir = path.join(root, 'my-ai-memory');
  const initAnswers = ['林远舟', 'lin@example.com'];
  runInit({
    targetPath: memDir,
    kitPath: KIT_ROOT,
    home,
    env: { ...process.env, AI_MEMORY_HOME: home, GIT_TERMINAL_PROMPT: '0' },
    ask: () => initAnswers.shift(),
    stdout: createMockStream(),
  });

  const config = JSON.parse(fs.readFileSync(path.join(memDir, 'memory.config.json'), 'utf8'));
  assert.deepEqual(config.author, { name: '林远舟', email: 'lin@example.com' });

  // Claude 与 Codex 下各有一个名为 think-tank 的真实目录，内容不同
  const claudeDir = path.join(home, '.claude', 'skills', 'think-tank');
  const codexDir = path.join(home, '.codex', 'skills', 'think-tank');
  fs.mkdirSync(claudeDir, { recursive: true });
  fs.mkdirSync(codexDir, { recursive: true });
  fs.writeFileSync(path.join(claudeDir, 'SKILL.md'), '# 智囊团（Claude 版）\n', 'utf8');
  fs.writeFileSync(path.join(codexDir, 'SKILL.md'), '# 智囊团（Codex 版）\n', 'utf8');

  const prompts = [];
  const answers = ['1', '2'];
  const res = runImport({
    memoryRoot: memDir,
    kitPath: KIT_ROOT,
    home,
    env: { ...process.env, AI_MEMORY_HOME: home, GIT_TERMINAL_PROMPT: '0' },
    ask: (question) => {
      prompts.push(question);
      return answers.shift();
    },
    stdout: createMockStream(),
  });

  const belongPrompts = prompts.filter((q) => q.includes('请选择归属'));
  assert.equal(belongPrompts.length, 1);
  assert.ok(belongPrompts[0].includes(claudeDir) && belongPrompts[0].includes(codexDir));
  assert.equal(prompts.filter((q) => q.includes('请选择保留哪一份')).length, 1);
  assert.equal(res.selfSkills.length, 1);

  const kept = fs.readFileSync(path.join(memDir, 'skills', 'think-tank', 'SKILL.md'), 'utf8');
  const secondPath = belongPrompts[0].indexOf(codexDir) > belongPrompts[0].indexOf(claudeDir) ? codexDir : claudeDir;
  assert.equal(kept, fs.readFileSync(path.join(secondPath, 'SKILL.md'), 'utf8'));
  assert.equal(fs.existsSync(claudeDir), true);
  assert.equal(fs.existsSync(codexDir), true);
});
