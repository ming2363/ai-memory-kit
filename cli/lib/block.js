'use strict';

const crypto = require('node:crypto');

const MAX_BLOCK_BYTES = 8192;
const BEGIN_PREFIX = '<!-- ai-memory-kit:begin hash=';
const END_MARKER = '<!-- ai-memory-kit:end -->';

// 计算区块正文在统一 LF 换行下的 SHA-256 十六进制摘要
function computeHash(body) {
  const normalized = String(body).replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex');
}

// 按设计文档第 6.2 节生成入口区块正文（不含首尾 HTML 注释标记）
function renderBlockContent({ memoryRoot, sharedRules = '', toolRules = '' }) {
  const rulesParts = [sharedRules.trim(), toolRules.trim()].filter(Boolean);
  const rulesSection = rulesParts.length > 0 ? `\n${rulesParts.join('\n\n')}` : '';

  return [
    '# 个人记忆库',
    '',
    `记忆库：${memoryRoot}`,
    '',
    '## 读取',
    '- 开始一个新任务前，先读 profile/identity.md。',
    '- 在 git 仓库中工作时，运行 `git remote get-url origin`，把地址规范化成 `主机/组织/仓库`，在 projects/_index.md 中找到对应项目，然后读该项目的档案。',
    '- 需要技术栈、环境信息时，读 profile/stack-and-tools.md。',
    '',
    '## 写入',
    '- 出现以下情况时，直接修改记忆库中对应的文件，并在当次回复末尾用一句话说明改了什么：',
    '  - 我表达了新的长期偏好或工作规则 → rules/',
    '  - 我的职责、当前重点、常用工具发生变化 → profile/',
    '  - 项目的架构、流程、关键决策或进展发生变化 → projects/<仓库名>.md，并同步更新 _index.md',
    '  - 新建了一个项目，或在 git 仓库中工作但 _index.md 里找不到它 → 任务完成时按 projects/_template.md 新建档案（读代码写清架构和核心流程），并在 _index.md 中加一行',
    '- 不写入：一次性的临时信息、密钥和密码、可以直接从代码中读到的内容。',
    '- 同一次对话中，把要写的内容攒到任务完成时一次写入，不要每轮对话都改文件。',
    '- 只修改记忆库中的文件，不修改本区块；不要修改记忆库根目录的 README.md（自动生成）；不在记忆库中执行 git 命令。',
    '',
    `## 规则${rulesSection}`,
  ].join('\n');
}

// 组装带 begin/end 标记与 sha256 的完整入口区块
function buildBlock({ memoryRoot, sharedRules = '', toolRules = '' }) {
  const body = renderBlockContent({ memoryRoot, sharedRules, toolRules });
  const hash = computeHash(body);
  const block = `${BEGIN_PREFIX}${hash} -->\n${body}\n${END_MARKER}`;
  const byteLength = Buffer.byteLength(block, 'utf8');
  return {
    block,
    body,
    hash,
    byteLength,
    exceedsLimit: byteLength > MAX_BLOCK_BYTES,
  };
}

// 解析文件内容中的入口区块，返回位置与哈希比对结果
function parseBlock(fileContent) {
  const text = String(fileContent);
  const beginTagStart = text.indexOf('<!-- ai-memory-kit:begin');
  const endTagStart = text.indexOf(END_MARKER);

  if (beginTagStart === -1 && endTagStart === -1) {
    return { found: false };
  }

  if (beginTagStart === -1 || endTagStart === -1 || endTagStart < beginTagStart) {
    return { found: true, malformed: true };
  }

  const endIndex = endTagStart + END_MARKER.length;
  const beginAtLineStart = beginTagStart === 0 || text[beginTagStart - 1] === '\n';
  const endAtLineStart = endTagStart > 0 && text[endTagStart - 1] === '\n';
  if (!beginAtLineStart || !endAtLineStart) {
    return { found: true, malformed: true, startIndex: beginTagStart, endIndex };
  }

  const beginLineEnd = text.indexOf('\n', beginTagStart);
  if (beginLineEnd === -1 || beginLineEnd >= endTagStart) {
    return { found: true, malformed: true, startIndex: beginTagStart, endIndex };
  }

  const beginLine = text.slice(beginTagStart, beginLineEnd).replace(/\r$/, '');
  const headerMatch = /^<!-- ai-memory-kit:begin hash=([0-9a-f]{64}) -->$/.exec(beginLine);
  if (!headerMatch) {
    return { found: true, malformed: true, startIndex: beginTagStart, endIndex };
  }

  const afterEnd = text[endIndex];
  if (afterEnd !== undefined && afterEnd !== '\n' && afterEnd !== '\r') {
    return { found: true, malformed: true, startIndex: beginTagStart, endIndex };
  }

  let bodyEnd = endTagStart - 1;
  if (bodyEnd > beginLineEnd + 1 && text[bodyEnd - 1] === '\r') {
    bodyEnd -= 1;
  }
  const body = beginLineEnd + 1 <= bodyEnd ? text.slice(beginLineEnd + 1, bodyEnd) : '';
  const headerHash = headerMatch[1];
  const actualHash = computeHash(body);

  return {
    found: true,
    malformed: false,
    headerHash,
    actualHash,
    body,
    rawBlock: text.slice(beginTagStart, endIndex),
    startIndex: beginTagStart,
    endIndex,
  };
}

