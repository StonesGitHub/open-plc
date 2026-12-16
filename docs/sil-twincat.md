# TwinCAT 3 本机 Usermode 联调

这个适配器用于实验室的单工位信号联调。它连接已准备好的 TwinCAT 3 Usermode Runtime，交换测试程序的两个字节数组。它没有激活配置、下载程序、改变 PLC 状态、建立路由或访问现场 I/O 的接口。主机配置、测试程序准备和许可由工程站负责人核验。

## 适用环境与边界

- 使用专用 Windows x64 工程机或虚拟机、.NET Framework 4.8、匹配的 TwinCAT 3.1 Build 4026 XAE、TC1700、TwinCAT ADS Router 和厂商 x64 `TcAdsDll.dll`。适配器从 Windows 系统目录加载 DLL。工程站账号还要能读本机 WMI 的 [Win32_Process](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process) 命令行与进程路径。适配器不申请提权。
- 只允许一个本机 Usermode 实例，使用独立测试工程、独立配置目录、没有现场 I/O、没有对外 ADS 路由或外部通信组件。将工程机与产线网络隔离。核实系统路由器和 Usermode 实例均没有外部转发、静态映射或 ADS over MQTT 路由。预留的 AMS NetId 在整个实验环境中必须唯一。运行中禁止切换目标、改路由、在线修改和并发写信箱。
- [Beckhoff TC1700 说明](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319881355.html)列出工程模式免费使用条件。本工具使用普通周期任务，不需要 TC1701 外部时钟或 TC1702 加速接口。请复核其他库和工程组件许可。[运行限制](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11319889035.html)规定使用 Build 4026，Usermode 不保证确定性实时执行，最小任务基准时间为 1 ms，无法访问 EtherCAT。Windows 的时间抖动、调度和不同任务次序仍影响测试。此处证据仅覆盖被测逻辑和握手。

## 一次性配置

1. 由工程负责人准备本机专用实例。`TcSystemServiceUm.exe` 必须位于 [Beckhoff 默认安装树](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/16309326731.html) `%ProgramFiles(x86)%\Beckhoff\TwinCAT\3.1\Runtimes\` 下。其[启动参数](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11666120715.html)必须明确包含唯一的 `-i 192.0.2.20.1.1`，可配合标准的 `-n`、`-c`、`-f` 键值对。这个六段值是本项目保留的 AMS 逻辑地址。PLC1 端口固定为 851，无地址或端口覆盖选项。
2. 核对本机工程工具中注册的实际 NetId，确认没有发生自动改号。[厂商 FAQ](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/16309329035.html)说明 Usermode 实例拥有自己的路由器和 NetId，它向系统路由器注册，冲突时可能改写第二个字节。因此不能用主机自身的 NetId 推断 Usermode 实例。若地址不一致，请停用本次联调并核查实验环境。
3. 仅在隔离的专用虚拟测试工程中加入工作台导出的 `GVL_OpenPlcSil.TcGVL` 和 `PRG_OpenPlcSil.TcPOU`。在一个正常循环的 PLC Task 内每周期调用一次 `PRG_OpenPlcSil`。确认发布下表中的 ADS 符号，不使用 AT 地址映射、别名、持久化变量或与其他任务共享写入。运行前按照 [联调流程](sil.md)核对导出清单、源码摘要与工程站审批。适配器要求测试 PLC 已处于 RUN。
4. 由工程站操作人员核对本机进程后，将其进程号通过环境变量 `PLC_SIL_UM_PID` 传给联调服务。以下 PowerShell 仅读取本机进程信息并在当前会话设置变量。实例重启后重新核实进程号，并让新服务进程继承变量。

```powershell
dotnet build .\bridge\sil\SilWorker.csproj -c Release
$instances = @(Get-CimInstance Win32_Process -Filter "Name='TcSystemServiceUm.exe'")
$instances | Format-List ProcessId, ExecutablePath, CommandLine
if ($instances.Count -ne 1) { throw 'Expected exactly one local Usermode runtime.' }
$env:PLC_SIL_UM_PID = [string]$instances[0].ProcessId
```

| 测试符号 | 严格声明 | 驱动方向 |
|---|---|---|
| GVL_OpenPlcSil.Request | ARRAY[0..7] OF BYTE | 写入一次 8 字节请求 |
| GVL_OpenPlcSil.Response | ARRAY[0..15] OF BYTE | 读取一次 16 字节应答 |

[会话协议](../bridge/sil/Mailbox.cs)先读 P1 标记和程序指纹，通过后才发送初始化挑战和重置序列，后续逐步交换输入、序号和输出。虚拟步长是 20 ms，真实任务周期与逻辑推进次数可能不同。测试程序对相同扫描序号不会重复执行逻辑。一个进程只承载一次会话，不在异常后自动换机重试。

## 拒绝条件与原厂接口

- [TwinCat.cs](../bridge/sil/TwinCat.cs)持有本机进程句柄，检查 PID、进程名、规范安装路径、唯一实例和固定命令行地址。每次数据交换都重新检查进程是否存活，并通过 [Runtime type](https://infosys.beckhoff.com/content/1033/tc170x_tc3_usermode_runtime/11687997963.html) 读取 ADS 端口 200、索引组 `0x700`、偏移 `2` 的 4 字节 ULONG，只有值 1 才继续。再以 [AdsSyncReadStateReqEx](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117543691.html) 验证 PLC1 为 RUN。此检查依赖受信任的本机路由和进程环境，无法独立证明路由配置未被篡改。专机隔离和地址唯一性仍须单独验收。
- 使用 [AdsPortOpenEx](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117535499.html) 建立会话，通过 [AdsSyncSetTimeoutEx](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117546763.html) 将单次 ADS 调用超时设为 1,000 ms，结束时调用 [AdsPortCloseEx](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117536523.html)。拒绝非 Windows x64、缺失运行库、未授权查询、ADS 错误、短读或失去目标。
- 使用 [AdsSyncReadWriteReqEx2](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117540619.html) 查询[符号声明](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/124832011.html)并获取句柄。根据 Beckhoff [AdsDef.h](https://github.com/Beckhoff/ADS/blob/master/AdsLib/standalone/AdsDef.h) 中的 AdsSymbolEntry 核对名称、数组类型和字节长度。按 [符号句柄服务](https://infosys.beckhoff.com/content/1033/tc3_grundlagen/117463563.html)分别使用 [AdsSyncReadReqEx2](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117539595.html) 和 [AdsSyncWriteReqEx](https://infosys.beckhoff.com/content/1033/tc3_adsdll2/117538571.html)。释放句柄前再次核实运行时。目标不可用时仅关闭本地端口。

## 验收记录

开发环境已通过 Windows x64 目标的 .NET Framework 4.8、C# 7.3 交叉编译。另在 macOS 临时测试环境用合成的原生 ADS 接口验证参数布局、符号类型不符、非 Usermode、非 RUN、短读、合法读写、句柄释放和重复关闭。未连接 Windows 原厂 DLL 或现场设备，也未验证该机型的实际路由注册、账户权限和工程加载。

Windows 验收时保留运行时版本、实例 PID、确认后的 NetId、导出摘要、测试记录及诊断日志。在纯虚拟环境验证正确工程下的正常循环与故障场景，再验证 PID 不符、错误摘要、符号未发布或长度不符都会停止。针对真实控制器的负向测试不在本方案范围内。
