# 直接导入博途工程

## 在工作台中打开

选择「导入工程」，根据手边的文件使用以下入口。

| 手边的内容 | 操作 | 保存范围 |
|---|---|---|
| 博途归档，例如 `.zap20` | 「选择工程或程序块」选择原文件 | 保留原归档。符合要求的 V20 工程可另用工程站复核 |
| 完整工程目录 | 「选择博途工程文件夹」选择包含 AP 和 System 的目录 | 浏览器只提交 `System/PEData.plf`，保存数据库副本 |
| 完整目录压缩成的 ZIP | 「选择工程或程序块」选择 ZIP | 保留完整 ZIP |
| 单个 `PEData.plf` | 直接选该文件 | 适用于未分卷数据库，无法接工程站编译 |
| 单个 `.ap20` | 重新选择它所在的目录 | AP 通常只是工程入口，浏览器无法自动读取旁边的文件 |
| 博途导出的 SimaticML XML | 直接选 XML | 支持部分 LAD 功能块转换和 GRAPH 步序预览 |

在「博途离线读取」中选择 PLC，展开数量摘要可以查变量地址、类型与 DB 名称。程序块选择框标有读取范围。列表省略空网络，保留原网络编号。图中按逻辑重新排版，副本内的行号从 1 重新开始。

- **整块**　受支持的 FB 保留输入、输出和静态声明。打开后可在梯形图或变量表编辑。
- **按网络**　仅所选网络独立成块，读入的布尔量成为本地输入，写入的量成为本地输出。中文标签、含空格的变量名和部分 DB 成员显示为原名称，内部使用局部别名。分支信号可能显示为中间变量。原有 DB 共享状态、保持性、块间调用、I/O 映射、初值和扫描上下文不会随独立网络恢复。
- **只读**　按提取的指令引脚关系显示接线，展开「指令与接线」核对原始名称、引脚号和文本。不能解读的部分不会被替换成可运行的示例。
- **仅目录**　受保护、无法确认解码完整性或不支持的块不提供程序副本。

离线编辑副本可导出文本，不能写回原始工程。工作台不会连接或下装 PLC。测试结果只反映本地解释器。现场使用前请用原厂工具核对实际逻辑、类型、硬件映射、联锁和时序。

## 两种读取方式

