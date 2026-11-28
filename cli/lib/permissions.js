'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { backupFile } = require('./backup');

const CODEX_TABLE_NAME = 'sandbox_workspace_write';
const CODEX_KEY_NAME = 'writable_roots';

// 返回 Claude Code settings.json 路径
function getClaudeSettingsPath(toolDir) {
  return path.join(toolDir, 'settings.json');
}

// 返回 Codex config.toml 路径
function getCodexConfigTomlPath(toolDir) {
  return path.join(toolDir, 'config.toml');
}

// 判断两个目录路径是否指向同一位置
function isSameDirectory(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') {
    return false;
  }
  return a === b || path.resolve(a) === path.resolve(b);
}

// 检查 Claude settings.json 是否已将 dirPath 列入 permissions.additionalDirectories
function hasClaudeDirPermission(settingsPath, dirPath) {
  if (!settingsPath || !fs.existsSync(settingsPath)) {
    return false;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const list =
      parsed &&
      parsed.permissions &&
      Array.isArray(parsed.permissions.additionalDirectories)
        ? parsed.permissions.additionalDirectories
        : [];
    return list.some((item) => isSameDirectory(item, dirPath));
  } catch {
    return false;
  }
}

// 读取并解析 Claude settings.json；解析失败时抛出带文件路径的错误
function readClaudeSettingsOrThrow(settingsPath) {
  const rawText = fs.readFileSync(settingsPath, 'utf8');
  if (rawText.trim() === '') {
    return {};
  }
  try {
    return JSON.parse(rawText);
  } catch (err) {
    throw new Error(`解析 Claude 配置文件失败：${settingsPath}（${err.message}）`);
  }
}

