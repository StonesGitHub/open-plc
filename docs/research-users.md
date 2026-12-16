# 电动汽车制造现场的调试与交接

调研时间为 2026 年 12 月 16 日。材料来自整车厂公开招聘、工厂发布及软件供应商文档。招聘页随职位变动，保留职位编号以便核查。岗位职责可以说明需要完成的工作，但无法证明某工厂实际使用的协议、权限划分、故障频率或人均工时。本次未访谈一线人员，也未接触车企内部数据。

## 公开资料能确认的工作

| 环节 | 一手材料 | 对现场工作的说明 |
|---|---|---|
| 供应商验收 | Tesla [电池包与模组制造工程师 282896](https://www.tesla.com/fr_BE/careers/search/job/manufacturing-engineer-battery-pack-module-282896)、[电芯化成制造工程师 270019](https://www.tesla.com/careers/search/job/manufacturing-engineer-cell-formation-270019) | 设备商出厂验收 FAT、到厂验收 SAT、达到计划产速、设备可用率核验和移交都属于交付工作。工位时序图、维护说明和培训资料也要交接。 |
| 现场变更 | Tesla [Model Y 白车身控制工程师 290569](https://www.tesla.com/en_AU/careers/search/job/manufacturing-controls-engineer-290569)、[Semi 白车身控制与机器人工程师 292920](https://www.tesla.com/careers/search/job/controls-robotics-engineer-body-in-white-semi-292920) | 控制工程师同时处理新设备投产和现有工位改动。工作包括顺序控制、联锁、故障恢复、备份、变更跟踪和技师培训。 |
| 工位联调 | Tesla [AMR 控制技师 270645](https://www.tesla.com/careers/search/job/controls-technician-270645)、[电池模组设备工程师 290620](https://www.tesla.com/careers/search/job/manufacturing-equipment-engineer-battery-module-expansion-290620) | 移动机器人与工位需要握手联调。模组设备岗位同时涉及视觉、六轴机器人、伺服、PLC、工业网络和站级、线级指标，列出的 PLC 平台包括 Siemens 与 Beckhoff。 |
| 值班处置 | Tesla [LFP 电芯控制技师 267312](https://www.tesla.com/en_SA/careers/search/job/controls-technician-lfp-battery-cell-manufacturing--267312)、[4680 电芯控制技师 261669](https://www.tesla.com/en_SA/careers/search/job/automation-controls-technician-cell-tabless-261669) | 技师跟班处理停机，读取设备日志，排查 PLC、HMI、网络和机器人故障，配合工程团队维护标准流程。 |
| 跨班升级与知识转移 | Tesla [柏林电芯控制维护技师 273492](https://www.tesla.com/careers/search/job/controls-maintenance-technician-beckhoff-cell-m-w-d-gigafactory-berlin-brandenburg-273492)、[电池模组设备工程师 290620](https://www.tesla.com/careers/search/job/manufacturing-equipment-engineer-battery-module-expansion-290620) | 技师也参与投产、技术文档和培训。工程师在长停机时支持维修和控制团队，跟进根因与改善。岗位名称不能直接决定现场操作权限。 |

## 已有方案与适用范围

- **投产前验证。** [西门子披露的 TMS 汽车产线案例](https://resources.sw.siemens.com/en-GB/case-study-tms-tecnomatix/)将虚拟设备模型连接实际控制器，验证程序时序并在设备到场前培训。供应商案例说明了验证路径，不能把该团队的工期改善直接折算成另一条线的收益。
- **设备投产与人员准备。** [宝马 Woodruff 高压电池厂发布材料，第 3 页](https://www.bmwgroup.com/content/dam/grpw/websites/bmwgroup-werke_com/spartanburg/news/2026/Woodruff_Opening_Press_Release.pdf#page=3)描述投产前使用数字孪生和 VR 训练工人。该事实只支持流程和空间训练用途，无法单独证明控制程序通过了测试。
- **事故发生时的现场证据。** [WinCC Unified V21 条件分析](https://docs.tia.siemens.cloud/r/en-us/v21/using-diagnostics-functions-rt-unified/process-diagnostics-rt-unified/initial-value-acquisition-and-criteria-analysis-rt-unified/criteria-analysis-view)能显示报警触发时的操作数、地址、值与说明，需要事先启用初值采集，并满足 ProDiag 或 GRAPH 块版本条件。[TwinCAT 3 Scope View](https://infosys.beckhoff.com/content/1033/te13xx_tc3_scopeview/9122405643.html)通过环形缓冲和触发记录保存事件前后的时间窗。若从未采集到相应信号，事后查看当前值无法还原整个故障过程。
- **运行期异常预警。** [宝马雷根斯堡输送系统案例](https://www.press.bmwgroup.com/global/article/detail/T0438145EN/smart-maintenance-using-artificial-intelligence?language=en)展示车厂对输送设备做持续监测，识别潜在故障并安排维护。趋势异常、程序等待超时和机械损坏是三类不同结论，需要分别取证。

## 待现场验证的痛点假设

| 假设 | 可证伪的调研方法 | 衡量口径 |
|---|---|---|
| 工程师在设备齐套前难以覆盖机器人回执迟到、缺失与上轮残留等异常 | 选取同一设备族近期 FAT、SAT 问题单，核查每个首次暴露的缺陷能否靠已知握手契约和虚拟输入复现。若缺陷主要来自机械公差，信号级仿真的收益会下降 | SAT 首次发现且可离线复现的接口缺陷数 / SAT 首次发现的接口缺陷总数，单列契约缺失项 |
| 技师看到停机时，最早异常信号可能已复位，跨系统对时也可能有误差 | 对同一批脱敏事件分别提供现有报警、报警加上下文波形，请技师独立找出首个未满足的条件。记录误判和证据不足，不把猜中部件当成功 | 从领取事件到给出可验证条件的中位时间、误判率、无法判断占比 |
| 工程师接手后需向上一班反复追问版本、设备模式和最后一次成功动作 | 用脱敏交接单做盲测，让未参与处置的工程师独立复现。比较补齐程序版本、信号映射与时间窗前后的效果 | 首次交接即可复现的样本数 / 具备已知复现步骤的样本数，另记追问次数 |
| 离线调试减少占线，但建模和维护也会消耗工时 | 在相近工位对比一个完整变更周期，分别记录建模、维护、等待设备、在线调试与返工时间 | 报告总工程人时与实际占线分钟两个指标，按新增工位和复用工位分组 |

可用于访谈的合成情境是电池模组托盘定位后请求机器人作业，完成回执超时，后续质检与放行被阻塞。需要同时检查请求是否发出、反馈是否到达、采集是否中断，以及能否分辨上一次循环的旧响应。此情境用于检验上述假设，具体工步和信号约定尚待目标工厂确认。
