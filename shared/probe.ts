import type { Vendor } from './contract.ts'
import { inputs, outputs } from './contract.ts'
import { parseST } from './st.ts'
import { silDigest, silVersion } from './sil.ts'

const indices = (n: number) => Array.from({ length: n }, (_, i) => i)
const octet = (n: number) => 'BYTE#16#' + n.toString(16).padStart(2, '0').toUpperCase()
const zero = octet(0)
const ff = octet(255)
const xmlHead = '<?xml version="1.0" encoding="utf-8"?>\n<TcPlcObject Version="1.1.0.1">\n'
const guid = () => '{' + crypto.randomUUID() + '}'

// This is an instrumented, isolated copy of the selected block, never a patch
// to the original engineering project. Its external pins carry a test protocol.
export async function probe(vendor: Vendor, source: string) {
  const program = parseST(source)
  if (program.usesIec)
    throw Error('逐拍联调不支持 TIME、标准定时器和边沿实例。请使用本地调试或单块测试台复测。')
  const { variables, initial } = program
  program.slot('StepNo', 'VAR_OUTPUT', 'DINT')
  program.slot('CycleCount', 'VAR_OUTPUT', 'DINT')
  for (const k of inputs) program.slot(k, 'VAR_INPUT', 'BOOL')
  for (const k of outputs) program.slot(k, 'VAR_OUTPUT', 'BOOL')
  if (
    variables.some(
      (v) => v.scope === 'VAR_INPUT' && !inputs.some((i) => i.toUpperCase() === v.name.toUpperCase()),
    )
  )
    throw Error('虚拟 PLC 驱动只接收工位定义的五个输入，请先用单块测试台调试额外输入')
  if (
    variables.some((v) =>
      /^(SilIo|(?:Req[0-7]|Res(?:[0-9]|1[0-5])|GVL_OpenPlcSil|FB_OpenPlcSil|PRG_OpenPlcSil)$)/i.test(
        v.name,
      ),
    )
  )
    throw Error('变量名与虚拟 PLC 接口的保留名称冲突')
  const digest = await silDigest(vendor, source)
  const prefix = digest
    .slice(0, 16)
    .match(/../g)!
    .map((x) => parseInt(x, 16))
  const fields = [
    ...variables.map((v) => v.name + ' : ' + v.type),
    ...indices(8).map((i) => 'SilIoRx' + i + ' : BYTE'),
    'SilIoHi : BYTE',
    'SilIoLo : BYTE',
    'SilIoEcho : BYTE',
    'SilIoOut : BYTE',
    'SilIoArmed : BOOL',
    'SilIoRun : BOOL',
  ]
    .map((v) => '    ' + v + ';')
    .join('\n')
  const names = new Set(variables.map((v) => v.name.toUpperCase()))
  const logic = program.executable
    .replace(/\/\/[^\n]*|\(\*[\s\S]*?\*\)/g, ' ')
    .replace(/#?([a-zA-Z_]\w*)/g, (_, id: string) => {
      if (names.has(id.toUpperCase())) return '#' + id
      return id
    })
  const declare = variables
    .map((v, i) => '        #' + v.name + ' := ' + String(initial[i]).toUpperCase() + ';')
    .join('\n')
  const setInputs = inputs
    .map((k, i) => '        #' + k + ' := (#SilIoRx4 AND ' + octet(1 << i) + ') <> ' + zero + ';')
    .join('\n')
  const packOutputs = outputs
    .map((k, i) => '        IF #' + k + ' THEN #SilIoOut := #SilIoOut OR ' + octet(1 << i) + '; END_IF;')
    .join('\n')
  const body = `IF (#SilIoRx0 = ${octet(0x53)}) AND (#SilIoRx1 = ${octet(0x31)}) AND
   (#SilIoRx2 = #SilIoRx6) AND (#SilIoRx3 = #SilIoRx7) AND
   ((#SilIoRx4 XOR #SilIoRx5) = ${ff}) AND ((#SilIoRx4 AND ${octet(224)}) = ${zero}) THEN
    IF (#SilIoRx2 = ${ff}) AND (#SilIoRx3 = ${ff}) THEN
        #SilIoArmed := TRUE;
        #SilIoRun := FALSE;
        #SilIoOut := ${zero};
        #SilIoEcho := #SilIoRx4;
        #SilIoHi := ${ff};
        #SilIoLo := ${ff};
    ELSIF (#SilIoRx2 = ${zero}) AND (#SilIoRx3 = ${zero}) AND #SilIoArmed THEN
${declare}
        #SilIoArmed := FALSE;
        #SilIoRun := TRUE;
        #SilIoHi := ${zero};
        #SilIoLo := ${zero};
        #SilIoEcho := ${zero};
        #SilIoOut := ${zero};
    ELSIF #SilIoRun AND ((#SilIoRx2 <> #SilIoHi) OR (#SilIoRx3 <> #SilIoLo)) THEN
${setInputs}
${logic
  .split('\n')
  .map((line) => '        ' + line)
  .join('\n')}
        #SilIoOut := ${zero};
${packOutputs}
        #SilIoEcho := #SilIoRx4;
        #SilIoHi := #SilIoRx2;
        #SilIoLo := #SilIoRx3;
    END_IF;
END_IF;`
  const values = [
    ...[0x50, 0x31, ...prefix].map(octet),
    '#SilIoHi',
    '#SilIoLo',
    '#SilIoEcho',
    '#SilIoOut',
    '#SilIoHi',
    '#SilIoLo',
  ]
  // The payload and its first sequence are committed before the trailing copy.
  function render(lang: 'tia' | 'twincat' | 'iec') {
    const read = (i: number) =>
      lang === 'tia' ? '%IB' + i : lang === 'twincat' ? 'GVL_OpenPlcSil.Request[' + i + ']' : 'Req' + i
    const write = (i: number) =>
      lang === 'tia' ? '%QB' + i : lang === 'twincat' ? 'GVL_OpenPlcSil.Response[' + i + ']' : 'Res' + i
    const code = [
      ...indices(8).map((i) => '#SilIoRx' + i + ' := ' + read(i) + ';'),
      body,
      ...values.map((v, i) => write(i) + ' := ' + v + ';'),
    ].join('\n')
    return lang === 'tia' ? code : code.replace(/(?<![\w])#(?=[A-Za-z_])/g, '')
  }
  const vars = 'VAR\n' + fields + '\nEND_VAR'
  // The IEC version exposes the same request and response as byte pins so an
  // independent IEC compiler can validate the gate without the vendor SDKs.
  const portable = [
    'FUNCTION_BLOCK FB_OpenPlcSil',
    'VAR_INPUT',
    ...indices(8).map((i) => '    Req' + i + ' : BYTE;'),
    'END_VAR',
    'VAR_OUTPUT',
    ...indices(16).map((i) => '    Res' + i + ' : BYTE;'),
    'END_VAR',
    vars,
    render('iec'),
    'END_FUNCTION_BLOCK',
  ].join('\n')
  const files: Record<string, string> = {}
  if (vendor === 'tia') {
    files['FB_OpenPlcSil.scl'] = [
      'FUNCTION_BLOCK "FB_OpenPlcSil"',
      vars,
      'BEGIN',
      render('tia'),
      'END_FUNCTION_BLOCK',
    ]
      .join('\r\n')
      .replace(/\r?\n/g, '\r\n')
  } else {
    const gvl =
      "{attribute 'qualified_only'}\nVAR_GLOBAL\n    Request : ARRAY[0..7] OF BYTE;\n    Response : ARRAY[0..15] OF BYTE;\nEND_VAR"
    files['GVL_OpenPlcSil.TcGVL'] =
      xmlHead +
      '  <GVL Name="GVL_OpenPlcSil" Id="' +
      guid() +
      '">\n    <Declaration><![CDATA[' +
      gvl +
      ']]></Declaration>\n  </GVL>\n</TcPlcObject>'
    files['PRG_OpenPlcSil.TcPOU'] =
      xmlHead +
      '  <POU Name="PRG_OpenPlcSil" Id="' +
      guid() +
      '" SpecialFunc="None">\n    <Declaration><![CDATA[PROGRAM PRG_OpenPlcSil\n' +
      vars +
      ']]></Declaration>\n    <Implementation><ST><![CDATA[' +
      render('twincat') +
      ']]></ST></Implementation>\n  </POU>\n</TcPlcObject>'
  }
  files['manifest.json'] = JSON.stringify(
    {
      version: silVersion,
      vendor,
      digest,
      block: program.name,
      periodMs: 20,
      inputs,
      outputs,
      generated: Object.keys(files),
    },
    null,
    2,
  )
  files['README.txt'] = [
    '仅用于隔离的厂商虚拟 PLC。严禁下载至真实、在役或可达现场的控制器。',
    vendor === 'tia'
      ? '仅在 PLCSIM Advanced 专用工程生成 FB_OpenPlcSil 并在循环 OB 中单实例调用。预留 IB0..7、QB0..15，只使用本机 Softbus。'
      : '仅在本机 TwinCAT Usermode 专用工程导入 GVL 和 PRG，并在周期任务中调用一次 PRG_OpenPlcSil。两个字节数组需发布 ADS 符号。',
    '逻辑步长为 20 ms。重复的序号不会多执行一次。仅比对逻辑握手，不测量运行时实时性能。',
    '工程站独立审核源码、测试程序和目标映射，登记 PLC_SIL_APPROVED_SHA256。请参阅 docs/sil.md。',
    'SHA-256  ' + digest,
  ].join('\r\n')
  return { files, digest, portable }
}
