# 用独立 IEC 编译器逐拍核对托盘程序

[核对脚本](../scripts/check-iec.ts)读取仓库中的 [FB_PackCell.TcPOU](../examples/FB_PackCell.TcPOU)，通过 [Beremiz 项目的 MatIEC](https://github.com/beremiz/matiec) 将其 ST 功能块转换为 C，再用 Clang 编译成独立进程。由 Web 工位仿真产生逐拍输入，原生进程重放同一输入序列，逐项比较控制器的全部九个显式输出。这一步可在接入厂商工程站前发现本地解释器的行为偏差。

**实测结果。** 在 macOS x86_64、Node 24.15.0、Apple Clang 17.0.0、MatIEC 0.1（`dd35fae5004b`）下，8 个场景共 3,052 帧，27,468 个输出值一致。正常场景在第 345、690 拍分别完成一个循环。单拍为 20 ms 虚拟时间。

## 复现

已按下节构建工具链并安装仓库依赖时，从仓库根目录执行以下命令。脚本只接受仓库内固定的示例程序，不提供在线编译上传文件的入口。

```sh
node scripts/check-iec.ts
node scripts/check-timers.ts
node scripts/check-jobs.ts
```

脚本默认在 `/tmp/openplc-iec` 寻找工具链，也可通过 `MATIEC_ROOT` 指向相同目录结构。默认使用 `clang`，可以通过 `CC` 指定一个兼容 C11 的编译器路径。每次执行都会新建工作目录，重新编译并启动各场景对应的独立进程。成功或失败后均清理该次生成的文件。缺少工具、编译失败、超时、结果长度或数值不符都会返回非零退出码。外部工具链未放入仓库，此命令与常规 `npm test` 分开执行。

第三条命令单独核对[作业追溯功能块](jobs.md)。将仓库内置 TwinCAT ST 用 MatIEC 与 Clang 编译，在同一批输入下与浏览器执行的 SCL、ST 及工艺断言比较。30 个场景中每种实现共比对 877 帧、7016 个输出值。该检查不加载厂商编译器。

### 一次性构建工具链

参考 [MatIEC 的 CMake 说明](https://github.com/beremiz/matiec/blob/dd35fae5004b5c678a8e31d0afe96fd504f7166b/README.cmake.md)和[构建配置](https://github.com/beremiz/matiec/blob/dd35fae5004b5c678a8e31d0afe96fd504f7166b/CMakeLists.txt)。需要 Git、CMake 3.24 或更高版本、C++17 编译器、Flex、Bison 2.4 或更高版本以及 Make。本次使用 CMake 3.25、Flex 2.6.4、Bison 3.8.2。以下命令在空的临时目录下执行，无需全局安装。

```sh
export MATIEC_ROOT=/tmp/openplc-iec
mkdir -p "$MATIEC_ROOT"
cd "$MATIEC_ROOT"
export TMPDIR="$MATIEC_ROOT" CC=clang CXX=clang++
git init -q matiec
git -C matiec fetch --depth=1 https://github.com/beremiz/matiec.git dd35fae5004b5c678a8e31d0afe96fd504f7166b
git -C matiec checkout --detach FETCH_HEAD
bison --version
```

若 macOS 自带 Bison 为 2.3，可在本目录内临时构建 [GNU Bison 3.8.2](https://ftp.gnu.org/gnu/bison/)。本次使用以下步骤。已有合适版本时跳过此段。

```sh
curl -fsSL -o bison.tar.xz https://ftp.gnu.org/gnu/bison/bison-3.8.2.tar.xz
echo "9bba0214ccf7f1079c5d59210045227bcf619519840ebfa80cd3849cff5a5bf2  bison.tar.xz" | shasum -a 256 -c -
tar -xf bison.tar.xz
(
  cd bison-3.8.2 &&
  ./configure --disable-nls --prefix="$MATIEC_ROOT/tools" &&
  make -j 6 &&
  make install
)
```

在 `$MATIEC_ROOT` 中继续，生成工具链。之后回到仓库根目录运行核对脚本。临时目录被系统清除时需要重建。

```sh
BISON_BIN="$(command -v bison)"
if [ -x "$MATIEC_ROOT/tools/bin/bison" ]
then
  BISON_BIN="$MATIEC_ROOT/tools/bin/bison"
fi
cmake -S matiec -B build -DBUILD_TESTING=OFF -DBISON_EXECUTABLE="$BISON_BIN"
cmake --build build --target iec2c -j 6
./build/bin/iec2c -v
```

## 取证方式和实测基线

1. 通过工程导入器从 XML 取出 POU 声明和 ST 主体，补上 `END_FUNCTION_BLOCK`。本次直接提交含 `//` 的文本时，MatIEC 在第 2 行报告语法错误。核对脚本保留行号，将示例中两行独占一行的 `//` 注释置空，文件末尾加换行，未改可执行语句。
2. 将处理后的 ST 交给 `iec2c`，由 MatIEC 生成 `POUS.c`、`POUS.h` 等文件。C 适配器仅负责新建块实例、读入输入、调用编译后的功能块和打印输出。每个场景从新实例开始。
3. 每帧发送五个输入，依次为 `PartPresent`、`Clamped`、`RobotDone`、`ScanOK`、`ExitClear`。工位第 0 帧已经用全假输入扫描一次，C 进程也从该拍开始运行。
4. 逐帧比较 `Conveyor`、`Clamp`、`RobotReq`、`ScanReq`、`Release`、`Alarm`、`StepNo`、`CycleCount`、`ElapsedMs`。前八项取自工位仿真。报警后工位驻留时间仍增加，而块内计时停止，因此最后一项取自相同输入驱动的 Web 单块测试台。另行检查工艺约定中的扫码开始、循环完成和报警时刻。
5. 为确认比较器能检出偏差，在临时目录的对照试验中仅将 C 适配器报告的 `RobotReq` 固定为 0，脚本在首次发出请求的第 110 拍报错，显示 MatIEC 为 0、Web 为 1。恢复正常适配器后重新运行，以下场景全部通过。

| 场景 | 含第 0 拍的总帧数 | 首次报警拍 | 额外观察 |
| --- | ---: | ---: | --- |
| 正常两轮 | 691 | 无 | 第 225、570 拍进入扫码 |
| 机器人完成反馈缺失 | 281 | 260 | 第 265 拍起手动给回完成反馈，报警仍保持 |
| 机器人 2,980 ms 响应 | 380 | 无 | 第 259 拍进入扫码 |
| 机器人 3,000 ms 响应 | 381 | 无 | 截止拍 260 接受反馈 |
| 机器人 3,020 ms 响应 | 281 | 260 | 未进入扫码 |
| 上一轮完成位残留 | 281 | 260 | 第 1 拍起始终为高，旧反馈未被接受 |
| 作业时夹紧反馈中断 | 131 | 111 | 单拍丢失即报警 |
| 第二轮丢失完成反馈 | 626 | 605 | 第一轮在第 345 拍完成 |

本次固定样例对应以下 SHA-256。每次核对时脚本都会打印当前摘要，便于识别示例更新。

| 输入文件 | SHA-256 |
| --- | --- |
| 原始 TcPOU | `cf96baf6e0213cef4bd09aa249b655f355a286a8b3100a1bcae6f6602a35382b` |
| 送入 MatIEC 的 ST | `b4ee94e1f5c9466a91d247e46895fb76dba807dd5ec63f28d7746857d0e76731` |

**适用边界。** 此试验独立执行了控制程序，设备反馈仍来自同一套 [Web 设备模型](simulation.md)。它只核对本次样例和给定的信号序列，无法证明模型还原了真实设备，也未验证调度抖动、总线、机器人轨迹或安全功能。MatIEC 编译的是提取后的 IEC ST，不包含完整 TwinCAT 工程、TIA SCL 或厂商库。原厂编译和运行还需[对应工具链](research-bridges.md)的实测记录。

## 定时与边沿检测

在同一工具链下执行 `node scripts/check-timers.ts`。该[脚本](../scripts/check-timers.ts)将[托盘光电传感器块](../examples/FB_SignalTiming.st)原样交给两个运行环境。C 端按 20 ms 更新逻辑时钟，经过整秒时进位。逐拍比较五个布尔输出及三个毫秒值，并在指定拍核对独立预期。

2026-12-17 实测 8 组共 220 帧、1,760 个输出值全部一致。覆盖空站、上电即有托盘、短脉冲、短暂丢信号、提前离开、脉冲期间与到期拍再次到位、跨秒多轮进出。首次调用 F_TRIG 时输入为低会触发一次。示例的 ClearEdge 只代表检测到的原始边沿。统计实际离站前，应先确认该工位观察到对应托盘进站并完成初始化。

## 握手驱动和回执

按[联调检查步骤](sil.md#开发者独立检查)构建 SilChecks 后执行 `node scripts/check-sil.ts`。脚本从两个平台的默认源码生成便携 IEC 测试副本。MatIEC 编译的 C 子进程每收到一个请求就连续调用控制程序五次。C# ScanSession 读取应答，Node 根据已确认的输出计算下一拍设备输入。程序还检查错误校验字节、损坏序号、重置和重复调用。两套模板各用 2,000 与 3,000 ms 超时，分别走正常闭环、机器人缺失及输入重放三条路径。12 组共 6,732 帧、40,392 个输出位与本地逻辑一致。

加上 `--write-examples` 可更新[西门子模板](../examples/sil-tia-matiec.json)与[倍福模板](../examples/sil-twincat-matiec.json)的独立运行记录。该参数将替换这两个示例文件，每次执行产生新的任务 ID。以对应平台的默认工位打开「虚拟 PLC → 导入回执」即可检查。示例使用 3,000 ms 超时和 RobotDone 缺失，参考及回执均在 5.20 s 报警，701 帧共比较 4,206 个输出。MatIEC 只运行了便携 IEC 版本。真实 SCL、TcPOU 和专用虚拟 CPU 的验收分别见[工程站指南](sil.md)。
