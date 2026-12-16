// TIA block headers and region labels are line-oriented, unlike IEC statements.
// Called only on real lexer tokens outside comments in a quoted SCL FB.
export type TiaSection = 'header' | 'declarations' | 'body'
export type TiaMarker = { offset: number; end: number }
const headerKeys = new Set(['TITLE', 'AUTHOR', 'FAMILY', 'NAME', 'VERSION'])
const label = /^(?:[\p{L}\p{M}\p{N} \t._,():/+&%-]|"[^"]*"|'[^']*')*$/u

export function tiaLine(
  source: string,
  offset: number,
  word: string,
  section: TiaSection,
  error: (message: string) => never,
): TiaMarker | undefined {
  const region = word === 'REGION' || word === 'END_REGION'
  if (region ? section !== 'body' : section !== 'header' || !headerKeys.has(word)) return
  const left = source.lastIndexOf('\n', offset - 1) + 1
  if (!/^[ \t]*$/.test(source.slice(left, offset))) return
  const start = offset + word.length
  const newline = source.indexOf('\n', start)
  const tail = source.slice(start, newline < 0 ? undefined : newline).replace(/\r$/, '')
  // Never mistake "//" inside a quoted title for the start of a comment.
  const comment = /"[^"]*"|'[^']*'|\/\/|\(\*/g
  let end = tail.length
  for (const token of tail.matchAll(comment)) {
    if (token[0] === '//' || token[0] === '(*') {
      end = token.index
      if (token[0] === '(*' && !/^\(\*(?:(?!\(\*|\*\)).)*\*\)[ \t]*(?:\/\/.*)?$/.test(tail.slice(end)))
        error('TIA 元数据行尾仅支持完整的单行注释')
      break
    }
  }
  const value = tail.slice(0, end).trim()
  const valid =
    word === 'VERSION'
      ? /^:\s*\d+\.\d+$/.test(value)
      : region
        ? (word === 'END_REGION' && value === ';') || label.test(value)
        : value.startsWith(word === 'TITLE' ? '=' : ':') &&
          value.slice(1).trim() !== '' &&
          label.test(value.slice(1))
  if (!valid) error('不支持的 TIA ' + word + ' 格式，请将属性和程序语句分行书写')
  return { offset, end: start + end }
}

// The source slices shown to the user retain the original text. In the portable
// probe copy, replace only validated markers, keeping UTF-16 offsets and CRLF.
export function maskRegions(implementation: string, base: number, markers: TiaMarker[]) {
  if (!markers.length) return implementation
  const code = implementation.split('')
  for (const { offset, end } of markers) code.fill(' ', offset - base, end - base)
  return code.join('')
}
