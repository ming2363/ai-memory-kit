'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 将远程 Git 地址规范化为 主机/组织/仓库 或干净的本地路径标识
function normalizeRemoteUrl(remoteUrl) {
  const trimmed = String(remoteUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    return '';
  }

  // 匹配 SCP 风格：git@github.com:org/repo.git
  const scpMatch = /^(?:[^@]+@)?([a-zA-Z0-9.-]+):(.+)$/.exec(trimmed);
  if (scpMatch && !trimmed.includes('://')) {
    const host = scpMatch[1].toLowerCase();
    const repoPath = scpMatch[2].replace(/^\/+/, '').replace(/\.git$/i, '');
    return `${host}/${repoPath}`;
  }

  // 匹配 URL 风格：https://... 或 ssh://... 或 file://...
  if (trimmed.includes('://')) {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'file:') {
      return decodeURIComponent(parsed.pathname).replace(/\/+$/, '').replace(/\.git$/i, '');
    }
    const host = parsed.host.toLowerCase();
    const repoPath = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '');
    return `${host}/${repoPath}`;
  }

  // 本地路径
  return path.resolve(trimmed).replace(/\.git$/i, '');
}

// 读取 .ai-memory-repo 中的唯一仓库标识
function readRepoId(memoryRoot) {
  const idFile = path.join(memoryRoot, '.ai-memory-repo');
  if (!fs.existsSync(idFile)) {
    throw new Error(`缺少记忆库标识文件：${idFile}`);
  }
  const id = fs.readFileSync(idFile, 'utf8').trim();
  if (!id) {
    throw new Error(`记忆库标识文件为空：${idFile}`);
  }
  return id;
}

// 读取并补齐 memory.config.json 默认结构
function readMemoryConfig(memoryRoot) {
  const configFile = path.join(memoryRoot, 'memory.config.json');
  if (!fs.existsSync(configFile)) {
    throw new Error(`缺少记忆库配置文件：${configFile}`);
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  } catch (err) {
    throw new Error(`记忆库配置文件 JSON 格式错误：${configFile}（${err.message}）`);
  }

  if (!raw || !Array.isArray(raw.tools)) {
    throw new Error(`记忆库配置缺少 tools 数组：${configFile}`);
  }

  const intervalMinutes =
    raw.sync && typeof raw.sync.intervalMinutes === 'number' ? raw.sync.intervalMinutes : 10;
  const exclude =
    raw.skills && raw.skills.exclude && typeof raw.skills.exclude === 'object'
      ? raw.skills.exclude
      : {};
  const authorName =
    raw.author && typeof raw.author.name === 'string' ? raw.author.name.trim() : '';
  const authorEmail =
    raw.author && typeof raw.author.email === 'string' ? raw.author.email.trim() : '';

  return {
    tools: raw.tools.map((t) => String(t).trim()).filter(Boolean),
    sync: { intervalMinutes },
    skills: { exclude },
    author: { name: authorName, email: authorEmail },
  };
}

// 读取记忆库中的 skills-external.json 清单（不存在时返回空结构）
function readExternalManifest(memoryRoot) {
  const filePath = path.join(memoryRoot, 'skills-external.json');
  if (!fs.existsSync(filePath)) {
    return { skills: [], plugins: [] };
  }
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  return {
    skills: Array.isArray(raw && raw.skills) ? raw.skills : [],
    plugins: Array.isArray(raw && raw.plugins) ? raw.plugins : [],
  };
}

// 读取共享规则与指定工具的专属规则
function readToolRules(memoryRoot, toolId) {
  const sharedPath = path.join(memoryRoot, 'rules', 'shared.md');
  const toolPath = path.join(memoryRoot, 'rules', `${toolId}.md`);

  const shared = fs.existsSync(sharedPath)
    ? fs.readFileSync(sharedPath, 'utf8').replace(/\r\n/g, '\n').trim()
    : '';
  const toolSpecific = fs.existsSync(toolPath)
    ? fs.readFileSync(toolPath, 'utf8').replace(/\r\n/g, '\n').trim()
    : '';

  return { shared, toolSpecific };
}

// 枚举指定 skills 根目录下所有包含 SKILL.md 的直接子目录
function listSkillDirs(skillsRoot) {
  if (!fs.existsSync(skillsRoot)) {
    return [];
  }

  const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
  const result = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const dirPath = path.join(skillsRoot, entry.name);
    const skillFile = path.join(dirPath, 'SKILL.md');
    if (fs.existsSync(skillFile) && fs.statSync(skillFile).isFile()) {
      result.push({ name: entry.name, dirPath });
    }
  }

  return result.sort((a, b) => a.name.localeCompare(b.name));
}

// 读取记忆库完整元信息
function loadMemoryRepo(memoryRoot) {
  const resolvedRoot = path.resolve(memoryRoot);
  const repoId = readRepoId(resolvedRoot);
  const config = readMemoryConfig(resolvedRoot);
  const skills = listSkillDirs(path.join(resolvedRoot, 'skills'));
  return {
    memoryRoot: resolvedRoot,
    repoId,
    config,
    skills,
  };
}

module.exports = {
  normalizeRemoteUrl,
  readRepoId,
  readMemoryConfig,
  readExternalManifest,
  readToolRules,
  listSkillDirs,
  loadMemoryRepo,
};
