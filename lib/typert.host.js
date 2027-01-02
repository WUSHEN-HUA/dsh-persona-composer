// Typert Loader discovers this face through the package's ./typert export.
// The browser face lives in the hand-written client bundle; tests check parity.
import { isRemoteJsonValue } from '@deepseek-ai/dsh-typert-protocol'

export const REMOTE_NAMESPACE = 'personaComposer'
const PACKAGE = 'dsh-persona-composer'

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function strictCodec(name, parse) {
  const schema = { parse }
  return { mode: 'strict', typeSymbol: PACKAGE + '#' + name, create: () => schema }
}

const queryCodec = strictCodec('PersonaQuery', (value) => {
  if (!isRecord(value)) throw new TypeError('查询必须为 JSON 对象。')
  const query = {}
  for (const key of ['sessionId', 'cwd', 'presetId']) {
    if (!Object.hasOwn(value, key)) continue
    if (typeof value[key] !== 'string') throw new TypeError(key + ' 必须为字符串。')
    query[key] = value[key]
  }
  return query
})

const actionCodec = strictCodec('PersonaAction', (value) => {
  // The model owns action-specific validation (including whether fields are
  // allowed); the carrier codec enforces a lossless JSON record at the edge.
  if (!isRecord(value) || !isRemoteJsonValue(value)) throw new TypeError('操作参数必须为 JSON 对象。')
  return value
})

function resultCodec(name, isResult) {
  return strictCodec(name, (value) => {
    if (!isRecord(value) || !isResult(value)) throw new TypeError('无效的人格编排结果：' + name)
    return value
  })
}

function direct(method, name, codec, result, optional = false) {
  return {
    id: PACKAGE + '#' + REMOTE_NAMESPACE + '/' + method,
    service: REMOTE_NAMESPACE,
    namespace: REMOTE_NAMESPACE,
    method,
    invocation: { kind: 'direct' },
    parameters: [{ name, wire: name, source: 'json', codec, ...(optional ? { acceptsUndefined: true } : {}) }],
    result,
  }
}

export const TYPERT = {
  package: PACKAGE,
  face: 'host',
  schemas: [],
  model: { services: [], events: [], objects: [] },
  invocations: [
    direct('getState', 'query', queryCodec, resultCodec('PersonaState', value => isRecord(value.store) && isRecord(value.meta)), true),
    direct('preview', 'query', queryCodec, resultCodec('PersonaPreview', value => typeof value.text === 'string' && typeof value.markdown === 'string'), true),
    direct('action', 'body', actionCodec, resultCodec('PersonaActionResult', () => true)),
  ],
}
