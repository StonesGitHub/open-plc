# Windows 离线编译桥

浏览器提交工作区的工程 ID，B/S 服务从本机数据库提取原始归档并请求 Windows 工程站。工程站核验令牌和原包 SHA-256，在临时目录中启动一次独立的 .NET Framework 进程，调用厂商工程工具，返回含诊断的 JSON。工作区的原始文件保持不变。该进程不激活配置、不下载 PLC 程序、不连接现场控制器，也不会执行用户传入的命令行或脚本。

**验证状态**　Node 客户端与主机协议已用本地 HTTP 测试，.NET Framework 4.8 进程已交叉构建，工程副本处理有跨平台测试。当前开发主机是 macOS，尚未在安装 TIA Portal 或 XAE 的 Windows 主机执行厂商编译。动态装载的 SDK、COM、实际项目、组件和许可须按下文验收。工作台中的 ST 仿真与此处的厂商编译相互独立。

## 从原工程读取博途块

在「导入工程」选择支持的 V20 归档或 ZIP。使用「读取博途块清单」，按 PLC、块组和名称搜索。点选可读块请求 SCL 或图形 XML 预览。支持的 LAD 可在新工位打开副本，GRAPH 仅供查看。SCL 编译时预填对应 PLC 软件名，默认仍只编译原工程。读取与编译使用独立接口，操作均需审核原包摘要。[工程站只读流程与验收](tia-sources.md)说明版本、保护状态和失败处理。[本地 SCL 解析范围](tia-view.md)说明哪些导出块可以在浏览器内试跑。

## 工程要求

| 平台 | 原工程 | 验证候选代码 |
| --- | --- | --- |
| TIA Portal V20 | 一份可预检的 .zap20 压缩归档，或只含一个 .ap20 入口和完整工程目录的 ZIP。通过 Projects.Retrieve 或 Projects.Open 打开。 | target 传 PlcSoftware 名称，只有一个 PLC 时可省略。source 传完整 ASCII SCL 外部源。生成块可能覆盖副本内同名块，也可新增尚未被调用的块。随后用 ICompilable 编译所选 PLC 软件，递归收集错误与警告。 |
| TwinCAT 3 XAE | ZIP 或 ZIP 格式的 .tnzip、.tszip、.tpzip，内含一个 .sln、一个 .tsproj、以 PrjFilePath 引用的 .plcproj 和全部关联文件。工程引用只支持下级相对路径。 | target 是归档内的完整相对路径，例如 Line/PLC/POUs/FB_PackCell.TcPOU。source 是与原对象同名、同类型、含 END_VAR 的完整 ST，支持 PROGRAM、FUNCTION_BLOCK 或 FUNCTION。仅改无条件 Compile 引用下的 POU 声明和 ST 主体，保留标识、动作和方法。通过 DTE 在指定配置及平台构建 .tsproj。 |

省略 source 才表示仅编译原工程。不支持项目自动升级、身份认证对话框、图形语言改写、复杂解决方案或未安装的库。源码注入或工程加载异常直接报告失败，不会用原工程构建替代。编译通过仅说明所选目标在该配置下完成构建，不能证明块已挂接循环任务、节拍达标或生产线可运行。

## 隔离要求

- 工程站使用独立 Windows x64 虚拟机、标准权限专用账户、受限制的临时目录，无生产网路由和现场账号。工程站只对受信任的 B/S 服务器开放。编译器和 IDE 能处理复杂工程内容，不可把文件扩展名检查或临时目录当作沙箱。
- 管理员离线审核完整工程，排除外部路径、构建事件、插件、自定义任务、可执行脚本和不可信依赖后，按原包字节登记 SHA-256。新增或重打包必须再次核对。桥拒绝未知摘要，不提供网页自助授信。候选源码仅作为编译输入。若环境要求完全受控输入，应再对候选源码执行站点审批。
- 单工程站一次处理一个请求，其余返回 HTTP 409。限制为归档 128 MiB、展开后 512 MiB、20,000 个条目和候选源码 1 MiB。ZIP 禁止重复路径、链接、目录回退、常见脚本及可执行文件。压缩 .zap20 预检后交给 Openness 还原。加密或非标准容器须由厂商工具导出受支持版本。
- 厂商子进程超时为 240 秒，客户端默认 300 秒。超时或 IDE 弹窗异常后检查隔离机，确认后台 IDE、锁和临时文件已清理，必要时恢复干净的虚拟机快照。请求超时并不保证所有厂商子进程已退出。

## 在 Windows 工程站部署

