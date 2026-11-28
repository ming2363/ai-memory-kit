# aurora-grid-ems（极光微电网能量管理系统）

## 1. 目标与背景
- 业务目标：为工业园区提供分布式光伏、电化学储能柜与大功率直流充电桩的实时功率平衡与削峰填谷自动控制，降低园区需量电费并防止变压器过载。
- 背景上下文：星澜智控核心边缘云协同产品。站点边缘控制器需在公网断网 72 小时内独立完成秒级安全功率闭环控制，云端负责日前负荷预测与多站点策略下发。

## 2. 架构
- 模块划分：
  - `edge-collector`（Rust）：通过 Modbus-TCP / IEC-61850 采集逆变器、PCS 与电表遥测数据，采样周期 200ms。
  - `dispatch-engine`（Go）：执行本地防逆流、变压器容量保护与分时电价削峰填谷功率分配算法。
  - `cloud-sync-agent`（Go）：通过 NATS JetStream 与云端双向同步遥测聚合包与日前调度计划曲线。
  - `console-web`（TypeScript）：站点拓扑实时监控与人工紧急限功率指令面板。
- 技术选型：Go 1.22、Rust 1.79、TimescaleDB、SQLite（边缘本地策略持久化）、NATS JetStream、gRPC。

## 3. 核心流程
1. `edge-collector` 每 200ms 轮询并网点关口电表、储能 PCS 与光伏逆变器，校验 CRC 后写入本地环形内存缓冲区。
2. `dispatch-engine` 每 1s 读取聚合负荷与储能 SOC（荷电状态），优先执行硬件安全联锁（防逆流与过载保护），再匹配当前时段充放电计划曲线。
3. 计算得出的各 PCS 目标有功功率通过本地 gRPC 下发给 `edge-collector`，并在 500ms 内核对遥调回执。
4. `cloud-sync-agent` 每 10s 将压缩后的时序摘要上报云端，并在断网时写入本地 WAL 队列，网络恢复后按时间窗口断点续传。

~~~mermaid
flowchart LR
    Meter["关口电表 / PCS / 逆变器"] -->|"Modbus-TCP 200ms"| Collector["edge-collector (Rust)"]
    Collector -->|"共享环形缓冲"| Engine["dispatch-engine (Go)"]
    Engine -->|"功率目标指令"| Collector
    Engine -->|"10s 遥测聚合"| Sync["cloud-sync-agent"]
    Sync <-->|"NATS JetStream"| Cloud["云端预测与监控中心"]
~~~

## 4. 关键决策
- `2026-09-14`：边缘本地策略存储从依赖云端 Redis 改为本地 SQLite + 内存快照双写 —— 原因：保障偏远园区在光纤施工断网期间重启边缘节点后仍能立即加载最新安全限值。
- `2026-10-22`：防逆流控制环路从 5 秒周期缩短至 1 秒，并独立于云端预测线程 —— 原因：应对午间光伏出力骤增导致的并网点瞬时逆流告警。

## 5. 当前进展与下一步
- 已完成：完成 `edge-collector` Rust 网关内存零拷贝改造，单节点 CPU 占用从 18% 降至 5%。
- 进行中：在华东 15 个示范园区灰度验证多台储能柜 SOC 均衡分配策略。
- 下一步：增加极端低温环境下的储能电池预热功耗补偿模型。

## 6. 代码在哪里
- 仓库地址：`https://github.com/starwave-fictional/aurora-grid-ems`
- 仓库内 AI 规则文件：
  - `AGENTS.md`（根目录）：定义 Go 与 Rust 混合工作区的构建命令、Protobuf 生成规范与硬件仿真测试运行方式。
  - `edge-collector/CLAUDE.md`：定义 Modbus 寄存器映射表生成规范与无锁环形队列并发安全约束。
