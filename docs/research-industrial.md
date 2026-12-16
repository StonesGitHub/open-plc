# 电动汽车工厂的 PLC 开发与虚拟调试调研

2026-12-16 查阅。以下为厂商手册、产品说明及公开案例。案例不能证明特斯拉内部采用了特定产品，也不能直接预测另一条线的收益。文中注明的版本用于界定核验范围。实际可用功能取决于客户的软件包、控制器、固件、工程库及授权。

## 哪些工作可以前移

| 公开项目 | 有证据支持的工作 | 对调试的意义与边界 |
| --- | --- | --- |
| [Ionetic 电池包柔性生产线与 Rockwell Emulate3D，第 4–6 页](https://www.rockwellautomation.com/content/dam/plex/documents/pdf/Ionetic_CS_V2.pdf) | 针对同一条线生产不同设计的电池包，用数字孪生和实体生产线的控制代码预先验证流程，查找瓶颈 | 换型时需验证配方、工件身份、交接信号的组合。案例来自设备方案商，没有给出西门子和倍福工厂可复用的节约率 |
| [埃斯顿锂电及光伏产线与 Siemens Process Simulate](https://resources.sw.siemens.com/en-US/case-study-estun-automation/) | 联合仿真输送、夹具、转台、机器人抓放，检查机械干涉，开发机器人离线编程包与控制器仿真模块。案例受访者报告调试时间降低 30% | 多专业在实物就绪前对齐接口有现实需求。未公布同一口径的对照组，不能将 30% 当成此产品的 KPI |
| [BMW Group Virtual Factory](https://www.press.bmwgroup.com/global/article/detail/T0450699EN?forceSitePreference=DESKTOP) | 关联 30 多个生产基地的建筑、设备、物流和车型数据，进行布局、机器人及物流仿真 | 厂级规划由多个模型协同支撑。仅凭 3D 规划结果无法证明 PLC 扫描周期、现场总线或设备握手正确 |

## PLC Agent 已经覆盖哪些环节

- [Siemens Eigen Engineering Agent](https://www.siemens.com/en-gb/products/tia-portal/eigen-engineering-agent/)接入工程上下文，覆盖 SCL / LAD 生成和修改、测试逻辑、编译错误修复、硬件配置与文档。该页列出 TIA Portal V19、V20、V21 的有效许可、企业账号与 Agent 购买渠道。
- [Beckhoff TwinCAT 3 CoAgent](https://infosys.beckhoff.com/content/1033/te1700_tc3_coagent/19838684043.html)按任务切换专用 Agent。PLC Agent 能查找、生成及重构 ST，POU 修改经过变更集审阅。System Manager Agent 另管 I/O 与总线拓扑。[安装与授权说明](https://infosys.beckhoff.com/content/1033/te1700_tc3_coagent/19838685195.html)要求 Windows、Build 4026 或以上和相应 XAE/Visual Studio 环境。文末说明 TE1700 工程产品无需单独许可费，模型服务另计，仍需核实企业订购条件。

两家厂商均已将对话扩展到工程对象与工具调用。上述资料没有证明两边的工程可无损互译，也没有证明同一故障能跨两套运行时自动复现。对话生成、工程可编译、程序按预期执行应分别取证。

## 工程导入与编译的真实依赖

| 范围 | 官方接口及限制 |
| --- | --- |
| TIA Portal V20 | [安装说明](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/basics/installation/installing-tia-portal-openness)要求与 STEP 7 / WinCC 匹配的 Openness 及本机用户组成员资格。工程文件入口由 [Projects.Open](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/opening-a-project) 打开，携带完整目录。压缩归档由 [Retrieve](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/archiving-and-retrieving-a-project) 恢复到独立目录，旧版升级另有 API。单个 .ap20 入口、.zap20 归档和 .scl 源码三者信息量不同 |
| TIA 编译 | [V20 编译接口](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/compiling-a-project)要求设备离线。在目标对象获取 ICompilable 后调用 Compile()，检查 CompilerResult 和各层消息。对 PlcSoftware 的结果只代表软件范围，Device 可涉及硬件及软件。受保护的安全程序另需授权 |
| TwinCAT 3 | [归档层级](https://infosys.beckhoff.com/content/1033/tc3_userinterface/6818132747.html)依次为解决方案 .tnzip、TwinCAT 工程 .tszip、PLC 工程 .tpzip。[项目文件说明](https://infosys.beckhoff.com/content/1033/tc3_sourcecontrol/406303499.html)区分 .tsproj、.plcproj 和相关程序文件。单个 .TcPOU 的程序段无法还原库引用、任务周期与实际 I/O 链接 |
| TwinCAT 编译 | 经 [Visual Studio 或 TcXaeShell 的 DTE](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842572555.html) 访问 Automation Interface。[官方编译示例](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842451979.html)先设置目标平台，再按配置与项目路径同步调用 SolutionBuild.BuildProject，读取 LastBuildInfo 并收集 [错误列表](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842703115.html)。编译、激活配置、下载到控制器是不同操作。工程环境与实际运行许可分开核对，参阅 [TwinCAT 许可](https://www.beckhoff.com/en-en/products/automation/twincat/twincat-3-licensing/) |

## 各仿真层能证明什么

| 技术 | 覆盖范围 | 不能据此认定的内容 |
| --- | --- | --- |
| [S7-PLCSIM Advanced V7.0 手册，第 14、28 页](https://support.industry.siemens.com/cs/attachments/109977691/s7-plcsim_advanced_function_manual_en-US_en-US.pdf) | 向受支持的虚拟 CPU 装载 STEP 7 工程，C++ / C# API 可同步仿真、停止及模拟中断。该版浮动许可每份对应同一安装下两个实例 | 任意 CPU / 固件均可模拟、仿真机已有整条线的物理反馈。需按手册核对目标型号与通信限制 |
| [SIMIT](https://www.siemens.com/en-us/products/simit/) 与 [NX MCD 联调指南，第 9–10 页](https://cache.industry.siemens.com/dl/files/864/109963864/att_1277519/v1/Guideline_VC_SIMIT_PSA_MCD_V1.0.0.pdf) | 将机器行为、传感器和执行器反馈耦合到控制器，模型可复用于培训、工艺调整和接口验证。指南区分可启动既有模型的 Player 与建模所需工程许可 | 上线后改过位置的传感器、气缸延迟、实际轴行程仍与原模型一致 |
| [TwinCAT 3 Usermode Runtime](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319881355.html) | 3.1 Build 4026，TC1700 工程运行无需额外许可，TC1701 外部时钟、TC1702 加速需另购许可。三者均需[设备所用的运行授权](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319883275.html) | [官方限制](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319889035.html)包括无实时保证、最小基准时间 1 ms、不可访问 EtherCAT、任务次序可能与实时系统不同 |
| [TE1111 EtherCAT Simulation](https://www.beckhoff.com/en-en/products/automation/twinsafe/twinsafe-software/te1111.html) | 独立仿真机和网卡模拟从站，支持分布式时钟与 CoE / SoE。按实例授权 | 应用层模拟几个布尔信号即可覆盖总线时序、硬件时延和从站行为 |
| [ABB RobotStudio](https://www.abb.com/global/en/areas/robotics/products/software/robotstudio-suite) 与上述 Process Simulate 案例 | 使用机器人虚拟控制器、离线程序和几何模型验证动作路径、可达性及干涉 | 只模拟 Ready / Busy / Done / Fault 握手即可证明轨迹无碰撞。不同厂商控制器版本、机器人选件与标定仍需匹配 |

## 对现场问题的证据要求

以下是基于案例的推论，有待设备工程师与当班技师访谈验证。

- 混线换型后，若上一个工件的完成位尚未清除，下一件可能被误判完成。区分这一情况与机器人迟到，需要同一工件标识、命令边沿、反馈边沿、PLC 扫描序号以及对应程序版本。
- 夹紧超时可能来自工件不到位、命令未发出、传感器卡住或采集数据过期。只看最终报警位无法确定原因。诊断时应保留采样时间和质量，将已观察到的事实与待排查原因区分。
- 对虚拟调试收益的可比衡量应按相似工站和变更类型记录首次闭环所需时间、实体联调工时、可重复故障比例与现场遗漏缺陷。编译成功、接口用例通过、轨迹验证、现场验收分别留存，避免用仿真通过代替实机和安全验收。

## 设备结果如何关联到工件

[OPC UA Machine Vision 的结果结构](https://reference.opcfoundation.org/specs/OPC-40100-1/12.17)列出任务、产品和配方等结果上下文。[OPC UA Joining Systems 的结果模型](https://reference.opcfoundation.org/specs/OPC-40450-1/11)区分连接结果和过程量，例如扭矩与角度。由此选取混线换型时容易混淆的三类信息，分别检查任务标识、工件标识与配方标识，再验证设备判定和单项测量值。用于演示的编号类型、量程、超时和异常规则由本项目定义。

在[实验室 MQTT 协议](job-mqtt.md)中另用会话号和扫描序号限制回执归属。[OASIS MQTT 3.1.1](https://docs.oasis-open.org/mqtt/mqtt/v3.1.1/mqtt-v3.1.1.html)规定了不同 QoS 与保留消息的交付行为，消息到达本身无法证明工件归属。工程上仍要核对设备端的作业标识和回执时序。这里没有实现上述 OPC UA 伴随规范或认证。