需要 Node.js 24.15 或更新的 24.x、.NET Framework 4.8，以及用于构建的 .NET 8 SDK 和 .NET Framework 4.8 引用程序集。主机的 Node 代码只用内置模块。安装构建目标对应的厂商工具并准备许可。

- 西门子安装 STEP 7、TIA Portal V20 和 Openness。当前绑定默认安装目录下的 Siemens/Automation/Portal V20/PublicAPI/V20/Siemens.Engineering.dll。将账户加入 Siemens TIA Openness 组，按厂商流程为已审查的 PlcWorker.exe 授权。升级 exe 后再次核验权限。V21 需要另行适配。
- 倍福安装 XAE 和对应的 VS 或 TcXaeShell，在专用用户的交互式会话中验证 DTE 注册和许可。默认 ProgID 为 TcXaeShell.DTE.17.0，配置为 Release，平台为 TwinCAT RT (x64)。如工程不同，在工程站设置 PLC_XAE_PROGID、PLC_XAE_CONFIG、PLC_XAE_PLATFORM。远程请求不能指定这些值。

在仓库根目录运行 PowerShell。下例只在本机回环地址提供 HTTP，假设已通过机密管理系统给两端配置同一个 PLC_BRIDGE_TOKEN。令牌为 32 到 256 个不含空格的可见 ASCII 字符，推荐使用密码学随机数生成的 32 字节十六进制串，不写入仓库。

```powershell
dotnet build .\bridge\worker\PlcWorker.csproj -c Release
$env:PLC_BRIDGE_TRUSTED_SHA256 = (Get-FileHash -Algorithm SHA256 'D:\Reviewed\Line.zip').Hash
node .\bridge\host.ts
```

多份已审核归档用英文逗号分隔摘要。跨主机访问时，在启动主机前另设下面的环境变量，证书的 DNS 名称必须覆盖 B/S 服务使用的地址。请在私网防火墙限定来源，保管好 PEM 私钥。

```powershell
$env:PLC_BRIDGE_BIND = '10.10.20.15'
$env:PLC_BRIDGE_PORT = '9443'
$env:PLC_BRIDGE_TLS_CERT = 'D:\Keys\compile-chain.pem'
$env:PLC_BRIDGE_TLS_KEY = 'D:\Keys\compile-key.pem'
```

B/S 服务器环境配置如下。私有 CA 可通过进程启动前的 NODE_EXTRA_CA_CERTS 指向企业根证书。请保持证书校验开启。不要给 PLC_BRIDGE_TOKEN 增加 VITE_ 前缀。

```dotenv
PLC_BRIDGE_URL=https://compile.example.internal:9443
PLC_BRIDGE_TIMEOUT_MS=300000
```

同机部署可改为 http://127.0.0.1:9443。PLC_BRIDGE_TOKEN 仍由机密管理系统设置。界面上的“已配置”只反映本地参数有效，启动成功和工具可用性须以实际请求验证。

## 自动化检查与现场验收

```sh
node --test tests/vendor.test.ts
dotnet run --project bridge/checks/ArchiveChecks.csproj
dotnet build bridge/worker/PlcWorker.csproj -c Release
```

1. 选择已授权的、可在本机 IDE 离线构建的最小样例，先记录其版本、目标、配置和原始诊断。归档并审核，登记摘要。
2. 浏览器导入原包，先只编译原工程。核对返回的目标、错误数和警告，报告应包含 applied=false。
3. 对同名功能块修改一处逻辑并编译。确认 applied=true，再故意提交一处语法错误，应返回厂商诊断或生成块失败。任何时候都不应把失败的候选源码标记为原包成功。
4. 复核原包 SHA-256 未变，关闭并清理临时工作目录。对未授权包、错误目标、缺少依赖和离线主机分别做一次失败验收。
5. 若需执行程序，在另行隔离的仿真环境验证输入序列和周期行为。此桥当前只负责编译。

厂商 API、版本依据和仿真接口参阅[工程桥调研](./research-bridges.md)。TwinCAT 文件处理参考[倍福的 .tsproj 示例](https://github.com/Beckhoff/TE2000_Client_Samples/blob/master/RecipeManagement/TwinCAT%20Project1/TwinCAT%20Project1.tsproj)、[PLC 工程引用](https://github.com/Beckhoff/TE2000_Client_Samples/blob/master/RecipeManagement/TwinCAT%20Project1/PLC1/PLC1.plcproj)和[ST 主体格式](https://github.com/Beckhoff/TE2000_Client_Samples/blob/master/RecipeManagement/TwinCAT%20Project1/PLC1/POUs/MAIN.TcPOU)。
