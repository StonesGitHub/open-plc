# TIA Portal V20 外部 SCL 源的离线调试

从工程副本准备一个独立的 SCL 功能块，在工作台选择西门子平台后导入 `.scl`，打开“单块测试台”。先保留原始文件和版本号，核对输入、初值与输出，再导入激励。托盘工位“虚拟调试”还要求[工位约定的信号接口](simulation.md#plc-视角的-io)。本页范围是单个文本块的离线执行。完整工程、硬件配置、厂商编译结果和原厂虚拟 CPU 的运行证据需另行核对。

## 用托盘到位计数块验证

[示例 FB_TrayCount](../examples/tia-export.scl) 是手写的合成样例，模拟电池托盘连续经过传感器的计数过程。它采用 TIA 外部源常见的块头、变量标记和嵌套区域。此样例未经 TIA Portal V20 编译或真实设备验收。

将下列 JSON 粘贴进测试台的激励输入框并重放。第 1 拍有托盘到位，第 2 拍仍遮挡传感器，第 3 拍清空，第 4 拍第二件到位，`BatchFull` 置位。第 6 拍同时清零和到位时，清零优先。第 7 拍若托盘仍在，不重复计数。

```json
[
  {"inputs":{"Present":true},"expect":{"Arrived":true,"Total":1,"BatchFull":false}},
  {"inputs":{},"expect":{"Arrived":false,"Total":1}},
  {"inputs":{"Present":false},"expect":{"Total":1}},
  {"inputs":{"Present":true},"expect":{"Arrived":true,"Total":2,"BatchFull":true}},
  {"inputs":{"Present":false},"expect":{"Total":2}},
  {"inputs":{"Present":true,"Clear":true},"expect":{"Arrived":true,"Total":0,"BatchFull":false}},
  {"inputs":{"Clear":false},"expect":{"Arrived":false,"Total":0}}
]
```

## 支持范围

解析器只在 `FUNCTION_BLOCK "FB_Name"` 形式的带引号块名上启用以下兼容语法。使用这些元数据时需保留 `BEGIN`。普通 TwinCAT ST 不启用这些规则。关键字和布尔属性忽略大小写。

| 位置 | 可读取的内容 | 离线模型的处理 |
|---|---|---|
| 块名与第一段变量声明之间 | 单行 `TITLE = ...`、`AUTHOR : ...`、`FAMILY : ...`、`NAME : ...`、`VERSION : 0.1` | 记录原文，版本取主次编号。每个字段最多出现一次。 |
| 同一块头 | `{ S7_Optimized_Access := 'TRUE' }` | 只按符号访问变量，不推算 DB 偏移或模拟内存布局。 |
| 单个变量名与类型冒号之间 | `ExternalVisible`、`ExternalAccessible`、`ExternalWritable`、`S7_SetPoint` | 属性值限单引号包围的 TRUE 或 FALSE，多项用分号分隔。各属性最多一次。保留工程标记。 |
| 执行区独立行 | `REGION 名称` 与 `END_REGION` | 支持嵌套、无标题区域和 `END_REGION;`。每一对只能包围完整语句，不能横跨 IF 或 CASE 的分支。 |

[西门子 V20 块属性说明](https://docs.tia.siemens.cloud/r/en-us/v20/creating-and-managing-blocks/specifying-block-properties/overview-of-block-properties)区分块信息和运行设置。[V20 功能块示例](https://docs.tia.siemens.cloud/r/en-us/v20/communication-s7-1200-s7-1500/opc-ua-s7-1200-s7-1500/server-instructions-s7-1200-s7-1500/methods-s7-1200-s7-1500/instructions-for-using-server-methods-s7-1200-s7-1500)展示了优化访问和版本的写法。[区域说明](https://docs.tia.siemens.cloud/r/en-us/v20/scl-s7-1200-s7-1500/program-control-operations-s7-1200-s7-1500/region-structure-program-code-s7-1200-s7-1500)与 [SCL 导入导出说明](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/export/import/importing/exporting-data-of-a-plc-device/blocks/export/import-of-scl-blocks)展示了区域标签和注释。表中列出的是本项目实际支持的子集。

**外部访问权限。** [V20 Openness 接口](https://docs.tia.siemens.cloud/r/en-us/v20/tia-portal-openness-api-for-automation-of-engineering-workflows/export/import/importing/exporting-data-of-a-plc-device/blocks/accessing-db-value-parameter-without-export)会分别报告外部可见性、读写标记、设定值和保持状态。测试台只操作本地实例的输入映像。导入属性不会授予外部读写权限，测试结果也不验证 HMI 或 OPC UA 的权限配置。

## 遇到拒绝时

- 核对元数据所在位置、重复字段、单引号和区域边界。标题支持中文、常用标点、成对引号及行尾注释。复杂多语言标题、嵌套块注释、区域行内混排的语句和不完整的注释会被拒绝。
- 非优化块访问、保持性声明、库版本绑定、未知属性、编译指令、绝对地址、字符串表达式、多个功能块及其他超出[解释器子集](simulation.md#解释器与导出范围)的代码，需回到工程站核实。不要为使测试通过而直接删掉这些设置。
- [词法和语法检查](../shared/st.ts)按原文件行号与字符偏移读取。标题引号内的 `//` 和注释中的 `REGION` 不会变成程序指令。声明与执行区保留原文片段。仅在生成[独立测试副本](../shared/probe.ts)时，用[等宽空格](../shared/tia-view.ts)代替已验证的区域标签，保持其余字符的 UTF-16 偏移和换行。测试指纹仍绑定平台与规范化后的完整源码。
- [TwinCAT 的 .TcPOU 导出](../shared/engine.ts)通过解析器识别实际块名。块名前后的注释既不能把带引号的 TIA 块变成 ST，也不会因注释内含 SCL 示例而阻止合法 ST 导出。
- 运行 `node --test tests/tia-view.test.ts` 可检查样例重放、错误行号、区域边界、属性限制、TwinCAT 样例导出及重新导入、默认托盘工位连续 345 拍的等价性。
