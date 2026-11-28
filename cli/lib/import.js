'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { expandHome } = require('./home');
const { loadAdapters } = require('./adapters');
const { readRepoId } = require('./memory');
const { readLocalConfig, readState, writeState } = require('./state');
const { createPrompter } = require('./prompt');

// 判断 targetPath 是否位于 parentDir 目录内部
function isSubPath(parentDir, targetPath) {
  const rel = path.relative(parentDir, targetPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

// 扫描所有工具的 skills 目录，解析软链接按真实路径去重，并收集失效软链接
function scanToolSkills(adapters, { memoryRoot, kitPath }) {
  const realMemoryRoot = fs.existsSync(memoryRoot) ? fs.realpathSync(memoryRoot) : path.resolve(memoryRoot);
  const realKitPath = fs.existsSync(kitPath) ? fs.realpathSync(kitPath) : path.resolve(kitPath);
  const memorySkillsDir = path.join(realMemoryRoot, 'skills');
  const kitSkillsDir = path.join(realKitPath, 'skills');

  const byRealPath = new Map();
  const brokenLinks = [];

  for (const adapter of adapters) {
    if (!fs.existsSync(adapter.skillsDir)) {
      continue;
    }

    const entries = fs
      .readdirSync(adapter.skillsDir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }

      const entryPath = path.join(adapter.skillsDir, entry.name);
      const lstat = fs.lstatSync(entryPath, { throwIfNoEntry: false });
      if (!lstat) {
        continue;
      }

      const isSymlink = lstat.isSymbolicLink();
      if (isSymlink && !fs.existsSync(entryPath)) {
        const rawTarget = fs.readlinkSync(entryPath);
        const resolvedBrokenTarget = path.resolve(path.dirname(entryPath), rawTarget);
        brokenLinks.push({
          tool: adapter.id,
          name: entry.name,
          linkPath: entryPath,
          targetPath: resolvedBrokenTarget,
        });
        continue;
      }

      const targetStat = fs.statSync(entryPath, { throwIfNoEntry: false });
      if (!targetStat || !targetStat.isDirectory()) {
        continue;
      }
      // 没有 SKILL.md 的目录不是 skill（例如 Claude 桌面端自管的 synced/），跳过
      if (!fs.existsSync(path.join(entryPath, 'SKILL.md'))) {
        continue;
      }

      const realPath = fs.realpathSync(entryPath);
      // 跳过已经位于记忆库 skills/ 或框架 skills/ 下的目录
      if (isSubPath(memorySkillsDir, realPath) || isSubPath(kitSkillsDir, realPath)) {
        continue;
      }

      let record = byRealPath.get(realPath);
      if (!record) {
        record = {
          name: entry.name,
          realPath,
          tools: [],
          entries: [],
        };
        byRealPath.set(realPath, record);
      }
      if (!record.tools.includes(adapter.id)) {
        record.tools.push(adapter.id);
      }
      record.entries.push({
        tool: adapter.id,
        entryPath,
        isSymlink,
      });
    }
  }

  // 同名但真实路径不同的目录按名称归并，每个名称只询问一次归属
  const byName = new Map();
  for (const record of byRealPath.values()) {
    let group = byName.get(record.name);
    if (!group) {
      group = { name: record.name, realPath: record.realPath, tools: [], entries: [], variants: [] };
      byName.set(record.name, group);
    }
    group.variants.push({ realPath: record.realPath, tools: [...record.tools] });
    for (const tool of record.tools) {
      if (!group.tools.includes(tool)) {
        group.tools.push(tool);
      }
    }
    group.entries.push(...record.entries);
  }
  const candidates = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return {
    candidates,
    brokenLinks,
  };
}

// 读取记忆库中的 skills-external.json
function readExternalManifest(memoryRoot) {
  const filePath = path.join(memoryRoot, 'skills-external.json');
  if (!fs.existsSync(filePath)) {
    return { skills: [], plugins: [] };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return {
    skills: Array.isArray(raw.skills) ? raw.skills : [],
    plugins: Array.isArray(raw.plugins) ? raw.plugins : [],
  };
}

// 写入记忆库中的 skills-external.json
function writeExternalManifest(memoryRoot, manifest) {
  const filePath = path.join(memoryRoot, 'skills-external.json');
  fs.writeFileSync(filePath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}

// 导入本机已有全局规则文件与各工具 skills，不修改任何原文件
function runImport({
  memoryRoot,
  kitPath,
  home,
  env = process.env,
  ask,
  stdout = process.stdout,
}) {
  const local = readLocalConfig(home);
  const rawMemoryRoot = memoryRoot || (local && local.memoryPath);
  if (!rawMemoryRoot) {
    throw new Error('缺少记忆库路径参数，用法：ai-memory import <记忆库路径>');
  }

  const resolvedMemoryRoot = path.resolve(expandHome(rawMemoryRoot, home));
  readRepoId(resolvedMemoryRoot);

  const adapterMap = loadAdapters(kitPath, { home, env });
  const adapters = [...adapterMap.values()];
  const prompt = createPrompter({ ask, stdout });

  const state = readState(home);
  const importedSet = new Set(
    (state.imported || []).map((p) => path.resolve(expandHome(p, home)))
  );

  // 1. 导入三个工具全局文件中的现有内容到 rules/<工具>.md（不修改原文件）
  const rulesDir = path.join(resolvedMemoryRoot, 'rules');
  fs.mkdirSync(rulesDir, { recursive: true });
  const importedRules = [];

  for (const adapter of adapters) {
    if (!fs.existsSync(adapter.rulesFile)) {
      continue;
    }
    const stat = fs.statSync(adapter.rulesFile);
    if (!stat.isFile()) {
      continue;
    }
    const content = fs.readFileSync(adapter.rulesFile, 'utf8');
    if (content.trim() === '') {
      continue;
    }

    const destPath = path.join(rulesDir, `${adapter.id}.md`);
    fs.writeFileSync(destPath, content, 'utf8');
    const resolvedRulePath = path.resolve(adapter.rulesFile);
    importedSet.add(resolvedRulePath);
    importedRules.push({
      tool: adapter.id,
      sourcePath: resolvedRulePath,
      destPath,
    });
  }

  state.imported = [...importedSet];
  writeState(home, state);

  // 2. 扫描各工具 skills 目录，按真实路径去重，并逐个询问归属
  const { candidates, brokenLinks } = scanToolSkills(adapters, {
    memoryRoot: resolvedMemoryRoot,
    kitPath,
  });

  const manifest = readExternalManifest(resolvedMemoryRoot);
  const selfSkills = [];
  const externalSkills = [];

  for (const item of candidates) {
    const pathText =
      item.variants.length > 1
        ? item.variants.map((v) => `${v.realPath}（${v.tools.join(', ')}）`).join('；')
        : item.realPath;
    const answer = prompt(
      `发现 skill "${item.name}"（路径：${pathText}，工具：${item.tools.join(', ')}），请选择归属 [1=自研移入记忆库 / 2=第三方记入清单 / 3=跳过]：`
    ).toLowerCase();

    if (answer === '1' || answer === 'self' || answer === 'mine' || answer === '自研') {
      if (item.variants.length > 1) {
        const options = item.variants.map((v, i) => `${i + 1}=${v.realPath}`).join(' / ');
        const pick = Number.parseInt(prompt(`skill "${item.name}" 有 ${item.variants.length} 个不同目录，请选择保留哪一份 [${options}]：`), 10);
        const chosen = item.variants[pick >= 1 && pick <= item.variants.length ? pick - 1 : 0];
        item.realPath = chosen.realPath;
      }
      const destDir = path.join(resolvedMemoryRoot, 'skills', item.name);
      fs.mkdirSync(path.dirname(destDir), { recursive: true });
      fs.cpSync(item.realPath, destDir, { recursive: true, dereference: true });
      selfSkills.push({
        name: item.name,
        sourceRealPath: item.realPath,
        destPath: destDir,
        tools: item.tools,
      });
    } else if (
      answer === '2' ||
      answer === 'external' ||
      answer === 'third-party' ||
      answer === '第三方'
    ) {
      const source = prompt(`请输入第三方 skill "${item.name}" 的来源地址（source）：`);
      const installCmd = prompt(`请输入第三方 skill "${item.name}" 的安装命令（install）：`);
      const record = {
        name: item.name,
        source,
        install: installCmd,
        tools: item.tools,
      };
      const existingIdx = manifest.skills.findIndex((s) => s.name === item.name);
      if (existingIdx >= 0) {
        manifest.skills[existingIdx] = record;
      } else {
        manifest.skills.push(record);
      }
      externalSkills.push(record);
    }
  }

  writeExternalManifest(resolvedMemoryRoot, manifest);

  // 3. 输出导入状态结果与失效链接列表
  if (stdout && typeof stdout.write === 'function') {
    for (const rule of importedRules) {
      stdout.write(`已导入全局规则：${rule.tool}（${rule.sourcePath} -> ${rule.destPath}）\n`);
    }
    for (const skill of selfSkills) {
      stdout.write(`已导入自研 skill：${skill.name}（${skill.sourceRealPath} -> ${skill.destPath}）\n`);
    }
    for (const ext of externalSkills) {
      stdout.write(`已记录第三方 skill：${ext.name}（工具：${ext.tools.join(', ')}）\n`);
    }
    for (const broken of brokenLinks) {
      stdout.write(
        `失效链接：${broken.tool}/${broken.name}（${broken.linkPath} -> ${broken.targetPath}）\n`
      );
    }
  }

  return {
    importedRules,
    selfSkills,
    externalSkills,
    brokenLinks,
  };
}

module.exports = {
  scanToolSkills,
  readExternalManifest,
  writeExternalManifest,
  runImport,
};