**独立读取器**　服务端在本机运行独立程序 [TIAconv 0.18.0](https://github.com/jkobierczynski/TIAconv/tree/226b8bcea4d3c8992ef5eeb316518bdd653963d0)，通过其公开的 `--program-json` v2 接口读取未受保护的工程数据库，不需要安装博途。读取器是社区实现，厂商版本、新指令和特殊工程的兼容性需要分别验证。当前仅转换支持的布尔逻辑、置位和复位、部分本地 IEC 定时器与可解析的 SCL FB 子集。FBD 只读。离线数据库解析不还原西门子原生 GRAPH、故障安全程序或加密内容。

**Windows 工程站**　[只读导出](tia-sources.md)使用已安装并授权的 TIA Portal V20 Openness。点击「读取博途块清单」才会向已配置工程站请求清单。每次操作会传递经批准的完整归档。可选单个 SCL 块或导出 LAD、GRAPH XML。GRAPH 只读查看步骤、转移、分支、显式连接与跳转，动作、转移条件和报警逻辑仍需在博途中核验。可试用[简化的 GRAPH 连接示例](../examples/FB_Flow.GRAPH.xml)。此路径尚待真实 Windows 工程站验证。

## 安装

使用 Node.js 24。含 `artifacts/tiaconv.exe` 或 `artifacts/tiaconv` 的分发包已附独立工具，可直接执行 `npm ci` 和 `npm run dev`。浏览器打开 http://127.0.0.1:4173 。Windows x64 程序为未签名的交叉构建，Linux x64 程序在 Debian 13 验证过。其他环境可从源码重新构建。

从 Git 源码安装需要 Git、C++17 和 CMake 3.16 以上。Windows 使用 Visual Studio C++ 生成工具。Linux 也支持系统 cc 和 c++。

```sh
npm ci
npm run setup:tia
npm run dev
```

安装命令在 `artifacts/tiaconv-source` 不存在时拉取上面的固定提交，已有源码目录时使用该目录。仅在可信的本地构建目录运行安装脚本。也可以将 `PLC_TIACONV_PATH` 设置为已审核的可执行文件绝对路径，修改配置后重启工作台。安装工具后，从「工程块」重新打开已保存的归档即可再次识别。

导入和打开时按需启动只读命令行进程，向独立的临时目录写入一份数据库，解析后清理目录。原件保存在工作台 SQLite，数据库也可能包含敏感工程信息。只导入已授权、来源可信的副本，建议使用与生产网隔离的低权限工作区。进程限制不等于安全沙箱。

| 范围 | 限制 |
|---|---|
| 上传、单库 | 各 128 MiB。ZIP 展开总量 512 MiB，最多 20,000 项 |
| 数据库 | 仅单个 PEData.plf。文件夹和归档中检测到多个工程或 PEData-01.plf 等分卷时跳过离线读取 |
| 读取 | 最多两个并发进程，单次 30 秒，最多 64 个 PLC、32 MiB 程序报告 |
| 副本 | 最多 500 份、合计 4 MiB，单个可运行副本最多 48,000 字符 |

## 公开样本复核

仅使用公开样本进行本机文件兼容测试。下列 V20 工程及第三方 GRAPH 样本不随工作台分发。版本判断来自归档扩展名、工程入口或样本作者的说明。数字表示读取结果，未经原厂编译器逐项比对。

| 样本 | 本次结果 |
|---|---|
| [FactoryIO Distribution](https://github.com/SyafiqAdam-03/FactoryIO-Distribution-VoT-Project/blob/main/Assignment%20SEM5_2.0.zap20) 原生 ZAP20 | 1 台 PLC、5 个 LAD 块、94 个变量、22 个 DB。48 个非空网络，25 个可打开单网络副本 |
| [Learning Siemens TIA Portal](https://github.com/mkraft101/Learning-Siemens-TIA-Portal) 的 Beleuchtungsanlage_0、Greifen_und_Sortieren_0、Motorsteuerung 和 Paketband_0 | 4 个原生 ZAP20，均可读取 FBD 目录和网络 |
| [Gantry Robot](https://github.com/ViyeiraAlmaz/Gantry-Robot) 和[分拣、冲压、码垛](https://github.com/guenqing/industrial-plc-factory-io-projects) | 4 个目录样本的 PLF 均可读，合计 18 个可打开的独立网络 |
| [TIAconv V21 测试库](https://github.com/jkobierczynski/TIAconv/tree/226b8bcea4d3c8992ef5eeb316518bdd653963d0/tests/fixtures) | 21 个含 PLC 的数据库，另有 1 个空工程。重点检查多 PLC、受保护块、ZZFB、MotorLAD 自保持与 TON |
| [GraphBranch、GraphJump 和 GraphEnd](https://github.com/mking2203/CodeGeneratorOpenness/tree/7ceff738e01687ba6aa99c569daecc05879916be/Sample) | 直接解析三份 XML，分别识别 13、8、8 条连接 |

`npm test` 在独立工具和测试样本已安装时会运行真实数据库回归。要复现 V20 浏览器测试，请将环境变量 `TIA_TEST_ZAP20` 指向上表首个原始归档，执行 `npm run test:ui -- e2e/tia-offline.spec.ts`。本次文件 SHA-256 为 `dda97b07fa6da8e1d6745536c24dbe3e282069404cbddd10225aa08efc676d37`。

## 第三方许可

TIAconv 使用 GNU GPL v3 或后续版本，内含 MIT 许可的 miniz。附带独立工具的分发包在 `artifacts/tiaconv-source/` 提供对应版本的完整源代码、CMake 构建文件、LICENSE 和第三方许可。工具源码没有修改。Linux 构建见 `scripts/setup-tia.ts`。Windows 分发二进制使用 Zig 0.14.1 在该源码目录交叉编译。

```sh
zig cc -target x86_64-windows-gnu -O2 -DMINIZ_NO_ARCHIVE_WRITING_APIS -c third_party/miniz/miniz.c -o miniz.obj
zig c++ -target x86_64-windows-gnu -std=c++17 -O2 -s -fstack-protector-strong '-DTIACONV_VERSION="0.18.0"' -DMINIZ_NO_ARCHIVE_WRITING_APIS -Ithird_party/miniz -Isrc src/*.cpp miniz.obj -lshell32 -o tiaconv.exe
```
