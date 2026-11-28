'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  planToolSkillLinks,
  applyToolSkillLinks,
  removeRecordedLinks,
} = require('../cli/lib/links');

function makeSkill(rootDir, name, marker) {
  const dirPath = path.join(rootDir, name);
  fs.mkdirSync(dirPath, { recursive: true });
  fs.writeFileSync(path.join(dirPath, 'SKILL.md'), marker, 'utf8');
  return { name, dirPath };
}

test('planToolSkillLinks 在同名冲突时以记忆库为准，并按 excludeNames 过滤', () => {
  const planned = planToolSkillLinks({
    toolId: 'antigravity',
    skillsDir: '/tmp/home/.gemini/config/skills',
    memorySkills: [
      { name: 'shared-name', dirPath: '/tmp/mem/skills/shared-name' },
      { name: 'codex-only', dirPath: '/tmp/mem/skills/codex-only' },
    ],
    kitSkills: [
      { name: 'shared-name', dirPath: '/tmp/kit/skills/shared-name' },
      { name: 'memory-update', dirPath: '/tmp/kit/skills/memory-update' },
    ],
    excludeNames: ['codex-only'],
  });

  assert.deepEqual(planned, [
    {
      tool: 'antigravity',
      name: 'memory-update',
      linkPath: '/tmp/home/.gemini/config/skills/memory-update',
      targetPath: '/tmp/kit/skills/memory-update',
      source: 'kit',
    },
    {
      tool: 'antigravity',
      name: 'shared-name',
      linkPath: '/tmp/home/.gemini/config/skills/shared-name',
      targetPath: '/tmp/mem/skills/shared-name',
      source: 'memory',
    },
  ]);
});

test('applyToolSkillLinks 建立链接、跳过同名真实目录并记录冲突、替换同名旧软链接时记录并在卸载后恢复原目标', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-mem-links-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const memSkillsRoot = path.join(tmp, 'mem-skills');
  const kitSkillsRoot = path.join(tmp, 'kit-skills');
  const toolSkillsDir = path.join(tmp, 'home', '.claude', 'skills');
  const externalSkillTarget = path.join(tmp, 'external', 'third-party-skill');
  const legacySameNameTarget = path.join(tmp, 'legacy-workspace', 'kit-helper');

  const memOverlap = makeSkill(memSkillsRoot, 'overlap-skill', '来自记忆库');
  const memRealConflict = makeSkill(memSkillsRoot, 'real-dir-skill', '记忆库版本');
  const memRemovable = makeSkill(memSkillsRoot, 'temp-skill', '稍后移除');
  const kitOverlap = makeSkill(kitSkillsRoot, 'overlap-skill', '来自框架');
  const kitUnique = makeSkill(kitSkillsRoot, 'kit-helper', '框架独有');
  fs.mkdirSync(externalSkillTarget, { recursive: true });
  fs.writeFileSync(path.join(externalSkillTarget, 'SKILL.md'), '第三方外部链接', 'utf8');
  fs.mkdirSync(legacySameNameTarget, { recursive: true });
  fs.writeFileSync(path.join(legacySameNameTarget, 'SKILL.md'), '安装前同名旧软链接目标', 'utf8');

  fs.mkdirSync(toolSkillsDir, { recursive: true });

  // 预先放置一个同名真实目录（非符号链接）
  const realDirPath = path.join(toolSkillsDir, 'real-dir-skill');
  fs.mkdirSync(realDirPath, { recursive: true });
  fs.writeFileSync(path.join(realDirPath, 'SKILL.md'), '用户原有真实目录', 'utf8');

  // 预先放置一个不同名的外部自建软链接
  const externalLinkPath = path.join(toolSkillsDir, 'external-link');
  fs.symlinkSync(externalSkillTarget, externalLinkPath, 'dir');

  // 预先放置一个指向其他目录的同名旧软链接（kit-helper -> legacySameNameTarget）
  const sameNameOldLinkPath = path.join(toolSkillsDir, 'kit-helper');
  fs.symlinkSync(legacySameNameTarget, sameNameOldLinkPath, 'dir');

  const desired1 = planToolSkillLinks({
    toolId: 'claude-code',
    skillsDir: toolSkillsDir,
    memorySkills: [memOverlap, memRealConflict, memRemovable],
    kitSkills: [kitOverlap, kitUnique],
  });

  const res1 = applyToolSkillLinks({
    toolId: 'claude-code',
    skillsDir: toolSkillsDir,
    desiredLinks: desired1,
    previousToolLinks: [],
  });

  // 同名真实目录不覆盖且记录在 conflicts 中
  assert.equal(res1.conflicts.length, 1);
  assert.equal(res1.conflicts[0].name, 'real-dir-skill');
  assert.equal(fs.readFileSync(path.join(realDirPath, 'SKILL.md'), 'utf8'), '用户原有真实目录');

  // 同名 skill 指向记忆库版本
  const overlapLinkPath = path.join(toolSkillsDir, 'overlap-skill');
  assert.equal(fs.lstatSync(overlapLinkPath).isSymbolicLink(), true);
  assert.equal(fs.readFileSync(path.join(overlapLinkPath, 'SKILL.md'), 'utf8'), '来自记忆库');

  // 同名旧软链接被替换指向框架版本，并在 activeLinks 中记录 previousTarget
  assert.equal(fs.readFileSync(path.join(sameNameOldLinkPath, 'SKILL.md'), 'utf8'), '框架独有');
  const kitHelperRecord1 = res1.activeLinks.find((item) => item.name === 'kit-helper');
  assert.equal(kitHelperRecord1.previousTarget, path.resolve(legacySameNameTarget));

  // 第二次同步：排除 temp-skill，验证旧受管链接被清理、previousTarget 持续保留、外部链接不受影响
  const desired2 = planToolSkillLinks({
    toolId: 'claude-code',
    skillsDir: toolSkillsDir,
    memorySkills: [memOverlap, memRealConflict],
    kitSkills: [kitOverlap, kitUnique],
  });
  const res2 = applyToolSkillLinks({
    toolId: 'claude-code',
    skillsDir: toolSkillsDir,
    desiredLinks: desired2,
    previousToolLinks: res1.activeLinks,
  });
  assert.deepEqual(res2.removedLinks, [path.join(toolSkillsDir, 'temp-skill')]);
  assert.equal(fs.lstatSync(path.join(toolSkillsDir, 'temp-skill'), { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(externalLinkPath).isSymbolicLink(), true);
  const kitHelperRecord2 = res2.activeLinks.find((item) => item.name === 'kit-helper');
  assert.equal(kitHelperRecord2.previousTarget, path.resolve(legacySameNameTarget));

  // 卸载清理：删除受管链接后，恢复含 previousTarget 的同名旧软链接，保留真实目录与外部自建链接
  const uninstallRes = removeRecordedLinks(res2.activeLinks);
  assert.equal(uninstallRes.removed.length, 2);
  assert.deepEqual(uninstallRes.restored, [sameNameOldLinkPath]);
  assert.equal(fs.existsSync(realDirPath), true);
  assert.equal(fs.lstatSync(externalLinkPath).isSymbolicLink(), true);
  assert.equal(fs.lstatSync(overlapLinkPath, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.lstatSync(sameNameOldLinkPath).isSymbolicLink(), true);
  assert.equal(
    path.resolve(path.dirname(sameNameOldLinkPath), fs.readlinkSync(sameNameOldLinkPath)),
    path.resolve(legacySameNameTarget)
  );
  assert.equal(
    fs.readFileSync(path.join(sameNameOldLinkPath, 'SKILL.md'), 'utf8'),
    '安装前同名旧软链接目标'
  );
});
