'use strict';

const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { createPrompter } = require('./prompt');
const { findMissingExternalItems } = require('./doctor');

// 判断回答是否为确认执行（y / yes / 是 / 1）
function isConfirmed(answer) {
  const normalized = String(answer || '').trim().toLowerCase();
  return normalized === 'y' || normalized === 'yes' || normalized === '是' || normalized === '1';
}

// 第三方 skill 与插件的安装检测复用 doctor 中的实现（Claude 插件读取 installed_plugins.json 判断）

// 默认外部安装命令执行器
function defaultExecCommand(command, { cwd, env }) {
  execSync(command, {
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: '0' },
    stdio: 'ignore',
    timeout: 120000,
  });
}

// 列出本机未安装的第三方 skill 和插件，逐个询问后执行安装命令（install 第 4 步）
function installExternalSkills({
  memoryRoot,
  kitPath,
  home,
  env = process.env,
  ask,
  execCommand = defaultExecCommand,
  stdout = process.stdout,
}) {
  const { missingSkills, missingPlugins } = findMissingExternalItems({
    memoryRoot,
    kitPath,
    home,
    env,
  });

  const installedSkills = [];
  const skippedSkills = [];
  const installedPlugins = [];
  const skippedPlugins = [];

  if (missingSkills.length === 0 && missingPlugins.length === 0) {
    return {
      installedSkills,
      skippedSkills,
      installedPlugins,
      skippedPlugins,
    };
  }

  // 非交互环境且未注入 ask 函数时默认跳过，避免后台或非交互测试阻塞等待输入
  const canPrompt = typeof ask === 'function' || Boolean(process.stdin && process.stdin.isTTY);
  const prompt = canPrompt ? createPrompter({ ask, stdout }) : () => 'n';

  for (const skill of missingSkills) {
    const answer = prompt(
      `未安装第三方 skill "${skill.name}"（缺失工具：${skill.missingInTools.join(', ')}，命令：${skill.install}），是否安装？[y/N] `
    );
    if (isConfirmed(answer)) {
      execCommand(skill.install, { cwd: memoryRoot, env, home });
      installedSkills.push(skill.name);
      if (stdout && typeof stdout.write === 'function') {
        stdout.write(`已安装第三方 skill：${skill.name}\n`);
      }
    } else {
      skippedSkills.push(skill.name);
    }
  }

  for (const plugin of missingPlugins) {
    const answer = prompt(
      `未安装插件 "${plugin.name}"（工具：${plugin.tool}，命令：${plugin.install}），是否安装？[y/N] `
    );
    if (isConfirmed(answer)) {
      execCommand(plugin.install, { cwd: memoryRoot, env, home });
      installedPlugins.push(plugin.name);
      if (stdout && typeof stdout.write === 'function') {
        stdout.write(`已安装插件：${plugin.name}\n`);
      }
    } else {
      skippedPlugins.push(plugin.name);
    }
  }

  return {
    installedSkills,
    skippedSkills,
    installedPlugins,
    skippedPlugins,
  };
}

module.exports = {
  findMissingExternalItems,
  installExternalSkills,
};
