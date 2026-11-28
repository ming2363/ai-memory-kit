'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { expandHome } = require('./home');
const { getEnabledAdapters } = require('./adapters');
const { readToolRules, listSkillDirs, loadMemoryRepo } = require('./memory');
const { buildBlock, isBlockModified, upsertBlock } = require('./block');
const { readLocalConfig, readState, writeState } = require('./state');
const { backupFile, backupOriginalFile } = require('./backup');
const { planToolSkillLinks, applyToolSkillLinks } = require('./links');
const { writeMemoryReadme } = require('./readme');

// 渲染所有启用工具的入口区块并同步 skills 链接
function runRender({
  home,
  env = process.env,
  kitPath,
  memoryPath,
  force = false,
  platform = process.platform,
}) {
  const local = readLocalConfig(home);
  const resolvedMemoryPath = memoryPath || (local && local.memoryPath);
  const resolvedKitPath = kitPath || (local && local.kitPath);

  if (!resolvedMemoryPath || !resolvedKitPath) {
    throw new Error('未找到本地安装配置，请先运行 install');
  }

  const memory = loadMemoryRepo(resolvedMemoryPath);
  const kitSkills = listSkillDirs(path.join(resolvedKitPath, 'skills'));
  const adapters = getEnabledAdapters(resolvedKitPath, memory.config.tools, { home, env });
  const state = readState(home);

  const importedResolved = new Set(
    (state.imported || []).map((entry) => path.resolve(expandHome(entry, home)))
  );
  const importedRaw = new Set(state.imported || []);

  const renderedTools = [];
  const skippedTools = [];
  const conflicts = [];
  const blockErrors = [];

  for (const adapter of adapters) {
    if (!fs.existsSync(adapter.toolDir)) {
      skippedTools.push({
        tool: adapter.id,
        toolDir: adapter.toolDir,
        reason: '工具目录不存在',
      });
      continue;
    }

    const { shared, toolSpecific } = readToolRules(memory.memoryRoot, adapter.id);
    const built = buildBlock({
      memoryRoot: memory.memoryRoot,
      sharedRules: shared,
      toolRules: toolSpecific,
    });

    const rulesFile = adapter.rulesFile;
    const fileExists = fs.existsSync(rulesFile);
    const existingContent = fileExists ? fs.readFileSync(rulesFile, 'utf8') : '';

    const isImportedPendingRewrite =
      (importedResolved.has(path.resolve(rulesFile)) || importedRaw.has(adapter.id)) &&
      !state.rewritten[rulesFile];

    let blockAction = 'unchanged';

    if (isImportedPendingRewrite) {
      if (fileExists) {
        const origBackup = backupOriginalFile(rulesFile, home);
        state.rewritten[rulesFile] = origBackup;
      } else {
        if (!state.createdFiles.includes(rulesFile)) {
          state.createdFiles.push(rulesFile);
        }
      }
      const upserted = upsertBlock(existingContent, built.block, {
        force: true,
        rewriteOnlyBlock: true,
      });
      fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
      fs.writeFileSync(rulesFile, upserted.content, 'utf8');
      blockAction = upserted.action;
      if (!state.managedFiles.includes(rulesFile)) {
        state.managedFiles.push(rulesFile);
      }
    } else if (!fileExists) {
      const upserted = upsertBlock('', built.block, { force });
      fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
      fs.writeFileSync(rulesFile, upserted.content, 'utf8');
      blockAction = upserted.action;
      if (!state.createdFiles.includes(rulesFile)) {
        state.createdFiles.push(rulesFile);
      }
      if (!state.managedFiles.includes(rulesFile)) {
        state.managedFiles.push(rulesFile);
      }
    } else if (isBlockModified(existingContent)) {
      const conflictBackup = backupFile(rulesFile, home);
      if (!force) {
        blockErrors.push({
          tool: adapter.id,
          rulesFile,
          backupPath: conflictBackup,
          message: `区块校验失败：${rulesFile} 入口区块已被手动修改，已备份至 ${conflictBackup}`,
        });
        continue;
      }
      const upserted = upsertBlock(existingContent, built.block, { force: true });
      if (upserted.changed) {
        fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
        fs.writeFileSync(rulesFile, upserted.content, 'utf8');
      }
      blockAction = upserted.action;
      if (!state.managedFiles.includes(rulesFile)) {
        state.managedFiles.push(rulesFile);
      }
    } else {
      if (!state.managedFiles.includes(rulesFile)) {
        backupFile(rulesFile, home);
        state.managedFiles.push(rulesFile);
      }
      const upserted = upsertBlock(existingContent, built.block, { force: false });
      if (upserted.changed) {
        fs.mkdirSync(path.dirname(rulesFile), { recursive: true });
        fs.writeFileSync(rulesFile, upserted.content, 'utf8');
      }
      blockAction = upserted.action;
    }

    const excludeNames =
      (memory.config.skills &&
        memory.config.skills.exclude &&
        memory.config.skills.exclude[adapter.id]) ||
      [];

    const desiredLinks = planToolSkillLinks({
      toolId: adapter.id,
      skillsDir: adapter.skillsDir,
      memorySkills: memory.skills,
      kitSkills,
      excludeNames,
    });

    const previousToolLinks = state.links.filter((item) => item.tool === adapter.id);
    const linkResult = applyToolSkillLinks({
      toolId: adapter.id,
      skillsDir: adapter.skillsDir,
      desiredLinks,
      previousToolLinks,
      platform,
    });

    state.links = [
      ...state.links.filter((item) => item.tool !== adapter.id),
      ...linkResult.activeLinks,
    ];
    if (linkResult.createdDir) {
      const createdDirs = Array.isArray(state.createdDirs) ? state.createdDirs : [];
      if (!createdDirs.some((d) => d.path === linkResult.createdDir.path)) {
        createdDirs.push(linkResult.createdDir);
      }
      state.createdDirs = createdDirs;
    }
    conflicts.push(...linkResult.conflicts);

    renderedTools.push({
      tool: adapter.id,
      rulesFile,
      blockAction,
      byteLength: built.byteLength,
      exceedsLimit: built.exceedsLimit,
      linkCount: linkResult.activeLinks.length,
    });
  }

  writeState(home, state);

  if (blockErrors.length > 0) {
    const err = new Error(blockErrors.map((e) => e.message).join('\n'));
    err.code = 'BLOCK_MODIFIED';
    err.errors = blockErrors;
    throw err;
  }

  const readme = writeMemoryReadme(memory.memoryRoot);

  return {
    renderedTools,
    skippedTools,
    conflicts,
    readme,
  };
}

module.exports = {
  runRender,
};
