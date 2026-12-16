# 从软件开发 Agent 到 PLC 工程团队

2026-12-16，公开资料调研。PLC 与现场岗位证据见 [工业软件](research-industrial.md)、[工程接口](research-bridges.md) 和 [汽车制造岗位](research-users.md)。下表右侧为设计推论。

| 公开实践 | 对 EV 工位的取舍 |
|---|---|
| [OpenAI Codex](https://openai.com/index/introducing-the-codex-app/) 用独立工作树并行准备变更，由人审阅差异和合并 | 工程副本必须连同地址表、工位配置一起隔离。新程序先作为草案，明确应用才替换。代码评审不能代替电控验收。 |
| [GitHub Copilot cloud agent](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/risks-and-mitigations) 在受限环境执行任务并生成供人检查的 PR | 让 Windows 构建服务只负责离线构建，网络、机器和文件的信任边界由部署方明确配置。把来自项目、报警和对话的文本当数据，禁止模型执行 shell 或下载到设备。 |
| [Anthropic 的 Agent 模式](https://www.anthropic.com/research/building-effective-agents)区分固定工作流、路由、并行及评估迭代 | 生成代码可以使用模型。时序断言、回归和信号质量判断由确定性程序执行。重复跑模型不等于独立复核。 |
| [Agent 评估实践](https://www.anthropic.com/research/demystifying-evals-for-ai-agents)强调轨迹、评分和最终环境状态；[工程环境设计](https://openai.com/index/harness-engineering/)强调可观察、可测试的环境 | 除了代码是否可读，检查完整周期、故障中是否提前放行、信号被强制时发生了什么。交接携带版本和波形，出错可以回看。 |

## 方案优先级

1. 同时支持两套工具链时，先做共用的信号契约和可重复的 20 ms 扫描实验。个别机器人、视觉和定位设备未到场时也能对接口。高精度轨迹、干涉、负载和功能安全仍需专业工具与现场验证。
2. 为了快速定位调试瓶颈，优先记录等待的输入、对应输出、耗时和首次异常。信号缺失时展示证据缺口。只读采集链与虚拟输入强制隔离。参考 [OPC UA Robotics 信息模型](https://reference.opcfoundation.org/specs/OPC-40010-1/5) 的监测场景和 [NIST SP 800-82r3](https://csrc.nist.gov/pubs/sp/800/82/r3/final) 的 OT 网络边界。
3. 区分离线扫描、厂商离线编译、原生虚拟 PLC、硬件在环、FAT 与 SAT 的证据。厂商仿真环境中要重新验证定时器、总线、扫描抖动和轴行为。[Siemens 示例](https://cache.industry.siemens.com/dl/files/943/109758943/att_1265915/v1/Manual_VirtualCommissioningOfMachines_GettingStarted_V1.0.1_EN.pdf)展示控制器、行为与机械模型如何连接。
4. Agent 和人的分工以任务为单位。技师保全现场观测和假设，控制工程师负责源码及仿真，机器人和工艺人员确认握手定义，测试人员独立复核，负责人签字。以缺陷复现率、首次交接成功率和实际占线分钟衡量试点价值。