// 判断文件中的入口区块是否被手动修改或破坏
function isBlockModified(fileContent) {
  const parsed = parseBlock(fileContent);
  if (!parsed.found) {
    return false;
  }
  if (parsed.malformed) {
    return true;
  }
  return parsed.headerHash !== parsed.actualHash;
}

// 插入、更新或改写入口区块
function upsertBlock(existingContent, newBlock, { force = false, rewriteOnlyBlock = false } = {}) {
  const existing = String(existingContent ?? '');

  if (rewriteOnlyBlock) {
    const target = `${newBlock}\n`;
    return {
      content: target,
      changed: existing !== target,
      action: 'rewritten',
    };
  }

  if (isBlockModified(existing) && !force) {
    const err = new Error('入口区块已被手动修改');
    err.code = 'BLOCK_MODIFIED';
    throw err;
  }

  const parsed = parseBlock(existing);
  if (parsed.found && !parsed.malformed) {
    const next = existing.slice(0, parsed.startIndex) + newBlock + existing.slice(parsed.endIndex);
    if (next === existing) {
      return { content: existing, changed: false, action: 'unchanged' };
    }
    return { content: next, changed: true, action: 'updated' };
  }

  if (parsed.found && parsed.malformed) {
    if (typeof parsed.startIndex === 'number' && typeof parsed.endIndex === 'number') {
      const next = existing.slice(0, parsed.startIndex) + newBlock + existing.slice(parsed.endIndex);
      return { content: next, changed: next !== existing, action: 'updated' };
    }
    // 清理残缺单边标记后再追加
    const cleaned = existing
      .split('\n')
      .filter(
        (line) =>
          !line.includes('<!-- ai-memory-kit:begin') && !line.includes('<!-- ai-memory-kit:end')
      )
      .join('\n');
    return upsertBlock(cleaned, newBlock, { force: true, rewriteOnlyBlock: false });
  }

  if (existing === '') {
    return { content: `${newBlock}\n`, changed: true, action: 'created' };
  }

  const separator = existing.endsWith('\n') ? '\n' : '\n\n';
  return {
    content: `${existing}${separator}${newBlock}\n`,
    changed: true,
    action: 'inserted',
  };
}

// 从文件内容中移除入口区块并保留区块外原有内容
function removeBlock(fileContent) {
  const existing = String(fileContent ?? '');
  const parsed = parseBlock(existing);
  if (!parsed.found || parsed.malformed) {
    return { content: existing, removed: false };
  }

  let cutStart = parsed.startIndex;
  let cutEnd = parsed.endIndex;

  if (cutStart === 0) {
    if (cutEnd < existing.length && existing[cutEnd] === '\r') {
      cutEnd += 1;
    }
    if (cutEnd < existing.length && existing[cutEnd] === '\n') {
      cutEnd += 1;
    }
  } else if (existing[cutStart - 1] === '\n') {
    if (cutStart >= 2 && existing[cutStart - 2] === '\n') {
      cutStart -= 1;
    }
    if (cutEnd < existing.length && existing[cutEnd] === '\r') {
      cutEnd += 1;
    }
    if (cutEnd < existing.length && existing[cutEnd] === '\n') {
      cutEnd += 1;
    }
  }

  return {
    content: existing.slice(0, cutStart) + existing.slice(cutEnd),
    removed: true,
  };
}

module.exports = {
  MAX_BLOCK_BYTES,
  BEGIN_PREFIX,
  END_MARKER,
  computeHash,
  renderBlockContent,
  buildBlock,
  parseBlock,
  isBlockModified,
  upsertBlock,
  removeBlock,
};
