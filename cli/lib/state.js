'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { getConfigDir } = require('./home');

// 返回 local.json 路径
function getLocalConfigPath(home) {
  return path.join(getConfigDir(home), 'local.json');
}

// 返回 state.json 路径
function getStatePath(home) {
  return path.join(getConfigDir(home), 'state.json');
}

// 读取本机安装配置 local.json；不存在时返回 null
function readLocalConfig(home) {
  const filePath = getLocalConfigPath(home);
  if (!fs.existsSync(filePath)) {
    return null;
  }
  return parseJsonFileOrThrow(filePath);
}

// 读取并解析 JSON 文件；解析失败时抛出带文件路径的错误
function parseJsonFileOrThrow(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (err) {
    throw new Error(`解析 JSON 文件失败：${filePath}（${err.message}）`);
  }
}

// 写入本机安装配置 local.json
function writeLocalConfig(home, config) {
  const filePath = getLocalConfigPath(home);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

// 生成空白 state.json 默认对象
function createEmptyState() {
  return {
    imported: [],
    rewritten: {},
    createdFiles: [],
    managedFiles: [],
    links: [],
    permissions: [],
  };
}

// 读取运行状态 state.json 并补齐缺省字段（若存在 sync 状态则原样保留）
function readState(home) {
  const filePath = getStatePath(home);
  const empty = createEmptyState();
  if (!fs.existsSync(filePath)) {
    return empty;
  }

  const raw = parseJsonFileOrThrow(filePath);
  const state = {
    imported: Array.isArray(raw.imported) ? raw.imported : [],
    rewritten: raw.rewritten && typeof raw.rewritten === 'object' ? raw.rewritten : {},
    createdFiles: Array.isArray(raw.createdFiles) ? raw.createdFiles : [],
    managedFiles: Array.isArray(raw.managedFiles) ? raw.managedFiles : [],
    links: Array.isArray(raw.links) ? raw.links : [],
    permissions: Array.isArray(raw.permissions) ? raw.permissions : [],
  };
  if (raw.sync && typeof raw.sync === 'object' && !Array.isArray(raw.sync)) {
    state.sync = raw.sync;
  }
  // install 新建的 skills 目录记录（仅在存在时保留，供 uninstall 清理空目录）
  if (Array.isArray(raw.createdDirs) && raw.createdDirs.length > 0) {
    state.createdDirs = raw.createdDirs;
  }
  return state;
}

// 写入运行状态 state.json
function writeState(home, state) {
  const filePath = getStatePath(home);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

module.exports = {
  getLocalConfigPath,
  getStatePath,
  readLocalConfig,
  writeLocalConfig,
  createEmptyState,
  readState,
  writeState,
};
