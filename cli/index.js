#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { resolveHome } = require('./lib/home');
const { runRender } = require('./lib/render');
const { runDoctor, formatDoctorReport } = require('./lib/doctor');
const { runInstall } = require('./lib/install');
const { runUninstall } = require('./lib/uninstall');
const { runInit } = require('./lib/init');
const { runImport } = require('./lib/import');
const { runSync } = require('./lib/sync');

// 解析命令行参数与开关
function parseArgs(argv) {
  const positional = [];
  const flags = {
    force: false,
    help: false,
    dryRun: false,
    allowLarge: false,
    authorName: undefined,
    authorEmail: undefined,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') {
      flags.force = true;
    } else if (arg === '--dry-run') {
      flags.dryRun = true;
    } else if (arg === '--allow-large') {
      flags.allowLarge = true;
    } else if (arg === '--author-name') {
      flags.authorName = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--author-name=')) {
      flags.authorName = arg.slice('--author-name='.length);
    } else if (arg === '--author-email') {
      flags.authorEmail = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--author-email=')) {
      flags.authorEmail = arg.slice('--author-email='.length);
    } else if (arg === '-h' || arg === '--help') {
      flags.help = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`未知选项：${arg}`);
    } else {
      positional.push(arg);
    }
  }

  const command = positional.length > 0 ? positional[0] : null;
  return {
    command,
    positional: positional.slice(1),
    flags,
  };
}

function formatHelp() {
  return [
    '用法：ai-memory <命令> [参数]',
    '',
    '命令：',
    '  init <记忆库路径>                                                               从模板生成记忆库骨架并初始化 git 仓库',
    '  import [记忆库路径]                                                             导入本机已有的全局规则与各工具 skills',
    '  install [记忆库路径] [--force] [--author-name <姓名>] [--author-email <邮箱>]  安装入口区块、目录权限、skills 链接与后台同步任务',
    '  render [--force]                                                                重新渲染入口区块与 skills 链接',
    '  sync [--dry-run] [--allow-large]                                                执行一次记忆库同步',
    '  doctor                                                                          检查安装状态、同步记录与配置健康度',
    '  uninstall                                                                       撤销安装、注销后台任务并恢复全局规则与权限配置',
  ].join('\n');
}

function printRenderSummary(stdout, renderResult) {
  for (const item of renderResult.renderedTools) {
    stdout.write(
      `已更新工具：${item.tool}（区块动作：${item.blockAction}，大小：${item.byteLength} 字节，链接：${item.linkCount} 个）\n`
    );
  }
  for (const skip of renderResult.skippedTools) {
    stdout.write(`已跳过工具：${skip.tool}（${skip.reason}：${skip.toolDir}）\n`);
  }
  for (const conflict of renderResult.conflicts) {
    stdout.write(
      `链接冲突：${conflict.tool}/${conflict.name}（${conflict.reason}：${conflict.linkPath}）\n`
    );
  }
}

function printDryRunSummary(stdout, result) {
  for (const check of result.checks || []) {
    const tag = check.ok ? '[通过]' : '[未通过]';
    stdout.write(`${tag} ${check.stage}：${check.message}\n`);
  }
  if (Array.isArray(result.filesToCommit) && result.filesToCommit.length > 0) {
    stdout.write(`待提交文件（${result.filesToCommit.length} 个）：\n`);
    for (const file of result.filesToCommit) {
      stdout.write(`  - ${file}\n`);
    }
  } else {
    stdout.write('待提交文件：无\n');
  }
  if (Array.isArray(result.unwhitelistedFiles) && result.unwhitelistedFiles.length > 0) {
    stdout.write(`未纳入白名单文件：${result.unwhitelistedFiles.join(', ')}\n`);
  }
}

// 执行 CLI 命令并返回退出码（install / render / doctor / uninstall 保持同步返回 number；sync 返回 Promise<number>）
function runCli(
  argv,
  {
    env = process.env,
    stdout = process.stdout,
    stderr = process.stderr,
    kitPath = path.resolve(__dirname, '..'),
    platform = process.platform,
    nodeVersion = process.versions.node,
    ask,
    execCommand,
    httpGet,
    launchctlRunner,
    osascriptRunner,
    secretScanOptions,
    syncOptions = {},
  } = {}
) {
  try {
    const { command, positional, flags } = parseArgs(argv);

    if (flags.help || !command) {
      stdout.write(`${formatHelp()}\n`);
      return command || flags.help ? 0 : 1;
    }

    const home = resolveHome(env);
    if (command === 'init') {
      runInit({ targetPath: positional[0], kitPath, home, env, ask, stdout });
      return 0;
    }
    if (command === 'import') {
      runImport({ memoryRoot: positional[0], kitPath, home, env, ask, stdout });
      return 0;
    }

    if (command === 'install') {
      const result = runInstall({
        ask, execCommand, stdout,
        memoryRoot: positional[0],
        kitPath,
        home,
        env,
        force: flags.force,
        platform,
        nodeVersion,
        authorName: flags.authorName,
        authorEmail: flags.authorEmail,
        httpGet,
        launchctlRunner,
      });
      printRenderSummary(stdout, result.renderResult);
      stdout.write(`${formatDoctorReport(result.doctorReport)}\n`);
      return 0;
    }

    if (command === 'render') {
      const renderResult = runRender({
        home,
        env,
        kitPath,
        force: flags.force,
        platform,
      });
      printRenderSummary(stdout, renderResult);
      return 0;
    }

    if (command === 'doctor') {
      const report = runDoctor({
        home,
        env,
        kitPath,
        platform,
        launchctlRunner,
        secretScanOptions,
      });
      stdout.write(`${formatDoctorReport(report)}\n`);
      return report.ok ? 0 : 1;
    }

    if (command === 'uninstall') {
      const res = runUninstall({
        home,
        platform,
        env,
        launchctlRunner,
      });
      const fileTotal =
        res.restoredFromBackup.length + res.removedBlocks.length + res.deletedCreatedFiles.length;
      const restoreNote =
        res.restoredLinks.length > 0 ? `，恢复原链接 ${res.restoredLinks.length} 个` : '';
      const launchdNote = res.launchdUnregistered ? '，已注销后台同步任务' : '';
      stdout.write(
        `已卸载：处理全局文件 ${fileTotal} 个，删除链接 ${res.removedLinks.length} 个${restoreNote}${launchdNote}\n`
      );
      return 0;
    }

    if (command === 'sync') {
      return runSync({
        home,
        env,
        kitPath,
        dryRun: flags.dryRun,
        allowLarge: flags.allowLarge,
        platform,
        httpGet,
        osascriptRunner,
        secretScanOptions,
        ...syncOptions,
      }).then(
        (syncRes) => {
          if (flags.dryRun) {
            printDryRunSummary(stdout, syncRes);
            return syncRes.ok ? 0 : 1;
          }
          if (syncRes.ok) {
            stdout.write(`${syncRes.message}\n`);
            return 0;
          }
          stderr.write(`${syncRes.message}\n`);
          return 1;
        },
        (err) => {
          stderr.write(`${err.message}\n`);
          return 1;
        }
      );
    }

    stderr.write(`未知命令：${command}\n`);
    return 1;
  } catch (err) {
    stderr.write(`${err.message}\n`);
    return 1;
  }
}

if (require.main === module) {
  Promise.resolve(runCli(process.argv.slice(2))).then((code) => {
    process.exitCode = code;
  });
}

module.exports = {
  parseArgs,
  runCli,
};
