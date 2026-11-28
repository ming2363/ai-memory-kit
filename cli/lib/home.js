'use strict';

const os = require('node:os');
const path = require('node:path');

// 解析当前生效的用户主目录，测试环境变量 AI_MEMORY_HOME 优先级最高
function resolveHome(env = process.env) {
  if (env && typeof env.AI_MEMORY_HOME === 'string' && env.AI_MEMORY_HOME.trim() !== '') {
    return path.resolve(env.AI_MEMORY_HOME.trim());
  }
  if (env && typeof env.HOME === 'string' && env.HOME.trim() !== '') {
    return path.resolve(env.HOME.trim());
  }
  if (env && typeof env.USERPROFILE === 'string' && env.USERPROFILE.trim() !== '') {
    return path.resolve(env.USERPROFILE.trim());
  }
  return path.resolve(os.homedir());
}

// 将以 ~ 或 ~/ 开头的路径展开到指定主目录
function expandHome(p, home) {
  if (typeof p !== 'string' || p === '') {
    return p;
  }
  if (p === '~') {
    return home;
  }
  if (p.startsWith('~/') || p.startsWith('~\\')) {
    return path.join(home, p.slice(2));
  }
  return p;
}

// 返回本机配置目录 ~/.config/ai-memory-kit
function getConfigDir(home) {
  return path.join(home, '.config', 'ai-memory-kit');
}

module.exports = {
  resolveHome,
  expandHome,
  getConfigDir,
};
