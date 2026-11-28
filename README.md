<div align="center">

# 🧠 ai-memory-kit · 个人 AI 记忆库框架

**🪪 换 AI、换电脑，新 AI 都立刻知道你是谁、会什么、做过哪些项目**

身份档案 · 项目档案 · 共享规则 · 自写 skills · 后台自动同步

[![Version](https://img.shields.io/github/v/tag/ming2363/ai-memory-kit?label=版本&color=blue)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
![Node](https://img.shields.io/badge/Node.js-≥18-339933)
![Dependencies](https://img.shields.io/badge/第三方依赖-0-brightgreen)
![Claude Code](https://img.shields.io/badge/Claude_Code-支持-D97757)
![Codex](https://img.shields.io/badge/Codex-支持-412991)
![Antigravity](https://img.shields.io/badge/Antigravity-支持-4285F4)

[🧩 两个仓库](#-两个仓库) · [🔄 它怎么工作](#-它怎么工作) · [📦 安装](#-安装) · [🚀 日常使用](#-日常使用) · [🛡️ 同步安全](#️-后台同步的三道闸) · [⌨️ 命令](#️-命令参考) · [📋 版本记录](CHANGELOG.md)

<br/>

<img src="assets/demo.svg" alt="ai-memory-kit 演示：新电脑上三条命令完成安装，之后 AI 直接知道你的身份和项目，说“记一下”就写进记忆库" width="720"/>

</div>

---

## ✨ 为什么做这个

😮‍💨 每换一个 AI 工具、每换一台电脑，都要从头介绍一遍自己：

> 🙋 "我是做 Java 后端的，公司项目用 Spring Boot + PostgreSQL……"
> 🔁 "这个项目的报告生成流程是这样的……"
> 📋 "我的编码规范是……提交信息用中文……"

🧳 这些东西其实一直都没变，变的只是 AI 和电脑：

| 🪪 你是谁 | 🛠️ 会用什么 | 📁 做过什么 | 📏 怎么做事 |
|:-:|:-:|:-:|:-:|
| 职位、行业、工作内容 | 技术栈、常用工具、自写 skills | 项目目标、架构、主流程 | 编码规范、提交习惯、禁令 |

💡 ai-memory-kit 把这些写进**你自己的 GitHub 私有仓库**，再接到每个 AI 工具上：

- 🔌 **一处维护，三家共用**：Claude Code、Codex、Antigravity 读同一份记忆、同一套规则、同一批 skills
- 🪶 **按需读取，不占额度**：全局规则里只放一个不超过 8 KB 的入口，档案正文用到时才读
- ✍️ **说一句"记一下"就写进去**：AI 直接改 Markdown，你事后看 git 记录就行
- 🔄 **后台自动同步**：每 10 分钟提交并推送一次，换电脑 `git clone` 下来就接上
- ↩️ **随时能撤**：安装前自动备份，`uninstall` 恢复到安装前的样子

## 🧩 两个仓库

框架和记忆分开放：方法和工具公开，你的真实记忆只在私有仓库里。

```mermaid
flowchart LR
    subgraph 公开["🌐 ai-memory-kit（公开，本仓库）"]
        CLI["⌨️ 命令行<br/>init · import · install · sync · doctor"]
        SK["🧰 内置 skills<br/>memory-update · memory-bootstrap"]
        TP["📐 模板与规范"]
    end
    subgraph 私有["🔒 my-ai-memory（你的私有仓库）"]
        P["🪪 profile/<br/>身份 · 技术栈"]
        J["📁 projects/<br/>项目档案"]
        R["📏 rules/<br/>共享规则 + 各工具规则"]
        S["🧩 skills/<br/>自写 skills"]
    end
    CLI -- 安装与同步 --> 私有
    私有 -- 入口区块 · skills 链接 --> T1["🟠 Claude Code"]
    私有 -- 入口区块 · skills 链接 --> T2["🟣 Codex"]
    私有 -- 入口区块 · skills 链接 --> T3["🔵 Antigravity"]
```

| | 🌐 ai-memory-kit | 🔒 my-ai-memory |
|---|---|---|
| 放什么 | 命令行、内置 skills、模板、规范、示例 | 你的身份、项目、规则、自写 skills |
| 可见性 | 公开 | **必须私有**，公开仓库会被拒绝同步 |
| 谁来改 | 框架作者 | 你和你的 AI |

## 🔄 它怎么工作

### 📖 读：入口区块 + 按需读取

`install` 在每个工具的全局规则文件末尾写入一个入口区块：

| 软件 | 📄 全局规则文件 | 🧩 skills 目录 |
|---|---|---|
| 🟠 Claude Code | `~/.claude/CLAUDE.md` | `~/.claude/skills` |
| 🟣 Codex | `$CODEX_HOME/AGENTS.md` | `~/.codex/skills` |
| 🔵 Antigravity | `~/.gemini/GEMINI.md` | `~/.gemini/config/skills` |

入口区块里是记忆库的位置、读写规则，以及 `rules/shared.md` 和该工具专属规则的内容。区块外你原有的内容一个字都不动。

```mermaid
sequenceDiagram
    actor 你
    participant AI as 🤖 任一 AI 工具
    participant 入口 as 📄 入口区块（≤ 8 KB）
    participant 库 as 🔒 记忆库
    AI->>入口: 每次启动自动加载
    入口-->>AI: 共享规则 · 记忆库位置 · 读写规则
    你->>AI: 帮我改一下 aurora-grid-ems 的告警逻辑
    AI->>库: 按需读取 projects/aurora-grid-ems.md
    库-->>AI: 目标 · 架构 · 主流程 · 已知坑
    AI-->>你: 带着项目背景开始干活
```

### ✍️ 写：说一句就记下

你说"记一下""更新项目进展""整理记忆"时，内置的 `memory-update` skill 直接改记忆库里的 Markdown。AI 不执行任何 git 命令，提交和推送全部交给后台同步。

### 🔄 同步：后台每 10 分钟一次

```mermaid
flowchart LR
    A["⏰ 每 10 分钟<br/>或登录时"] --> B{"🪪 第一道闸<br/>是不是那个仓库"}
    B -- 否 --> X["⛔ 停止并记录原因"]
    B -- 是 --> C{"📋 第二道闸<br/>改的是不是该提交的"}
    C -- 否 --> X
    C -- 是 --> D["📝 第三道闸<br/>提交 · 拉取 · 推送"]
    D --> E["✅ 已同步到私有仓库"]
    E --> F["🔁 拉到新规则时<br/>自动重新渲染入口区块"]
```

## 📦 安装

> [!NOTE]
> 需要 Node.js ≥ 18 和 git，零第三方依赖。

### 💻 新电脑（已有记忆库）：3 条命令

```bash
git clone https://github.com/ming2363/ai-memory-kit.git ~/ai-memory-kit
git clone https://github.com/<你的用户名>/my-ai-memory.git ~/my-ai-memory
node ~/ai-memory-kit/cli/index.js install ~/my-ai-memory
```

### 🌱 第一次建档（只做一次）

先在 GitHub 上建一个**空的私有仓库**（不勾选 README、.gitignore、License），然后：

```mermaid
timeline
    title 第一次建档
    ① init : 🏗️ 生成记忆库骨架
           : 🪪 设置仓库专用的提交身份
    ② import : 📥 复制已有的全局规则
             : 🧩 扫描各工具的 skills
    ③ 首次推送 : 👀 审阅导入结果
               : ⬆️ push 到私有仓库
    ④ install : 🔌 接到三个工具上
              : ⏰ 注册后台同步
    ⑤ bootstrap : 🤖 AI 帮你整理规则、生成项目档案
```

1. 🏗️ **生成骨架**

   ```bash
   node ~/ai-memory-kit/cli/index.js init ~/my-ai-memory
   ```

   按提示填写记忆库专用的提交姓名和邮箱，只写进这个仓库，不会带上公司的全局 git 身份。

2. 📥 **导入本机已有内容**

   ```bash
   node ~/ai-memory-kit/cli/index.js import ~/my-ai-memory
   ```

   - 📄 三个工具的全局规则文件复制到 `rules/<工具>.md`
   - 🧩 各工具 skills 目录按真实路径去重后逐个询问：自己写的复制进 `skills/`，别人的记进 `skills-external.json` 安装清单
   - 🔗 列出已经失效的软链接
   - 🔒 只读不改，原文件保持原样

3. ⬆️ **审阅后首次推送**

   ```bash
   cd ~/my-ai-memory
   git remote add origin https://github.com/<你的用户名>/my-ai-memory.git
   git add . && git commit -m "首次建立个人记忆库"
   git push -u origin main
   ```

4. 🔌 **安装到本机**

   ```bash
   node ~/ai-memory-kit/cli/index.js install ~/my-ai-memory
   ```

5. 🤖 **让 AI 帮你建档**：在任一工具里说"用 memory-bootstrap 帮我建档"，它会：
   - 📏 把三份工具规则合并去重成 `rules/shared.md`
   - 📁 扫描你指定的项目目录，生成 `projects/<仓库名>.md` 初稿
   - 🪪 一问一答补全 `profile/identity.md`

   这一步改动的文件多，超过后台同步的单次上限，跑一次：

   ```bash
   node ~/ai-memory-kit/cli/index.js sync --allow-large
   ```

<details>
<summary>📂 <b>记忆库长什么样</b></summary>

```
my-ai-memory/
├── 🧠 README.md                   # 自动生成的"AI 眼中的我"总览
├── 🏷️ .ai-memory-repo             # 仓库身份标识，同步时校验
├── ⚙️ memory.config.json          # 启用的工具、同步间隔、提交身份
├── 📂 profile/
│   ├── 🪪 identity.md             # 你是谁（≤ 80 行，每次都会读）
│   └── 🛠️ stack-and-tools.md      # 技术栈与常用工具
├── 📂 projects/
│   ├── 📇 _index.md               # 项目索引
│   └── 📁 <仓库名>.md             # 目标 · 架构 · 主流程 · 已知坑
├── 📂 rules/
│   ├── 📏 shared.md               # 三个工具共用的规则
│   ├── 🟠 claude-code.md
│   ├── 🟣 codex.md
│   └── 🔵 antigravity.md
├── 📂 skills/                     # 自写 skills，自动链接到三个工具
└── 📋 skills-external.json        # 第三方 skills 的来源和安装命令
```

填好的样子见虚构人物"林远舟"的完整示例 [`examples/`](examples/)。

</details>

## 🚀 日常使用

装好以后基本不用管，正常和 AI 对话就行：

| 你说 | 🤖 AI 做什么 |
|---|---|
| "我最近在忙什么项目？" | 读 `projects/_index.md` 回答 |
| "记一下：告警推送改用 Kafka" | 写进对应的项目档案 |
| "更新一下这个项目的进展" | 按当前代码更新项目档案 |
| "整理记忆" | 合并重复内容，压缩超长的档案 |

🩺 检查一切是否正常：

```bash
node ~/ai-memory-kit/cli/index.js doctor
```

检查项包括：入口区块是否被改过、体积是否超限、skills 链接、目录权限、后台任务、最近 20 次同步、白名单外的文件和疑似密钥。

> [!TIP]
> 💡 改了 `rules/` 或 `skills/`，运行一次 `render` 就能更新到三个工具。

## 🛡️ 后台同步的三道闸

后台同步不会提交错东西，不会推到别的仓库，也不会把无关文件带进去：

| 闸 | 🔍 检查什么 | 🚫 不通过时 |
|---|---|---|
| 🪪 **仓库身份** | 仓库根目录与登记的一致 · `.ai-memory-repo` 标识一致 · origin 地址一致 · 在登记的分支上 · 没有未完成的合并或变基 · GitHub 仓库必须私有 | 停止，记录原因 |
| 📋 **提交内容** | 只暂存白名单内的文件 · 单文件 ≤ 1 MB · 不含嵌套 `.git` 和指向库外的软链接 · 一次最多改 50 个、删 5 个且不超过 20% · 扫描疑似密钥（装了 gitleaks 就用 gitleaks） | 白名单外的文件不提交，由 doctor 列出；其余情况停止 |
| 📝 **提交与推送** | 使用仓库专用的提交身份 · 推送到登记的地址和分支 · 从不 `--force` · 拉取冲突时中止变基 | 保留本地提交，下次再推 |

### 🪶 资源占用

| 项 | 上限 |
|---|---|
| ⏰ 运行频率 | 每 10 分钟一次，单次最长 2 分钟，带锁防重入 |
| 📜 日志 | 1 MB 自动轮转，最多保留 2 份 |
| 🌐 网络 | 私有性检查结果缓存 24 小时 |
| 📄 上下文 | 入口区块 ≤ 8 KB，`identity.md` ≤ 80 行 |

## ⌨️ 命令参考

所有命令都通过 `node ~/ai-memory-kit/cli/index.js <命令>` 运行：

| 命令 | 说明 |
|---|---|
| `init <路径>` | 从模板生成记忆库骨架并初始化 git 仓库 |
| `import [记忆库路径]` | 导入本机已有的全局规则和各工具 skills |
| `install [记忆库路径] [--force] [--author-name <姓名>] [--author-email <邮箱>]` | 备份 → 配置目录权限 → 写入入口区块 → 建立 skills 链接 → 安装第三方 skills → 注册后台同步 → 自检 |
| `render [--force]` | 按记忆库当前内容重新生成入口区块和 skills 链接 |
| `sync [--dry-run] [--allow-large]` | 立即同步一次；`--dry-run` 只列出会提交什么 |
| `doctor` | 健康检查与同步记录 |
| `uninstall` | 注销后台任务，恢复全局规则、目录权限和 skills 目录 |

<details>
<summary>🖥️ <b>系统支持</b></summary>

| | 🍎 macOS | 🐧 Linux | 🪟 Windows |
|---|:-:|:-:|:-:|
| 安装、渲染、doctor、卸载 | ✅ | ✅ | ✅（skills 用 junction 链接） |
| 手动 `sync` | ✅ | ✅ | ✅ |
| 后台定时同步 | ✅ launchd | 用 cron 调用 `sync` | 用任务计划程序调用 `sync` |

</details>

## 📁 项目结构

```
ai-memory-kit/
├── ⌨️ cli/                        # 零依赖 Node.js 命令行
│   ├── index.js                   # 命令入口
│   └── lib/                       # 安装、渲染、同步、自检等模块
├── 🔌 adapters/                   # 三个工具的规则文件与 skills 目录位置
├── 🧰 skills/
│   ├── memory-update/             # 日常"记一下""整理记忆"
│   └── memory-bootstrap/          # 第一次建档
├── 📐 templates/                  # 记忆库空白模板（init 用）
├── 🎭 examples/                   # 虚构人物"林远舟"的完整记忆库
├── 📜 spec/memory-spec.md         # 记忆库规范：目录、写法、读写规则
├── 📝 docs/design/design.md       # 设计文档
└── 🧪 test/                       # node:test 隔离环境测试
```

🧪 运行测试：

```bash
npm test
```

测试都在临时目录里模拟 HOME、git 远端和各工具目录，不碰本机的真实配置。

## ⚠️ 说明与免责

- 🙋 **个人分享项目**：本仓库是作者出于兴趣做的个人分享，按"现状"提供，不保证效果，不承诺维护、更新或答疑。
- 🔒 **记忆库务必设为私有**：记忆库里有你的工作内容和项目细节。同步会检查 GitHub 仓库是否私有，公开仓库拒绝推送；其他托管平台请自行确认可见性。
- 🔑 **不要把密钥写进记忆库**：同步会扫描疑似密钥并拒绝提交，但扫描覆盖不了所有格式。
- 🏢 **公司项目请遵守所在单位的规定**：是否把公司项目的信息写进个人仓库，由你自己判断并承担责任。
- 🛠️ **会改动的本机文件**：三个工具的全局规则文件（只改入口区块）、skills 目录里的链接、Claude Code 与 Codex 的目录权限配置、macOS 的 launchd 任务。安装前备份，`uninstall` 恢复。
- 🤖 **AI 写入的内容由你把关**：AI 直接修改记忆库，内容可能不准确，请定期看 git 记录。
- ™️ **商标**：Claude Code、Codex、Antigravity 分别是其所属公司的商标或产品名称。本项目是独立的个人项目，与这些公司没有关联。

## 📋 版本记录

每次更新都会记录在 [CHANGELOG.md](CHANGELOG.md)，并在 [Releases](https://github.com/ming2363/ai-memory-kit/releases) 发布对应版本。

## 📄 许可证

📜 [MIT](LICENSE) © 2026 ming2363
