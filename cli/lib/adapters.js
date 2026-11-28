'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { expandHome } = require('./home');

// 解析适配器中的路径模板，支持 $CODEX_HOME 与 ~/ 展开
function resolveAdapterPath(rawPath, { home, env = process.env }) {
  const codexBase =
    env && typeof env.CODEX_HOME === 'string' && env.CODEX_HOME.trim() !== ''
      ? expandHome(env.CODEX_HOME.trim(), home)
      : path.join(home, '.codex');

  const withCodex = rawPath.replace(/\$CODEX_HOME\b/g, codexBase);
  return path.normalize(expandHome(withCodex, home));
}

// 读取框架 adapters/*.json 并返回以工具 id 为键的 Map
function loadAdapters(kitRoot, { home, env = process.env }) {
  const adaptersDir = path.join(kitRoot, 'adapters');
  if (!fs.existsSync(adaptersDir)) {
    throw new Error(`适配器目录不存在：${adaptersDir}`);
  }

  const files = fs
    .readdirSync(adaptersDir)
    .filter((name) => name.endsWith('.json'))
    .sort();

  const result = new Map();
  for (const fileName of files) {
    const fullPath = path.join(adaptersDir, fileName);
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    } catch (err) {
      throw new Error(`解析适配器配置失败：${fullPath}（${err.message}）`);
    }
    if (
      !parsed ||
      typeof parsed.id !== 'string' ||
      !parsed.id.trim() ||
      typeof parsed.rulesFile !== 'string' ||
      !parsed.rulesFile.trim() ||
      typeof parsed.skillsDir !== 'string' ||
      !parsed.skillsDir.trim()
    ) {
      throw new Error(`适配器配置缺少必填字段（id/rulesFile/skillsDir）：${fullPath}`);
    }

    const rulesFile = resolveAdapterPath(parsed.rulesFile.trim(), { home, env });
    const skillsDir = resolveAdapterPath(parsed.skillsDir.trim(), { home, env });
    const rawToolDir =
      typeof parsed.toolDir === 'string' && parsed.toolDir.trim() !== ''
        ? parsed.toolDir.trim()
        : null;
    const toolDir = rawToolDir
      ? resolveAdapterPath(rawToolDir, { home, env })
      : path.dirname(rulesFile);

    result.set(parsed.id.trim(), {
      id: parsed.id.trim(),
      rawRulesFile: parsed.rulesFile.trim(),
      rawSkillsDir: parsed.skillsDir.trim(),
      rawToolDir,
      rulesFile,
      skillsDir,
      toolDir,
    });
  }

  return result;
}

// 按 memory.config.json 启用的工具列表提取对应的适配器数组
function getEnabledAdapters(kitRoot, toolIds, { home, env = process.env }) {
  const all = loadAdapters(kitRoot, { home, env });
  return toolIds.map((id) => {
    const adapter = all.get(id);
    if (!adapter) {
      throw new Error(`未知的工具配置：${id}`);
    }
    return adapter;
  });
}

module.exports = {
  resolveAdapterPath,
  loadAdapters,
  getEnabledAdapters,
};
