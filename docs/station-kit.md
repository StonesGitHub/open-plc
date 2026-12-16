# OpenPLC 隔离工程站工具包

本工具包用于实验室联调及原厂编译验收。它包含两个未签名的 Windows x64 测试进程、对应 C# 源码、Node 服务脚本、使用说明和不含工厂数据的两组测试。包内没有厂商软件、许可证、真实工程、凭据或浏览器工作台。需要 Node.js 24.15+、.NET Framework 4.8 和所选厂商工具。预构建进程无需在线安装 npm 包。如需自行重建，用 .NET 8 SDK 和 net48 引用程序集，重建后应重新核验程序。

## 首次检查

1. 通过可信通道取得 ZIP 的 SHA-256 并独立核对。Windows PowerShell 可运行 `Get-FileHash -Algorithm SHA256 .\OpenPLC-Windows-x64.zip`。同目录的摘要和清单只能检查传输损坏，不能证明发布者身份。
2. 仅在没有现场路由和 I/O 的专用实验机解压。使用受限账户，检查源码与实际安装依赖。不要在生产控制器、生产工程或连接现场的设备上运行。
3. 在解压目录运行 `node .\bridge\preflight.ts`。它检查包内文件、x64 格式、两套任务、源码指纹和独立 IEC 测试记录。该命令不会加载厂商 SDK、建立网络连接、写入虚拟 PLC 或启动工程工具。

## 第一次虚拟 PLC 验收

选择 `examples\tia` 或 `examples\twincat`，只在对应的专用虚拟工程里导入生成文件。按 [联调指南](sil.md) 及平台说明完成实例隔离、映射、周期任务和代码审核，在同一 PowerShell 会话中设置实例与已审核版本。没有完成审核时不要登记摘要。

在解压目录执行以下命令。倍福使用者将示例目录替换为 `examples\twincat`。

```powershell
node .\bridge\sil-host.ts --offline .\examples\tia\normal.json
node .\bridge\sil-host.ts --offline .\examples\tia\missing.json
```

将产生的两个 `sil-<任务 ID>.json` 带回工作台对应平台的默认工位。选择「虚拟调试 → 虚拟 PLC → 导入回执」。正常闭环应无报警，第二个任务应在 5.20 秒出现报警。两者都应获得 701 帧，每帧检查六路输出。记录实际版本、工程配置、实例身份和首个差异。示例目录的 `independent-result.json` 来自独立 MatIEC 编译器，不能充当原厂验收证据。

## 编译和网络部署

[编译桥说明](bridge.md)列出两个平台的工程归档要求、审查方式、授权与验收步骤。验证时需由工厂提供脱敏的完整工程。联调桥和编译桥使用不同入口、令牌和审核摘要。包内脚本默认不会注册 Windows 服务。工作台、完整开发测试及部分交叉引用的源码文档请在主仓库查看。
