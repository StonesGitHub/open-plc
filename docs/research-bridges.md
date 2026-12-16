# 工程导入、编译与仿真接口核对

调研日期为 2026-12-16。下表和链接描述厂商接口，不能当成当前实例的编译记录。调研将项目清单、离线编译和执行仿真分开看。例如同一个 PLC 块在打包时少了库，能看见块名，仍可能无法构建。

## Siemens TIA Portal

| 关注点 | 官方依据与集成影响 |
| --- | --- |
| Windows 环境 | [V20 Openness 运行与开发要求](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/basics/installation/requirements-for-tia-portal-openness)列出 x64 Windows、工程软件和 Openness，开发使用 .NET Framework 4.8。PLC 编译需装配套 STEP 7、项目用到的组件和相应许可。 |
| 无界面执行 | [Windows 服务约束](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/basics/installation/using-windows-service)要求服务进程预先获 Openness 防火墙许可，账户属于 Siemens TIA Openness 组。Windows 服务仅可新建无 UI 实例，LocalSystem 不受支持。 |
| 工程和归档 | [创建归档](https://docs.tia.siemens.cloud/r/en-us/v20/editing-projects/archiving-and-retrieving-projects/creating-a-project-archive)说明压缩的 .zap20 包含完整工程目录。[Projects.Retrieve](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/archiving-and-retrieving-a-project)接收压缩归档和目标目录。完整工程目录内的 .ap20 走 [Projects.Open](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/opening-a-project)，单独一个入口文件不代表工程齐全。旧版升级及受保护项目登录有独立接口。 |
| 目标 PLC | 从设备条目通过 [SoftwareContainer](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/access-software-target) 获取 PlcSoftware。多 PLC 的产线必须明确选择对象，否则可能编译到相邻工位。 |
| 源码更新 | 通过 [ExternalSources.CreateFromFile](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-accessing-the-data-of-a-plc-device/blocks/adding-an-external-file) 加入 SCL、AWL、DB 或 UDT 文件。[GenerateBlocksFromSource](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-accessing-the-data-of-a-plc-device/blocks/generating-blocks-from-source)要求 PLC 离线，文档限定 ASCII，且可能覆盖已有块，候选代码应在独立副本中验证。 |
| 编译与诊断 | [Compiling a project](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/compiling-a-project) 要求所有设备离线。在 PlcSoftware 上获取 ICompilable 后调用 Compile() 编译软件，Device 对象另有硬件和软件范围。记录 State、ErrorCount、WarningCount 并递归读取 Messages 的路径、描述和状态。安全程序可能需要额外认证。 |
| 版本差异 | [V21 迁移说明](https://docs.tia.siemens.cloud/r/en-us/v21/readme-tia-portal-openness/major-changes-for-long-term-stability-in-tia-portal-openness-v21)确认 V21 重组了程序集，使用 Siemens.Engineering.Base.dll 等，须重新构建适配器。V20 的 Siemens.Engineering.dll 方案不能简单改工程后缀复用。 |

## Beckhoff TwinCAT 3

| 关注点 | 官方依据与集成影响 |
| --- | --- |
| 工程与源文件 | [工程文件清单](https://infosys.beckhoff.com/content/1033/tc3_sourcecontrol/406303499.html)区分 .sln 解决方案、.tsproj 系统工程、.plcproj PLC 工程和 .TcPOU、.TcGVL、.TcDUT、.TcTTO 等对象。源码管理库可能省略 .sln，调用基于解决方案的构建前须补齐。[.tszip 归档](https://infosys.beckhoff.com/content/1033/tc3_plc_intro/2530721163.html)内容取决于项目设置，须检查引用。 |
| 调用链 | [DTE 连接](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842572555.html)依赖安装了 TwinCAT XAE 的 Visual Studio 或 TcXaeShell，ProgID 依宿主版本变化。Solution.Open 加载 .sln，Project.Object 取得 ITcSysManager。避免附着到工程师正在编辑的 IDE 会话。 |
| 修改 POU | [POU 声明与实现](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842480395.html)提供 DeclarationText、ImplementationText 和 PLCopen XML。ST 的声明区、实现区需分开。修改工程副本中的 .TcPOU 时应保留 Id、子对象和原有引用，拒绝将图形实现当 ST。 |
| 目标配置 | [平台与无人值守](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842714123.html)说明可用平台随安装版本变化，DTE.SuppressUI 和 TcAutomationSettings.SilentMode 分别控制 VS 和 TwinCAT 对话框。 |
| 编译与诊断 | [Compiling PLC projects](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842451979.html)要求设置 ConfigurationManager.ActiveTargetPlatform，再调用 SolutionBuild.BuildProject(配置与平台, 目标工程完整路径, true)，最后一个参数表示等待完成。LastBuildInfo 为 0 表示成功，细节来自 [DTE2.ErrorList 和输出窗口](https://infosys.beckhoff.com/content/1033/tc3_automationinterface/21842703115.html)。结果只覆盖选定工程和配置。 |

## 如何验证仿真连接

- [S7-PLCSIM Advanced V8.0 Runtime API 手册，第 28 页及实例接口](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=28)说明可使用 C++ 或 .NET 通过 Runtime Manager 查找实例，借助实例接口交换仿真 I/O。验证前需要匹配 CPU、固件、工程版本和模拟器许可，记录实例标识、I/O 映射和采样周期。
- [TwinCAT Usermode Runtime](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319890955.html)执行同一二进制，时序可能偏离实时系统。[安装与许可](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319883275.html)列出 Windows 10/11 x64、TwinCAT 3.1.4026 起，TC1700 仍需设备所用运行许可，TC1701 外部控制、TC1702 加速需要额外许可。[ADS 可以识别运行时类型](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11687997963.html)，[外部控制接口](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11324440715.html)可在指定模式下推进仿真。
- 以电池托盘夹紧超时为例，在已确认的仿真实例中回放同一序列，记录夹紧请求、传感器迟到或丢失、报警和复位的周期号，并比较参考模型和编译程序的输出。真实气动延迟、机器人控制器时序和硬件验收仍需单独测量。现场诊断链路与可写的仿真链路应隔离。
