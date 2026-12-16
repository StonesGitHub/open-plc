# 西门子虚拟联调接入

[Siemens.cs](../bridge/sil/Siemens.cs) 用于已在本机运行的 S7-PLCSIM Advanced **V8.0** 虚拟实例。它把专用联调程序的 8 字节输入和 16 字节输出接到 [ScanSession](../bridge/sil/Mailbox.cs)。它只使用本地 Runtime API，不支持远程 Runtime Manager、TCP/IP 虚拟网卡、真实 PLC 或动态 I/O 地址。它不创建实例、不下载程序、不切换 CPU 状态，也不尝试重连。

**当前验证范围**　.NET Framework 4.8 x64 目标已交叉构建。在 macOS 上用临时构造的同签名接口和项目的 ScanSession 验证了握手、错版本拒写、实例状态变化、截短读写与释放。尚未在真实 Windows、厂商 DLL 或已授权虚拟 CPU 上验证。反射绑定的正确性和实际 I/O 同步行为需按下文验收。

## 准备专用测试实例

1. 在与生产网隔离的 Windows x64 工程站安装匹配许可的 STEP 7、S7-PLCSIM Advanced V8.0 和 .NET Framework 4.8。为联调单独创建测试工程，选用受支持的标准 S7-1500 CPU。普通 S7-PLCSIM 或 S7-1200 不属于这条接口路径。详见厂商[受支持 CPU 清单](https://support.industry.siemens.com/cs/attachments/109997788/s7-plcsim_advanced_function_manual_en-US_en-US.pdf#page=23)。
2. 为测试工程启用 [Support simulation during block compilation](https://support.industry.siemens.com/cs/attachments/109997788/s7-plcsim_advanced_function_manual_en-US_en-US.pdf#page=26)。使用工作台对应版本的专用 SCL 联调程序，确保在周期程序中调用联调逻辑。普通工位 FB 本身没有握手协议。不要在生产工程或带安全 I/O 的工程上复用此映射。
3. 为专用联调程序独占预留 IB0 至 IB7、QB0 至 QB15。不与硬件、其他任务、强制表或仿真工具共享。建议这些区域不映射到任何 I/O 模块。西门子说明[未组态到模块的 I/O 在周期控制点同步](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=117)，已组态区域则随其过程映像分区更新。API 报告的区域大小仅说明容量，不能证明这些地址空闲。
4. 工程师在隔离环境中按[本地仿真流程](https://support.industry.siemens.com/cs/attachments/109997788/s7-plcsim_advanced_function_manual_en-US_en-US.pdf#page=51)准备好指定虚拟实例，确认通信接口为 Softbus、专用程序已经运行且当前处于 RUN。此步骤和[离线工程编译](./bridge.md)相互独立。
5. 在工程站构建 Windows 工作进程，设置实例名称后再启动桥主机。下面的名称仅为示例，需要与本机已运行虚拟实例的名称完全一致。进程不从浏览器接受实例名、程序集路径、IP 或地址参数。

```powershell
dotnet build .\bridge\sil\SilWorker.csproj -c Release
$env:PLC_PLCSIM_INSTANCE = 'EV_PackCell_SIL'
```

适配器读取 [Siemens 安装注册表的 Path](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=39)，键为 `HKLM\SOFTWARE\Wow6432Node\Siemens\Shared Tools\PLCSIMADV_SimRT`。缺省根目录为 `C:\Program Files (x86)\Common Files\Siemens\PLCSIMADV`。只在本机固定磁盘上加载 [V8.0 的标准相对子路径](https://developer.siemens.com/s7-plcsim-advanced/cpp-headers/SimulationRuntimeApi_8h.html) `API\8.0\Siemens.Simatic.Simulation.Runtime.Api.x64.dll`。工程站应保护注册表、程序和安装目录的写权限。项目不分发西门子 DLL，也不自动降级到其他版本。

## 故障判据与验收

| 检查点 | 应观察到的行为 |
| --- | --- |
| 本地实例选择 | [静态入口](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=43)使用 [CreateInterface(string)](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=55) 绑定已有实例。缺失实例、[非 Softbus](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=85) 或[非 Run](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=109) 必须在写入前失败。成功时报告实例名和 ID。 |
| 错误版本 | ScanSession 在第一次写入前检查 QB0、QB1 的 P1 标识和随后 8 字节的程序指纹。故意选择不一致的测试版本，应报告指纹不符且输入不变。指纹用于版本匹配，不能替代对工程和来源的审核。 |
| 正常周期 | 工程站使用 [OutputArea.ReadBytes](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=121) 读 16 字节，用 [InputArea.WriteBytes](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=126) 写 8 字节。先核对复位握手，再核对正常托盘流转和夹紧反馈缺失两组输入、响应序号与输出位。重复读取同一应答不应推进第二次逻辑扫描。 |
| 中途失效 | 读写前复核实例名称、ID、通信接口、运行状态与[区域容量](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=118)。检测到异常、读取长度或写入计数错误后不再继续交换。部分写入可能已改变模拟输入，不能假定已回滚。需检查测试实例后另开会话。 |
| 结束 | 仅 [Dispose 本次接口](https://support.industry.siemens.com/cs/attachments/109997789/s7-plcsim_advanced_function_manual_API_en-US_en-US.pdf#page=82)。实例保留在工程师管理下，适配器不会清零、停机、注销或重新启动。 |

状态查询和 I/O 操作是相邻的独立 API 调用。运行期间应独占该实例，避免其他会话改程序或复用地址。虚拟扫描的逻辑时序与 Windows 调度、物理总线周期和真实机械运动有差异，响应耗时不能直接用作产线节拍验收数据。
