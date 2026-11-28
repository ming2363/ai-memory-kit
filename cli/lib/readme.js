'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { listSkillDirs } = require('./memory');

const TOOL_META = {
  'claude-code': {
    label: 'Claude Code',
    iconLabel: '🟠 Claude Code',
    badge: '![Claude Code](https://img.shields.io/badge/Claude_Code-已启用-D97757)',
  },
  codex: {
    label: 'Codex',
    iconLabel: '🟣 Codex',
    badge: '![Codex](https://img.shields.io/badge/Codex-已启用-412991)',
  },
  antigravity: {
    label: 'Antigravity',
    iconLabel: '🔵 Antigravity',
    badge: '![Antigravity](https://img.shields.io/badge/Antigravity-已启用-4285F4)',
  },
};

const STATUS_EMOJI_MAP = {
  进行中: '🟢',
  已发布: '✅',
  已交付: '✅',
  不确定: '❔',
};

const STATUS_PRIORITY = ['进行中', '已发布', '已交付', '不确定'];

// 安全读取 memory.config.json，缺失或损坏时不报错
function readConfigSafe(memoryRoot) {
  const filePath = path.join(memoryRoot, 'memory.config.json');
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const tools = Array.isArray(raw && raw.tools)
      ? raw.tools.map((t) => String(t).trim()).filter(Boolean)
      : [];
    return { tools };
  } catch {
    return null;
  }
}

// 安全读取 skills-external.json，缺失或损坏时返回 null
function readExternalManifestSafe(memoryRoot) {
  const filePath = path.join(memoryRoot, 'skills-external.json');
  if (!fs.existsSync(filePath)) {
    return null;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      skills: Array.isArray(raw && raw.skills) ? raw.skills : [],
      plugins: Array.isArray(raw && raw.plugins) ? raw.plugins : [],
    };
  } catch {
    return null;
  }
}

// 去掉 Markdown 一级标题，将二级标题降为三级标题，原样保留正文内容（修正从 profile/ 提升到根目录的相对链接）
function extractDemotedProfileBody(filePath) {
  if (!fs.existsSync(filePath)) {
    return '';
  }
  const lines = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  for (const line of lines) {
    if (/^#\s+/.test(line)) {
      continue;
    }
    const normalizedLine = line.replace(
      /\]\(\.\.\/((?:projects|rules|skills|profile)\/[^)]+)\)/g,
      ']($1)'
    );
    if (/^##\s+/.test(normalizedLine)) {
      out.push(`#${normalizedLine}`);
    } else {
      out.push(normalizedLine);
    }
  }
  return out.join('\n').trim();
}

// 按未转义的竖线切分 Markdown 表格行
function splitMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) {
    return null;
  }
  const inner = trimmed.slice(1, -1);
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

