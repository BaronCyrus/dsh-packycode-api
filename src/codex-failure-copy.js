/** Only these fixed descriptions reach the UI. Never quote an upstream error body. */
const causes = {
  stream: ['上游响应流中断', 'Upstream response stream interrupted'],
  connect: ['无法连接上游服务', 'Could not connect to the upstream service'],
  timeout: ['上游响应超时', 'Upstream response timeout'],
  exhausted: ['Codex CLI 重试次数已用尽', 'Codex CLI retries exhausted'],
  server: ['上游服务错误', 'Upstream service error'],
  rate: ['请求频率受限', 'Rate limit reached'],
  auth: ['身份验证失败', 'Authentication failed'],
  quota: ['可用额度不足', 'Insufficient quota'],
  access: ['上游拒绝了请求', 'Request denied by the upstream service'],
  context: ['上下文超限', 'Context window exceeded'],
  model: ['模型不可用', 'Model unavailable'],
  request: ['请求参数有误', 'Invalid request'],
  sandbox: ['沙箱错误', 'Sandbox error'],
  exit: ['Codex CLI 进程意外退出', 'Codex CLI exited unexpectedly'],
  interrupted: ['Codex 轮次被中断', 'Codex turn interrupted'],
  unknown: ['Codex 失败原因未知', 'Unknown Codex failure'],
}

export function codexCauseLabels(language) {
  return Object.fromEntries(Object.entries(causes).map(([id, labels]) => ['codexCause_' + id, labels[language === 'zh' ? 0 : 1]]))
}

export function codexCauseMessage({ cause, nativeCode, status, requestId }, includeReference) {
  const [zh, en] = Object.hasOwn(causes, cause) ? causes[cause] : causes.unknown
  return [zh + ' / ' + en, nativeCode && nativeCode !== 'other' && nativeCode,
    status && 'HTTP ' + status, includeReference && requestId && 'Request ID ' + requestId].filter(Boolean).join(' · ')
}
