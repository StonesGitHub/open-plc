# 通过 V20 工程站只读导出 SCL、LAD 和 GRAPH

设备工程师可在「导入工程」中浏览 PLC 的程序块清单，通过工程站导出单块 SCL 或图形块 XML。仅在点击「读取博途块清单」或选择工程站块时，工作台才将完整归档发送到配置的 Windows 工程站。工程站每次都用新的工程副本。查看清单不会导出全部块，选择单块时也不会带出它调用的其他块。

**验证范围**　已完成 Windows x64 进程的 .NET Framework 4.8 交叉构建和合成 SDK 离线测试。尚未在安装 TIA Portal 的 Windows 环境验收。西门子说明次要工程仅允许只读访问，其[只读功能列表](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/accessing-read-only-tia-portal-project)没有明确列出 `GenerateSource`。即使清单可读，实际安装版本仍可能拒绝导出。程序会返回错误，不会重开为可写工程。此时可在具有相应权限的离线 TIA 中单独导出 `.scl`，再用「导入工程」打开该文件。

## 从工作台使用

1. 按[编译桥部署说明](bridge.md)准备无生产网路由的 Windows 工程站、TIA Portal V20、STEP 7、Openness 授权、桥接令牌和可信归档 SHA-256 清单。编译桥、`PlcWorker.exe` 和工作台应同步升级。先确认原工程在该站可离线打开，不需要版本迁移、认证对话框或额外下载。
2. 以设备工程师身份打开「导入工程 → 选择工程或程序块」，选择可通过 ZIP 预检的 `.zap20`，或含完整工程目录且只有一个 `.ap20` 入口的 ZIP。单独的 `.ap20` 不含完整工程。仅对已核准的脱敏副本使用此功能。
3. 核对文件名和 SHA-256 后点「读取博途块清单」，按 PLC 名称、分组或块名搜索。查看完整位置，例如 `Pack01 / 拧紧 / 站点 A / FB_Motor`。禁用的项目会显示原因。清单中可选表示块元数据符合条件，实际导出以工程站回执为准。
4. 选择目标，核对预览和位置。SCL 或可转换的 LAD 可点「在新工位打开此块」。GRAPH 提供只读连接图。LAD 和 GRAPH 均可保存原始 XML。新工位保留工程及块的关联，原始归档不变。编辑器中的修改不会写回归档。若需要测试，先核对输入输出和依赖，参阅[外部 SCL 的离线调试](tia-view.md)。
5. 编译是单独的操作。仅编译原工程不会包含编辑器改动。请按[编译桥的候选代码要求](bridge.md#工程要求)验证修改。只读导出支持 UTF-8，当前编译桥的 TIA 候选源码输入限制为 ASCII。

工作台会保留导入的原包。导出的源码、工位文件和协作记录应按工程资料保管。读取一个块不代表本地解释器能执行该块，也不能证明它已编译、已挂接周期任务或正运行在产线上。

## 读取范围与拒绝规则

[工作进程](../bridge/worker/Tia.cs)通过 `TiaPortalMode.WithoutUserInterface` 启动独立实例。对 ZIP 调用 [Projects.Open](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/opening-a-project)，对归档调用 [Projects.Retrieve](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-projects-and-project-data/archiving-and-retrieving-a-project)。两者都指定 `ProjectOpenMode.Secondary`，检查 `IsPrimary` 为假后才枚举设备。读取过程中不保存项目、不编译、不生成块、不下载、不连接控制器。

- **清单范围**　从工程设备、未分组设备、设备组及其子设备获取 `PlcSoftware`，读取[程序块集合](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-accessing-the-data-of-a-plc-device/blocks/enumerating-all-blocks)及其[用户分组](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-accessing-the-data-of-a-plc-device/blocks/enumerating-user-defined-block-groups)。本入口不遍历软件单元、系统组、库、UDT 或 HMI。
- **精确定位**　PLC 软件名、从外到内的块组名数组和块名共同定位一个块，严格区分大小写。根目录的数组为空。完整位置重复时，所有冲突条目都不可选。每次读取都重新检索并核对目标。
- **保护状态**　通过[块的 API 属性](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/general-functions/setting-attributes-of-blocks-dbs-udts)检查 `ProgrammingLanguage` 和 `IsKnowHowProtected`。仅导出能确认没有专有技术保护的块。其他语言、无法确认状态和受保护的块仅显示清单。
- **图形导出**　LAD 和 GRAPH 使用 `Export(FileInfo, ExportOptions.WithDefaults)`。服务端核对 XML 块名和语言。转换后的 LAD 只在本地编辑。GRAPH 的步骤、转移、分支和显式连接只供查看。若工程站拒绝导出，不会用可写模式重试。
- **生成源码**　[单块读取实现](../bridge/worker/TiaSources.cs)调用 [GenerateSource](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/tia-portal-openness-api/functions-for-accessing-the-data-of-a-plc-device/blocks/generate-source-from-block)，只传入选中的一个 SDK 对象，使用 `GenerateOptions.None`。输出文件位于独立临时目录，文件名随机且后缀固定为 `.scl`。读取时仅去掉 UTF-8 文件头，保留其余文本和换行，随后删除临时源文件。生成的是 TIA 外部源，可能与工程最初使用的文本排版不同。

| 对象 | 限制 |
|---|---|
| 原包与展开 | 128 MiB、展开后 512 MiB、20,000 个归档条目。保护措施及孤立进程清理见[工程站隔离要求](bridge.md#隔离要求)。 |
| 路径 | 最多 32 层块组。单个名称 1 到 256 个 UTF-16 代码单元，禁用首尾空白、控制字符、目录分隔符、保留标点、单点及双点。不支持的名称以占位文本显示，过深路径仅展示前 32 层，相关条目不可选。 |
| 清单及报文 | 最多 2,000 块。参数上限 64 KiB，UTF-8 JSON 报告上限 4 MiB。超过清单上限拒绝整次读取，避免截断后误选同名块。 |
| 单块 | UTF-8 源码或 XML 最大 1 MiB。拒绝空白、空字节和无效编码，不替换无法解码的字符。 |

## 工程站协议与复核

浏览器只将工作台中的工程 ID 和查询提交到 `POST /api/tia-sources`。服务端重新核对已存原包，调用工程站 `POST /v1/tia-sources`。工程站校验令牌和归档摘要，与编译请求共用互斥限制。[主机](../bridge/host.ts)传给 `PlcWorker.exe tia-read <临时目录>` 的目录中只需一份 `input.zip` 或 `input.zap20`、空的 `target.txt` 以及 UTF-8 的 `query.json`。查询仅允许以下两种形态。

```json
{"action":"catalog"}
```

```json
{"action":"read","plc":"Pack01","groups":["拧紧","站点 A"],"block":"FB_Motor"}
```

`report.json` 按[协议定义](../bridge/protocol.ts)返回清单 `{action,items}`、单块 `{action,item,source}` 或错误 `{error}`。每项包含 `plc`、`groups`、`block`、`language`、`readable` 和 `note`。旧版工作进程不支持该入口时应升级，不要用编译命令重试读取。

在完整仓库根目录执行以下离线检查。合成测试仅在测试项目中定义替身类型，正式进程始终加载受信安装目录内的 V20 程序集。

```sh
dotnet build bridge/worker/PlcWorker.csproj -c Release
dotnet run --project bridge/source-checks/SourceChecks.csproj -c Release
dotnet run --project bridge/checks/ArchiveChecks.csproj -c Release
node --test tests/tia-bridge.test.ts tests/vendor.test.ts
```

[合成 SDK 检查](../bridge/source-checks/Program.cs)覆盖两种工程打开方式、多 PLC 和嵌套组、同名歧义、受保护与不支持的块、错误参数、编码和大小边界、项目关闭及原编译入口。真实 Windows 验收另需做以下复核。

1. 用脱敏工程在 V20 中记录块名、语言、路径和保护标记。分别登记 ZIP 和 ZAP 的摘要，与工作台清单对照。确认仅列出元数据时没有生成源文件。
2. 选择同名而分属不同 PLC 的 SCL 块，分别与 TIA 手工生成的单块源比对，复核中文注释、换行和外部引用。记录 Windows、STEP 7、Openness 的具体版本、用户权限，以及只读上下文是否允许生成外部源。
3. 用同一个 LAD 和 GRAPH 块逐个比对块名、网络或步序、连接和保存的 XML。验证受保护块、其他语言、缺失目标和未批准原包均无法返回内容。若只读生成失败，保留失败报告，单独记录清单是否通过。不要把手工导出结果登记为桥接成功。
4. 核对原包摘要不变、工程已关闭、临时副本和源码已清理。遇到超时或 IDE 弹窗，先在工程站排查未退出的进程与文件锁。
