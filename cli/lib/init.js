'use strict';

const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { expandHome } = require('./home');
const { createPrompter } = require('./prompt');

// 递归将模板目录复制到目标记忆库目录（已存在的文件不覆盖）
function copyTemplateTree(srcDir, destDir, createdFiles) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name)
  );

  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destName = entry.name === 'gitignore' ? '.gitignore' : entry.name;
    const destPath = path.join(destDir, destName);

    if (entry.isDirectory()) {
      copyTemplateTree(srcPath, destPath, createdFiles);
    } else if (entry.isFile()) {
      if (!fs.existsSync(destPath)) {
        fs.copyFileSync(srcPath, destPath);
        createdFiles.push(destPath);
      }
    }
  }
}

// 从 templates/ 生成记忆库骨架，初始化 git 仓库并配置仓库级 user.name 与 user.email
function runInit({
  targetPath,
  kitPath,
  home,
  env = process.env,
  ask,
  stdout = process.stdout,
}) {
  if (!targetPath || typeof targetPath !== 'string' || !targetPath.trim()) {
    throw new Error('缺少记忆库路径参数，用法：ai-memory init <路径>');
  }

  const templatesDir = path.join(kitPath, 'templates');
  if (!fs.existsSync(templatesDir)) {
    throw new Error(`模板目录不存在：${templatesDir}`);
  }

  const memoryRoot = path.resolve(expandHome(targetPath.trim(), home));
  const prompt = createPrompter({ ask, stdout });

  const userName = prompt('请输入记忆库 Git 提交姓名（user.name）：');
  const userEmail = prompt('请输入记忆库 Git 提交邮箱（user.email）：');
  if (!userName || !userEmail) {
    throw new Error('必须提供记忆库 git 提交姓名与邮箱');
  }

  const createdFiles = [];
  copyTemplateTree(templatesDir, memoryRoot, createdFiles);

  // 确保 skills/ 目录存在
  fs.mkdirSync(path.join(memoryRoot, 'skills'), { recursive: true });

  // 提交者身份写入 memory.config.json，随仓库同步到其他电脑，供 install 设置仓库级 git 配置
  const configPath = path.join(memoryRoot, 'memory.config.json');
  const memoryConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  memoryConfig.author = { name: userName, email: userEmail };
  fs.writeFileSync(configPath, `${JSON.stringify(memoryConfig, null, 2)}\n`, 'utf8');

  // 生成或保留 .ai-memory-repo 唯一 ID
  const repoIdPath = path.join(memoryRoot, '.ai-memory-repo');
  let repoId = '';
  if (fs.existsSync(repoIdPath)) {
    repoId = fs.readFileSync(repoIdPath, 'utf8').trim();
  }
  if (!repoId) {
    repoId = crypto.randomUUID();
    fs.writeFileSync(repoIdPath, `${repoId}\n`, 'utf8');
    createdFiles.push(repoIdPath);
  }

  const gitEnv = {
    ...env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: (env && env.GIT_SSH_COMMAND) || 'ssh -o BatchMode=yes',
    GIT_CEILING_DIRECTORIES: path.dirname(memoryRoot),
  };

  execFileSync('git', ['init'], {
    cwd: memoryRoot,
    env: gitEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10000,
  });

  execFileSync('git', ['symbolic-ref', 'HEAD', 'refs/heads/main'], {
    cwd: memoryRoot,
    env: gitEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });

  execFileSync('git', ['config', '--local', 'user.name', userName], {
    cwd: memoryRoot,
    env: gitEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });

  execFileSync('git', ['config', '--local', 'user.email', userEmail], {
    cwd: memoryRoot,
    env: gitEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 5000,
  });

  if (stdout && typeof stdout.write === 'function') {
    stdout.write(`已初始化记忆库：${memoryRoot}（ID：${repoId}）\n`);
    stdout.write(`已配置仓库级 Git 身份：${userName} <${userEmail}>\n`);
    stdout.write(
      `下一步请在 GitHub 创建私有仓库并执行：cd "${memoryRoot}" && git remote add origin <私有仓库地址>\n`
    );
  }

  return {
    memoryRoot,
    repoId,
    userName,
    userEmail,
    createdFiles,
  };
}

module.exports = {
  copyTemplateTree,
  runInit,
};