// 将 _index.md 中的项目名称单元格规范化为指向 projects/xxx.md 的链接
function normalizeProjectNameCell(rawCell) {
  const cell = String(rawCell || '').trim();
  if (!cell) {
    return cell;
  }

  const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(cell);
  if (linkMatch) {
    const label = linkMatch[1].trim();
    let target = linkMatch[2].trim();
    target = target.replace(/^(?:\.\/|\.\.\/)+/, '').replace(/^projects\//, '');
    if (!target.endsWith('.md')) {
      target = `${target}.md`;
    }
    return `[${label}](projects/${target})`;
  }

  const fileName = cell.endsWith('.md') ? cell : `${cell}.md`;
  return `[${cell}](projects/${fileName})`;
}

// 清理状态列已有 emoji 并附加标准状态 emoji
function formatProjectStatus(rawStatus) {
  const clean = String(rawStatus || '')
    .replace(/[🟢✅❔]/gu, '')
    .trim();
  if (!clean) {
    return { clean: '', formatted: '' };
  }
  const emoji = STATUS_EMOJI_MAP[clean];
  return {
    clean,
    formatted: emoji ? `${emoji} ${clean}` : clean,
  };
}

// 解析 projects/_index.md 中的项目表格与状态统计
function parseProjectsIndex(memoryRoot) {
  const indexPath = path.join(memoryRoot, 'projects', '_index.md');
  if (!fs.existsSync(indexPath)) {
    return null;
  }

  const lines = fs.readFileSync(indexPath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const tableLines = lines.filter((line) => {
    const t = line.trim();
    return t.startsWith('|') && t.endsWith('|');
  });

  if (tableLines.length < 2) {
    return null;
  }

  const headerCells = splitMarkdownTableRow(tableLines[0]);
  const separatorCells = splitMarkdownTableRow(tableLines[1]);
  if (!headerCells || !separatorCells) {
    return null;
  }

  const rows = [];
  const statusCounts = new Map();

  for (let i = 2; i < tableLines.length; i += 1) {
    const cells = splitMarkdownTableRow(tableLines[i]);
    if (!cells || cells.length === 0) {
      continue;
    }
    const nameCell = normalizeProjectNameCell(cells[0] || '');
    const descCell = cells[1] || '';
    const repoCell = cells[2] || '';
    const statusInfo = formatProjectStatus(cells[3] || '');

    if (statusInfo.clean) {
      statusCounts.set(statusInfo.clean, (statusCounts.get(statusInfo.clean) || 0) + 1);
    }

    rows.push([nameCell, descCell, repoCell, statusInfo.formatted]);
  }

  const orderedStatuses = [
    ...STATUS_PRIORITY.filter((s) => statusCounts.has(s)),
    ...[...statusCounts.keys()].filter((s) => !STATUS_PRIORITY.includes(s)),
  ];

  const statsParts = orderedStatuses.map((status) => {
    const count = statusCounts.get(status);
    const emoji = STATUS_EMOJI_MAP[status];
    return emoji ? `${emoji} ${status} ${count}` : `${status} ${count}`;
  });

  const tableMarkdown = [
    `| ${headerCells.join(' | ')} |`,
    `|${headerCells.map(() => '---').join('|')}|`,
    ...rows.map((r) => `| ${r.join(' | ')} |`),
  ].join('\n');

  return {
    count: rows.length,
    statsLine: statsParts.join(' · '),
    tableMarkdown,
  };
}

// 解析 SKILL.md 的 YAML frontmatter，提取 name 与 description
function parseSkillFrontmatter(skillFilePath, fallbackName) {
  const raw = fs.readFileSync(skillFilePath, 'utf8').replace(/\r\n/g, '\n');
  let name = fallbackName;
  let description = '';

  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(raw);
  if (fmMatch) {
    const fmLines = fmMatch[1].split('\n');
    for (const line of fmLines) {
      const nameMatch = /^name:\s*(.+)$/.exec(line.trim());
      if (nameMatch) {
        name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '') || fallbackName;
        continue;
      }
      const descMatch = /^description:\s*(.+)$/.exec(line.trim());
      if (descMatch) {
        description = descMatch[1].trim().replace(/^['"]|['"]$/g, '');
      }
    }
  }

  if (!description) {
    const body = fmMatch ? raw.slice(fmMatch[0].length) : raw;
    const firstLine = body
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith('#'));
    description = firstLine || '—';
  }

  return { name, description };
}

// 将字符串按 Unicode 字符截断到 maxChars 字，并转义表格竖线
function truncateTableText(text, maxChars = 60) {
  const clean = String(text || '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(clean);
  const truncated = chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : clean;
  return truncated.replace(/\|/g, '\\|');
}

// 将第三方 skill 的来源 URL 格式化为 Markdown 链接
function formatExternalSource(source) {
  const raw = String(source || '').trim();
  if (!raw) {
    return '—';
  }
  if (/^https?:\/\//i.test(raw)) {
    const label = raw.replace(/^https?:\/\/(?:www\.)?github\.com\//i, '').replace(/\/+$/, '') || raw;
    return `[${label}](${raw})`;
  }
  return raw.replace(/\|/g, '\\|');
}

// 提取 Markdown 文件中的所有二级标题（## 标题）
function extractH2Headings(filePath) {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const lines = fs.readFileSync(filePath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const headings = [];
  for (const line of lines) {
    const match = /^##\s+(.+)$/.exec(line.trim());
    if (match) {
      headings.push(match[1].trim());
    }
  }
  return headings;
}

// 构建记忆库根目录 README.md 全文（纯函数，不含任何时间戳）
function buildMemoryReadme(memoryRoot) {
  const resolvedRoot = path.resolve(memoryRoot);
  const config = readConfigSafe(resolvedRoot);
  const tools = config ? config.tools : [];
  const projectsInfo = parseProjectsIndex(resolvedRoot);
  const selfSkillDirs = listSkillDirs(path.join(resolvedRoot, 'skills'));
  const externalManifest = readExternalManifestSafe(resolvedRoot);

  const projectCount = projectsInfo ? projectsInfo.count : 0;
  const selfSkillCount = selfSkillDirs.length;

  const badges = [
    `![项目档案](https://img.shields.io/badge/项目档案-${projectCount}-2563EB)`,
    `![自写 Skills](https://img.shields.io/badge/自写_Skills-${selfSkillCount}-059669)`,
  ];

  for (const toolId of tools) {
    if (TOOL_META[toolId]) {
      badges.push(TOOL_META[toolId].badge);
    } else {
      const encoded = encodeURIComponent(toolId.replace(/-/g, '_'));
      badges.push(`![${toolId}](https://img.shields.io/badge/${encoded}-已启用-6B7280)`);
    }
  }

  const sections = [
    [
      '<div align="center">',
      '',
      '# 🧠 AI 眼中的我',
      '',
      '**🪪 跨 AI 工具共享的个人身份、技术栈、项目档案、行为规则与 Skills**',
      '',
      badges.join('\n'),
      '',
      '</div>',
    ].join('\n'),
  ];

  // 1. 🪪 我是谁（profile/identity.md）
  const identityBody = extractDemotedProfileBody(path.join(resolvedRoot, 'profile', 'identity.md'));
  if (identityBody) {
    sections.push(['## 🪪 我是谁', '', identityBody].join('\n'));
  }

  // 2. 🛠️ 技术栈与工具（profile/stack-and-tools.md）
  const stackBody = extractDemotedProfileBody(
    path.join(resolvedRoot, 'profile', 'stack-and-tools.md')
  );
  if (stackBody) {
    sections.push(['## 🛠️ 技术栈与工具', '', stackBody].join('\n'));
  }

  // 3. 📁 项目档案（projects/_index.md）
  if (projectsInfo) {
    const projectParts = ['## 📁 项目档案'];
    if (projectsInfo.statsLine) {
      projectParts.push('', projectsInfo.statsLine);
    }
    projectParts.push('', projectsInfo.tableMarkdown);
    sections.push(projectParts.join('\n'));
  }

  // 4. 🧩 Skills（自写 skills + 第三方 skills + Claude 插件）
  const externalSkills = externalManifest ? externalManifest.skills : [];
  const externalPlugins = externalManifest ? externalManifest.plugins : [];

  if (selfSkillDirs.length > 0 || externalSkills.length > 0 || externalPlugins.length > 0) {
    const skillParts = ['## 🧩 Skills'];

    if (selfSkillDirs.length > 0) {
      skillParts.push(
        '',
        '### 自写 Skills',
        '',
        '| 名称 | 说明 |',
        '|---|---|'
      );
      for (const dir of selfSkillDirs) {
        const skillFile = path.join(dir.dirPath, 'SKILL.md');
        const { description } = parseSkillFrontmatter(skillFile, dir.name);
        const relLink = `skills/${dir.name}/SKILL.md`;
        skillParts.push(`| [${dir.name}](${relLink}) | ${truncateTableText(description, 60)} |`);
      }
    }

    if (externalSkills.length > 0) {
      skillParts.push(
        '',
        '### 第三方 Skills',
        '',
        '| 名称 | 来源 | 适用工具 |',
        '|---|---|---|'
      );
      for (const item of externalSkills) {
        if (!item || !item.name) {
          continue;
        }
        const sourceCell = formatExternalSource(item.source);
        const toolsCell =
          Array.isArray(item.tools) && item.tools.length > 0 ? item.tools.join(' · ') : '—';
        skillParts.push(`| ${item.name} | ${sourceCell} | ${toolsCell} |`);
      }
    }

    if (externalPlugins.length > 0) {
      skillParts.push('', '### Claude 插件', '');
      for (const plugin of externalPlugins) {
        if (!plugin || !plugin.name) {
          continue;
        }
        skillParts.push(`- \`${plugin.name}\``);
      }
    }

    sections.push(skillParts.join('\n'));
  }

  // 5. 📏 AI 遵守的规则（rules/shared.md 与 rules/<工具>.md）
  const sharedRulePath = path.join(resolvedRoot, 'rules', 'shared.md');
  const hasSharedRule = fs.existsSync(sharedRulePath);
  const candidateTools =
    tools.length > 0 ? tools : ['claude-code', 'codex', 'antigravity'];
  const existingToolRules = candidateTools
    .map((toolId) => ({
      toolId,
      relPath: `rules/${toolId}.md`,
      fullPath: path.join(resolvedRoot, 'rules', `${toolId}.md`),
    }))
    .filter((entry) => fs.existsSync(entry.fullPath));

  if (hasSharedRule || existingToolRules.length > 0) {
    const ruleParts = ['## 📏 AI 遵守的规则'];

    if (hasSharedRule) {
      const sharedHeadings = extractH2Headings(sharedRulePath);
      ruleParts.push('', '### 共享规则（[rules/shared.md](rules/shared.md)）', '');
      if (sharedHeadings.length > 0) {
        for (const h of sharedHeadings) {
          ruleParts.push(`- [${h}](rules/shared.md)`);
        }
      } else {
        ruleParts.push('- 无');
      }
    }

    if (existingToolRules.length > 0) {
      ruleParts.push(
        '',
        '### 各工具专属规则',
        '',
        '| 工具 | 规则文件 | 二级标题 |',
        '|---|---|---|'
      );
      for (const entry of existingToolRules) {
        const meta = TOOL_META[entry.toolId];
        const toolLabel = meta ? meta.iconLabel : entry.toolId;
        const headings = extractH2Headings(entry.fullPath);
        const headingsCell =
          headings.length > 0
            ? headings.map((h) => `[${h.replace(/\|/g, '\\|')}](${entry.relPath})`).join(' · ')
            : '无';
        ruleParts.push(`| ${toolLabel} | [${entry.relPath}](${entry.relPath}) | ${headingsCell} |`);
      }
    }

    sections.push(ruleParts.join('\n'));
  }

  // 6. 🔄 结尾说明
  sections.push(
    [
      '## 🔄 自动生成说明',
      '',
      '> 本页由 [ai-memory-kit](https://github.com/ming2363/ai-memory-kit) 根据记忆库内容自动生成，改档案即可，不要直接改本文件。',
    ].join('\n')
  );

  return `${sections.join('\n\n')}\n`;
}

// 写入记忆库根目录 README.md；内容未变化时不写盘并返回 changed=false
function writeMemoryReadme(memoryRoot) {
  const resolvedRoot = path.resolve(memoryRoot);
  const readmePath = path.join(resolvedRoot, 'README.md');
  const nextContent = buildMemoryReadme(resolvedRoot);

  if (fs.existsSync(readmePath)) {
    const currentContent = fs.readFileSync(readmePath, 'utf8');
    if (currentContent === nextContent) {
      return { changed: false, path: readmePath };
    }
  }

  fs.mkdirSync(resolvedRoot, { recursive: true });
  fs.writeFileSync(readmePath, nextContent, 'utf8');
  return { changed: true, path: readmePath };
}

module.exports = {
  buildMemoryReadme,
  writeMemoryReadme,
};
