<div align="center">

# 🧠 AI 眼中的我

**🪪 跨 AI 工具共享的个人身份、技术栈、项目档案、行为规则与 Skills**

![项目档案](https://img.shields.io/badge/项目档案-2-2563EB)
![自写 Skills](https://img.shields.io/badge/自写_Skills-1-059669)
![Claude Code](https://img.shields.io/badge/Claude_Code-已启用-D97757)
![Codex](https://img.shields.io/badge/Codex-已启用-412991)
![Antigravity](https://img.shields.io/badge/Antigravity-已启用-4285F4)

</div>

## 🪪 我是谁

### 身份与职责
- 职位：分布式能源系统首席后端工程师（虚构人物：林远舟）
- 所在团队与行业：星澜智控科技有限公司（StarWave Grid Tech，虚构公司）· 微电网与虚拟电厂研发部
- 主要工作内容：负责工业园区微电网能量管理系统（EMS）与跨区电力清分结算中台的架构设计、核心调度引擎研发及高可靠通讯网关演进。

### 当前重点
- 推进极光微电网 EMS（`aurora-grid-ems`）边缘侧毫秒级削峰填谷调度策略在 15 个示范站点的灰度上线。
- 完成星云跨区清分结算中台（`nebula-clear-hub`）日清月结账单与绿电凭证核销模块的幂等性改造。
- 统一团队微服务错误码目录与跨语言 gRPC 接口契约校验规范。

### 常用 skill 速览
- `api-error-catalog`：新增或评审微服务接口错误码、生成标准错误响应结构时使用。
- `memory-update`：在日常对话中记录新的长期偏好、更新项目进展或定期整理压缩记忆库时使用。
- `memory-bootstrap`：接入新项目目录并生成标准 6 章节项目档案初稿时使用。

### 进行中的项目
- [aurora-grid-ems](projects/aurora-grid-ems.md)：工业园区微电网能量管理系统，负责光伏、储能与充电桩协同调度。
- [nebula-clear-hub](projects/nebula-clear-hub.md)：星云跨区清分结算中台，负责虚拟电厂调峰辅助服务费用清分与对账。

## 🛠️ 技术栈与工具

### 编程语言与框架
- 主力语言：Go 1.22（边缘采集与实时调度引擎）、Rust 1.79（高吞吐协议解析网关）、TypeScript 5.x（调度控制台与内部工具）
- 核心框架：Go-Zero / gRPC、Axum、Fastify、React 18

### 数据库与中间件
- 数据库：PostgreSQL 16（核心配置与清分账本）、TimescaleDB（设备遥测与负荷时序数据）
- 缓存与消息队列：Redis 7、NATS JetStream（边缘到云端双向遥测与指令流）、Kafka（清分事件总线）

### 构建、测试与部署环境
- 构建与包管理：Make、Cargo、pnpm、Docker Buildx
- 部署与运行环境：云端 Kubernetes（K8s）集群 + 站点边缘侧 K3s 节点，监控采用 Prometheus + Grafana + OpenTelemetry

### 常用 AI 工具与分工
- Claude Code：日常主力，负责跨模块架构分析、复杂业务流程编写与问题排查。
- Codex：负责按照明确的实现计划执行批量重构、编写高覆盖率单元测试与边界校验。
- Antigravity：负责可视化监控面板调试、多子任务并行调研与文档整理。

## 📁 项目档案

🟢 进行中 2

| 名称 | 一句话说明 | 仓库标识 | 状态 |
|---|---|---|---|
| [aurora-grid-ems](projects/aurora-grid-ems.md) | 工业园区微电网能量管理系统（光伏、储能与充电桩实时协同调度） | github.com/starwave-fictional/aurora-grid-ems | 🟢 进行中 |
| [nebula-clear-hub](projects/nebula-clear-hub.md) | 星云跨区清分结算中台（虚拟电厂调峰收益清分、对账与绿电核销） | github.com/starwave-fictional/nebula-clear-hub | 🟢 进行中 |

## 🧩 Skills

### 自写 Skills

| 名称 | 说明 |
|---|---|
| [api-error-catalog](skills/api-error-catalog/SKILL.md) | 设计或审查星澜智控微服务错误码与标准错误响应。当新增 gRPC/HTTP 接口错误码或排查错误码冲突时使用。 |

### 第三方 Skills

| 名称 | 来源 | 适用工具 |
|---|---|---|
| mermaid-topology-helper | [starwave-fictional/mermaid-topology-helper](https://github.com/starwave-fictional/mermaid-topology-helper) | claude-code · codex |

### Claude 插件

- `protocol-inspector`

## 📏 AI 遵守的规则

### 共享规则（[rules/shared.md](rules/shared.md)）

- [默认语言](rules/shared.md)
- [方案与代码质量](rules/shared.md)
- [Git 与环境安全](rules/shared.md)

### 各工具专属规则

| 工具 | 规则文件 | 二级标题 |
|---|---|---|
| 🟠 Claude Code | [rules/claude-code.md](rules/claude-code.md) | 无 |
| 🟣 Codex | [rules/codex.md](rules/codex.md) | 无 |
| 🔵 Antigravity | [rules/antigravity.md](rules/antigravity.md) | 无 |

## 🔄 自动生成说明

> 本页由 [ai-memory-kit](https://github.com/ming2363/ai-memory-kit) 根据记忆库内容自动生成，改档案即可，不要直接改本文件。