// 将记忆库目录加入 Claude settings.json 的 permissions.additionalDirectories
function ensureClaudeDirPermission(settingsPath, dirPath, { home }) {
  if (!fs.existsSync(settingsPath)) {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    const initial = {
      permissions: {
        additionalDirectories: [dirPath],
      },
    };
    fs.writeFileSync(settingsPath, `${JSON.stringify(initial, null, 2)}\n`, 'utf8');
    return {
      changed: true,
      alreadyPresent: false,
      record: {
        tool: 'claude-code',
        filePath: settingsPath,
        directory: dirPath,
        createdFile: true,
        hadPermissionsKey: false,
        hadAdditionalDirsKey: false,
      },
    };
  }

  const parsed = readClaudeSettingsOrThrow(settingsPath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Claude 配置文件顶层必须是 JSON 对象：${settingsPath}`);
  }

  const hadPermissionsKey = Boolean(
    parsed.permissions &&
      typeof parsed.permissions === 'object' &&
      !Array.isArray(parsed.permissions)
  );
  const hadAdditionalDirsKey = Boolean(
    hadPermissionsKey && Array.isArray(parsed.permissions.additionalDirectories)
  );

  if (
    hadAdditionalDirsKey &&
    parsed.permissions.additionalDirectories.some((item) => isSameDirectory(item, dirPath))
  ) {
    return { changed: false, alreadyPresent: true, record: null };
  }

  backupFile(settingsPath, home);

  if (!hadPermissionsKey) {
    parsed.permissions = {};
  }
  if (!hadAdditionalDirsKey) {
    parsed.permissions.additionalDirectories = [];
  }
  parsed.permissions.additionalDirectories.push(dirPath);

  fs.writeFileSync(settingsPath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  return {
    changed: true,
    alreadyPresent: false,
    record: {
      tool: 'claude-code',
      filePath: settingsPath,
      directory: dirPath,
      createdFile: false,
      hadPermissionsKey,
      hadAdditionalDirsKey,
    },
  };
}

// 从 Claude settings.json 中只移除由 install 添加的那一项目录配置
function removeClaudeDirPermission(record) {
  if (!record || !record.filePath || !fs.existsSync(record.filePath)) {
    return false;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(record.filePath, 'utf8'));
  } catch {
    return false;
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !parsed.permissions ||
    !Array.isArray(parsed.permissions.additionalDirectories)
  ) {
    return false;
  }

  const prevList = parsed.permissions.additionalDirectories;
  const nextList = prevList.filter((item) => !isSameDirectory(item, record.directory));
  if (nextList.length === prevList.length) {
    return false;
  }

  parsed.permissions.additionalDirectories = nextList;
  if (nextList.length === 0 && !record.hadAdditionalDirsKey) {
    delete parsed.permissions.additionalDirectories;
  }
  if (Object.keys(parsed.permissions).length === 0 && !record.hadPermissionsKey) {
    delete parsed.permissions;
  }

  if (record.createdFile && Object.keys(parsed).length === 0) {
    fs.unlinkSync(record.filePath);
    return true;
  }

  fs.writeFileSync(record.filePath, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  return true;
}

// 推进单行内的 TOML 词法状态（字符串引号与数组嵌套深度）
function advanceTomlLineState(line, state) {
  let i = 0;
  while (i < line.length) {
    if (state.inString === '"""') {
      const endIdx = line.indexOf('"""', i);
      if (endIdx === -1) {
        return;
      }
      state.inString = null;
      i = endIdx + 3;
      continue;
    }
    if (state.inString === "'''") {
      const endIdx = line.indexOf("'''", i);
      if (endIdx === -1) {
        return;
      }
      state.inString = null;
      i = endIdx + 3;
      continue;
    }
    if (state.inString === '"') {
      if (line[i] === '\\') {
        i += 2;
        continue;
      }
      if (line[i] === '"') {
        state.inString = null;
      }
      i += 1;
      continue;
    }
    if (state.inString === "'") {
      if (line[i] === "'") {
        state.inString = null;
      }
      i += 1;
      continue;
    }

    const ch = line[i];
    if (ch === '#') {
      return;
    }
    if (line.startsWith('"""', i)) {
      state.inString = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      state.inString = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      state.inString = '"';
      i += 1;
      continue;
    }
    if (ch === "'") {
      state.inString = "'";
      i += 1;
      continue;
    }
    if (ch === '[') {
      state.bracketDepth += 1;
    } else if (ch === ']' && state.bracketDepth > 0) {
      state.bracketDepth -= 1;
    }
    i += 1;
  }
}

// 反转义 TOML 双引号基础字符串内容
function unescapeTomlBasicString(inner) {
  return inner.replace(/\\(["\\btnfr])/g, (_, ch) => {
    switch (ch) {
      case '"':
        return '"';
      case '\\':
        return '\\';
      case 'b':
        return '\b';
      case 't':
        return '\t';
      case 'n':
        return '\n';
      case 'f':
        return '\f';
      case 'r':
        return '\r';
      default:
        return ch;
    }
  });
}

// 从 text[openBracketIdx]（即 '['）起扫描闭合 ']' 并解析顶层字符串元素列表
function parseTomlStringArray(text, openBracketIdx) {
  const elements = [];
  let depth = 0;
  let i = openBracketIdx;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '#') {
      const nl = text.indexOf('\n', i);
      if (nl === -1) {
        break;
      }
      i = nl + 1;
      continue;
    }
    if (ch === '"') {
      const rawStart = i;
      i += 1;
      let inner = '';
      while (i < text.length) {
        if (text[i] === '\\' && i + 1 < text.length) {
          inner += text.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (text[i] === '"') {
          i += 1;
          break;
        }
        inner += text[i];
        i += 1;
      }
      if (depth === 1) {
        elements.push({
          value: unescapeTomlBasicString(inner),
          rawStart,
          rawEnd: i,
        });
      }
      continue;
    }
    if (ch === "'") {
      const rawStart = i;
      i += 1;
      const closeIdx = text.indexOf("'", i);
      const endPos = closeIdx === -1 ? text.length : closeIdx + 1;
      const inner = closeIdx === -1 ? text.slice(i) : text.slice(i, closeIdx);
      if (depth === 1) {
        elements.push({
          value: inner,
          rawStart,
          rawEnd: endPos,
        });
      }
      i = endPos;
      continue;
    }
    if (ch === '[') {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { arrayStart: openBracketIdx, arrayEnd: i, elements };
      }
      i += 1;
      continue;
    }
    i += 1;
  }

  throw new Error('TOML 数组缺少闭合右方括号 ]');
}

// 零依赖定位 config.toml 中的 [sandbox_workspace_write] 表及 writable_roots 数组
function locateCodexWritableRoots(text) {
  const lines = [];
  let offset = 0;
  while (offset < text.length) {
    const nl = text.indexOf('\n', offset);
    const lineEnd = nl === -1 ? text.length : nl + 1;
    const rawLine = text.slice(offset, lineEnd);
    lines.push({
      start: offset,
      end: lineEnd,
      content: rawLine.replace(/\r?\n$/, ''),
    });
    offset = lineEnd;
  }

  const lexState = { inString: null, bracketDepth: 0 };
  let tableHeaderStart = -1;
  let tableBodyStart = -1;
  let tableEnd = text.length;
  let seenAnyHeader = false;
  const rootDefinitionRe = new RegExp(
    `^\\s*(?:"${CODEX_TABLE_NAME}"|'${CODEX_TABLE_NAME}'|${CODEX_TABLE_NAME})\\s*[.=]`
  );

  for (const line of lines) {
    const atTopLevel = lexState.inString === null && lexState.bracketDepth === 0;
    if (atTopLevel) {
      // 根表中用内联表或点号键定义过该表时，再追加 [表头] 会产生非法 TOML
      if (!seenAnyHeader && rootDefinitionRe.test(line.content)) {
        return { tableFound: false, conflictingDefinition: true };
      }
      const headerMatch = /^\s*(\[\[?([^\]]+?)\]?\])\s*(?:#.*)?$/.exec(line.content);
      if (headerMatch) {
        seenAnyHeader = true;
        const fullBracket = headerMatch[1];
        const isArrayTable = fullBracket.startsWith('[[');
        const name = headerMatch[2].trim();
        if (tableHeaderStart === -1) {
          if (!isArrayTable && name === CODEX_TABLE_NAME) {
            tableHeaderStart = line.start;
            tableBodyStart = line.end;
          }
        } else {
          tableEnd = line.start;
          break;
        }
      }
    }
    advanceTomlLineState(line.content, lexState);
  }

  if (tableHeaderStart === -1) {
    return { tableFound: false };
  }

  // 在目标表区间内查找顶层 writable_roots = [...]
  const bodyLex = { inString: null, bracketDepth: 0 };
  for (const line of lines) {
    if (line.start < tableBodyStart) {
      continue;
    }
    if (line.start >= tableEnd) {
      break;
    }
    const atTopLevel = bodyLex.inString === null && bodyLex.bracketDepth === 0;
    if (atTopLevel) {
      const keyMatch = new RegExp(`^([ \\t]*${CODEX_KEY_NAME}[ \\t]*=[ \\t]*)`).exec(line.content);
      if (keyMatch) {
        const afterEqOffset = line.start + keyMatch[1].length;
        let scanPos = afterEqOffset;
        while (scanPos < tableEnd && /[ \t\r\n]/.test(text[scanPos])) {
          scanPos += 1;
        }
        if (text[scanPos] !== '[') {
          throw new Error(`config.toml 中 ${CODEX_KEY_NAME} 的值不是数组`);
        }
        const parsedArr = parseTomlStringArray(text, scanPos);
        let keyLineEnd = parsedArr.arrayEnd + 1;
        while (keyLineEnd < text.length && text[keyLineEnd] !== '\n') {
          keyLineEnd += 1;
        }
        if (keyLineEnd < text.length && text[keyLineEnd] === '\n') {
          keyLineEnd += 1;
        }
        return {
          tableFound: true,
          keyFound: true,
          tableHeaderStart,
          tableBodyStart,
          tableEnd,
          keyLineStart: line.start,
          keyLineEnd,
          arrayStart: parsedArr.arrayStart,
          arrayEnd: parsedArr.arrayEnd,
          elements: parsedArr.elements,
        };
      }
    }
    advanceTomlLineState(line.content, bodyLex);
  }

  return {
    tableFound: true,
    keyFound: false,
    tableHeaderStart,
    tableBodyStart,
    tableEnd,
  };
}

// 定位 writable_roots；解析失败时抛出带文件路径的错误
function locateCodexWritableRootsOrThrow(text, tomlPath) {
  try {
    return locateCodexWritableRoots(text);
  } catch (err) {
    throw new Error(`解析 Codex 配置文件失败：${tomlPath}（${err.message}）`);
  }
}

// 检查 Codex config.toml 的 [sandbox_workspace_write].writable_roots 是否已包含 dirPath
function hasCodexWritableRoot(tomlPath, dirPath) {
  if (!tomlPath || !fs.existsSync(tomlPath)) {
    return false;
  }
  try {
    const text = fs.readFileSync(tomlPath, 'utf8');
    const loc = locateCodexWritableRoots(text);
    if (!loc.tableFound || !loc.keyFound) {
      return false;
    }
    return loc.elements.some((el) => isSameDirectory(el.value, dirPath));
  } catch {
    return false;
  }
}

// 将记忆库目录安全加入 Codex config.toml 的 [sandbox_workspace_write].writable_roots
function ensureCodexWritableRoot(tomlPath, dirPath, { home }) {
  const encodedDir = JSON.stringify(dirPath);

  if (!fs.existsSync(tomlPath)) {
    fs.mkdirSync(path.dirname(tomlPath), { recursive: true });
    const content = `[${CODEX_TABLE_NAME}]\n${CODEX_KEY_NAME} = [${encodedDir}]\n`;
    fs.writeFileSync(tomlPath, content, 'utf8');
    return {
      changed: true,
      alreadyPresent: false,
      record: {
        tool: 'codex',
        filePath: tomlPath,
        directory: dirPath,
        createdFile: true,
        createdSection: true,
        createdKey: true,
      },
    };
  }

  const existing = fs.readFileSync(tomlPath, 'utf8');
  const loc = locateCodexWritableRootsOrThrow(existing, tomlPath);
  if (loc.conflictingDefinition) {
    throw new Error(
      `${tomlPath} 已用内联表或点号键定义 ${CODEX_TABLE_NAME}，无法自动修改，请手动在其中加入 ${CODEX_KEY_NAME} = [${encodedDir}]`
    );
  }

  // 情况 2：表不存在 -> 备份并在末尾新建表
  if (!loc.tableFound) {
    backupFile(tomlPath, home);
    let nextText;
    if (existing.trim() === '') {
      nextText = `[${CODEX_TABLE_NAME}]\n${CODEX_KEY_NAME} = [${encodedDir}]\n`;
    } else {
      const sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
      nextText = `${existing}${sep}[${CODEX_TABLE_NAME}]\n${CODEX_KEY_NAME} = [${encodedDir}]\n`;
    }
    fs.writeFileSync(tomlPath, nextText, 'utf8');
    return {
      changed: true,
      alreadyPresent: false,
      record: {
        tool: 'codex',
        filePath: tomlPath,
        directory: dirPath,
        createdFile: false,
        createdSection: true,
        createdKey: true,
      },
    };
  }

  // 情况 3：表存在但无 writable_roots -> 备份并在表头下一行插入
  if (!loc.keyFound) {
    backupFile(tomlPath, home);
    const before = existing.slice(0, loc.tableBodyStart);
    const after = existing.slice(loc.tableBodyStart);
    const prefix = before.endsWith('\n') ? before : `${before}\n`;
    const nextText = `${prefix}${CODEX_KEY_NAME} = [${encodedDir}]\n${after}`;
    fs.writeFileSync(tomlPath, nextText, 'utf8');
    return {
      changed: true,
      alreadyPresent: false,
      record: {
        tool: 'codex',
        filePath: tomlPath,
        directory: dirPath,
        createdFile: false,
        createdSection: false,
        createdKey: true,
      },
    };
  }

  // 情况 4：已有 writable_roots -> 已包含则不重复添加，否则增补数组元素
  if (loc.elements.some((el) => isSameDirectory(el.value, dirPath))) {
    return { changed: false, alreadyPresent: true, record: null };
  }

  backupFile(tomlPath, home);
  const rawArray = existing.slice(loc.arrayStart, loc.arrayEnd + 1);
  let nextText;

  if (loc.elements.length === 0) {
    nextText = `${existing.slice(0, loc.arrayStart)}[${encodedDir}]${existing.slice(loc.arrayEnd + 1)}`;
  } else if (!rawArray.includes('\n')) {
    const lastEl = loc.elements[loc.elements.length - 1];
    const tailBetween = existing.slice(lastEl.rawEnd, loc.arrayEnd);
    const commaIdx = tailBetween.indexOf(',');
    if (commaIdx === -1) {
      nextText = `${existing.slice(0, lastEl.rawEnd)}, ${encodedDir}${existing.slice(lastEl.rawEnd)}`;
    } else {
      const insertPos = lastEl.rawEnd + commaIdx + 1;
      nextText = `${existing.slice(0, insertPos)} ${encodedDir}${existing.slice(insertPos)}`;
    }
  } else {
    const lastEl = loc.elements[loc.elements.length - 1];
    const tailAfterLast = existing.slice(lastEl.rawEnd, loc.arrayEnd);
    const firstCommentOrNl = tailAfterLast.search(/[#\r\n]/);
    const headSegment =
      firstCommentOrNl === -1 ? tailAfterLast : tailAfterLast.slice(0, firstCommentOrNl);
    const hasTrailingComma = headSegment.includes(',');

    const closeLineStart = existing.lastIndexOf('\n', loc.arrayEnd) + 1;
    const prevElLineStart = existing.lastIndexOf('\n', lastEl.rawStart - 1) + 1;
    const indentMatch = /^[ \t]*/.exec(existing.slice(prevElLineStart, lastEl.rawStart));
    const indent = indentMatch && indentMatch[0] ? indentMatch[0] : '  ';

    if (hasTrailingComma) {
      nextText = `${existing.slice(0, closeLineStart)}${indent}${encodedDir},\n${existing.slice(closeLineStart)}`;
    } else {
      nextText =
        `${existing.slice(0, lastEl.rawEnd)},` +
        `${existing.slice(lastEl.rawEnd, closeLineStart)}` +
        `${indent}${encodedDir},\n` +
        `${existing.slice(closeLineStart)}`;
    }
  }

  fs.writeFileSync(tomlPath, nextText, 'utf8');
  return {
    changed: true,
    alreadyPresent: false,
    record: {
      tool: 'codex',
      filePath: tomlPath,
      directory: dirPath,
      createdFile: false,
      createdSection: false,
      createdKey: false,
    },
  };
}

// 从 Codex config.toml 中只移除由 install 添加的那一项目录配置
function removeCodexWritableRoot(record) {
  if (!record || !record.filePath || !fs.existsSync(record.filePath)) {
    return false;
  }

  let existing;
  let loc;
  try {
    existing = fs.readFileSync(record.filePath, 'utf8');
    loc = locateCodexWritableRoots(existing);
  } catch {
    return false;
  }

  if (!loc.tableFound || !loc.keyFound) {
    return false;
  }

  const remaining = loc.elements.filter((el) => !isSameDirectory(el.value, record.directory));
  if (remaining.length === loc.elements.length) {
    return false;
  }

  const rawArray = existing.slice(loc.arrayStart, loc.arrayEnd + 1);
  if (remaining.length > 0) {
    const rawTokens = remaining.map((el) => existing.slice(el.rawStart, el.rawEnd));
    const rebuiltArray = rawArray.includes('\n')
      ? `[\n${rawTokens.map((tok) => `  ${tok},`).join('\n')}\n]`
      : `[${rawTokens.join(', ')}]`;
    const nextText = `${existing.slice(0, loc.arrayStart)}${rebuiltArray}${existing.slice(loc.arrayEnd + 1)}`;
    fs.writeFileSync(record.filePath, nextText, 'utf8');
    return true;
  }

  // 移除后数组已无其他元素
  if (record.createdSection) {
    const bodyWithoutKey =
      existing.slice(loc.tableBodyStart, loc.keyLineStart) +
      existing.slice(loc.keyLineEnd, loc.tableEnd);
    const hasOtherStatements = bodyWithoutKey
      .split(/\r?\n/)
      .some((line) => line.replace(/#.*$/, '').trim() !== '');

    if (!hasOtherStatements) {
      let cutStart = loc.tableHeaderStart;
      if (cutStart > 0 && existing[cutStart - 1] === '\n') {
        if (cutStart >= 2 && existing[cutStart - 2] === '\n') {
          cutStart -= 1;
        }
      }
      const nextText = existing.slice(0, cutStart) + existing.slice(loc.tableEnd);
      if (record.createdFile && nextText.trim() === '') {
        fs.unlinkSync(record.filePath);
        return true;
      }
      fs.writeFileSync(record.filePath, nextText, 'utf8');
      return true;
    }
  }

  if (record.createdKey) {
    const nextText = existing.slice(0, loc.keyLineStart) + existing.slice(loc.keyLineEnd);
    fs.writeFileSync(record.filePath, nextText, 'utf8');
    return true;
  }

  const nextText = `${existing.slice(0, loc.arrayStart)}[]${existing.slice(loc.arrayEnd + 1)}`;
  fs.writeFileSync(record.filePath, nextText, 'utf8');
  return true;
}

// 为所有已启用且目录存在的工具配置记忆库写权限，返回更新后的受管权限记录列表
function applyToolPermissions({ adapters, memoryPath, home, previousPermissions = [] }) {
  const nextPermissions = [...previousPermissions];
  const configuredTools = [];

  const upsertRecord = (toolId, filePath, res) => {
    if (res.record) {
      const idx = nextPermissions.findIndex(
        (p) =>
          p.tool === toolId &&
          path.resolve(p.filePath) === path.resolve(filePath) &&
          isSameDirectory(p.directory, memoryPath)
      );
      if (idx >= 0) {
        nextPermissions[idx] = res.record;
      } else {
        nextPermissions.push(res.record);
      }
    }
    configuredTools.push(toolId);
  };

  // 预检：先解析全部待修改的配置文件，任一失败则在改动任何文件之前抛错
  for (const adapter of adapters || []) {
    if (!adapter || !adapter.toolDir || !fs.existsSync(adapter.toolDir)) {
      continue;
    }
    if (adapter.id === 'claude-code') {
      const settingsPath = getClaudeSettingsPath(adapter.toolDir);
      if (fs.existsSync(settingsPath)) {
        const parsed = readClaudeSettingsOrThrow(settingsPath);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error(`Claude 配置文件顶层必须是 JSON 对象：${settingsPath}`);
        }
      }
    } else if (adapter.id === 'codex') {
      const tomlPath = getCodexConfigTomlPath(adapter.toolDir);
      if (fs.existsSync(tomlPath)) {
        const loc = locateCodexWritableRootsOrThrow(fs.readFileSync(tomlPath, 'utf8'), tomlPath);
        if (loc.conflictingDefinition) {
          throw new Error(
            `${tomlPath} 已用内联表或点号键定义 ${CODEX_TABLE_NAME}，无法自动修改，请手动在其中加入 ${CODEX_KEY_NAME} = [${JSON.stringify(memoryPath)}]`
          );
        }
      }
    }
  }

  for (const adapter of adapters || []) {
    if (!adapter || !adapter.toolDir || !fs.existsSync(adapter.toolDir)) {
      continue;
    }
    if (adapter.id === 'claude-code') {
      const settingsPath = getClaudeSettingsPath(adapter.toolDir);
      const res = ensureClaudeDirPermission(settingsPath, memoryPath, { home });
      upsertRecord('claude-code', settingsPath, res);
    } else if (adapter.id === 'codex') {
      const tomlPath = getCodexConfigTomlPath(adapter.toolDir);
      const res = ensureCodexWritableRoot(tomlPath, memoryPath, { home });
      upsertRecord('codex', tomlPath, res);
    }
  }

  return { permissions: nextPermissions, configuredTools };
}

// 卸载时遍历 state.json 记录的权限项，只移除本工具添加的那一项
function removeRecordedPermissions(recordedPermissions) {
  const removed = [];
  for (const item of recordedPermissions || []) {
    if (!item || !item.tool) {
      continue;
    }
    let ok = false;
    if (item.tool === 'claude-code') {
      ok = removeClaudeDirPermission(item);
    } else if (item.tool === 'codex') {
      ok = removeCodexWritableRoot(item);
    }
    if (ok) {
      removed.push(item.filePath);
    }
  }
  return { removed };
}

module.exports = {
  getClaudeSettingsPath,
  getCodexConfigTomlPath,
  hasClaudeDirPermission,
  ensureClaudeDirPermission,
  removeClaudeDirPermission,
  locateCodexWritableRoots,
  hasCodexWritableRoot,
  ensureCodexWritableRoot,
  removeCodexWritableRoot,
  applyToolPermissions,
  removeRecordedPermissions,
};
