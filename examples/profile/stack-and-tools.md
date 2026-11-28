# 技术栈与常用工具

## 编程语言与框架
- 主力语言：Go 1.22（边缘采集与实时调度引擎）、Rust 1.79（高吞吐协议解析网关）、TypeScript 5.x（调度控制台与内部工具）
- 核心框架：Go-Zero / gRPC、Axum、Fastify、React 18

## 数据库与中间件
- 数据库：PostgreSQL 16（核心配置与清分账本）、TimescaleDB（设备遥测与负荷时序数据）
- 缓存与消息队列：Redis 7、NATS JetStream（边缘到云端双向遥测与指令流）、Kafka（清分事件总线）

## 构建、测试与部署环境
- 构建与包管理：Make、Cargo、pnpm、Docker Buildx
- 部署与运行环境：云端 Kubernetes（K8s）集群 + 站点边缘侧 K3s 节点，监控采用 Prometheus + Grafana + OpenTelemetry

## 常用 AI 工具与分工
- Claude Code：日常主力，负责跨模块架构分析、复杂业务流程编写与问题排查。
- Codex：负责按照明确的实现计划执行批量重构、编写高覆盖率单元测试与边界校验。
- Antigravity：负责可视化监控面板调试、多子任务并行调研与文档整理。
