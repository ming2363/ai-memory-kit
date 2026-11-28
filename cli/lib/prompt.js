'use strict';

const fs = require('node:fs');

// 从文件描述符同步读取单行输入（零第三方依赖）
function readLineFromFd(fd) {
  const chunks = [];
  const buf = Buffer.alloc(1);
  while (true) {
    let bytesRead = 0;
    try {
      bytesRead = fs.readSync(fd, buf, 0, 1, null);
    } catch (err) {
      if (err && err.code === 'EAGAIN') {
        continue;
      }
      break;
    }
    if (bytesRead === 0) {
      break;
    }
    if (buf[0] === 0x0a) {
      break;
    }
    chunks.push(buf[0]);
  }
  return Buffer.from(chunks).toString('utf8').replace(/\r$/, '');
}

// 创建可注入的同步问答函数；测试可传入自定义 ask 函数，终端环境下使用标准输入输出
function createPrompter({ ask, stdin = process.stdin, stdout = process.stdout } = {}) {
  if (typeof ask === 'function') {
    return (question) => String(ask(question) ?? '').trim();
  }

  return (question) => {
    if (stdout && typeof stdout.write === 'function') {
      stdout.write(question);
    }
    const fd = stdin && typeof stdin.fd === 'number' ? stdin.fd : 0;
    return readLineFromFd(fd).trim();
  };
}

module.exports = {
  readLineFromFd,
  createPrompter,
};
