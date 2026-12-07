const LABELS = { codex: ['Codex'], claude: ['Claude Code', 'Claude'], 'deepseek-harness': ['DeepSeek Harness', 'DeepSeek', 'deepseek-harness'], hermes: ['Hermes'], workbuddy: ['WorkBuddy'] }
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Conservative, deterministic addressing. Descriptions/comparisons are not tasks.
// One assignment per member; ambiguous repeated addressing keeps normal routing.
export function parseAgentAssignments(text, kinds = []) {
  const source = String(text || '')
  const aliases = kinds.flatMap(kind => [...new Set([kind, ...(LABELS[kind] || [])])].map(alias => ({ kind, alias })))
    .sort((a, b) => b.alias.length - a.alias.length)
  if (!aliases.length) return null
  const re = new RegExp(`(^|\\s+|[，,。.;；\\n]|然后|同时|最后|接着|再|\\bthen\\s+|\\band\\s+|\\bfinally\\s+)\\s*(?:请|麻烦|由|让|交给)?\\s*@?(${aliases.map(a => escape(a.alias)).join('|')})(?![a-z0-9_-])\\s*[，,:：]?\\s*`, 'giu')
  const matches = [...source.matchAll(re)]
  if (!matches.length || source.slice(0, matches[0].index).trim()) return null
  const steps = []
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]
    const kind = aliases.find(a => a.alias.toLowerCase() === match[2].toLowerCase()).kind
    const task = source.slice(match.index + match[0].length, matches[i + 1]?.index ?? source.length).trim().replace(/[，,。.;；]+$/, '').trim()
    if (!/^(?:你(?:来|去)?|请|帮|把|将|给|负责|先|去|来|检查|审查|修改|修复|实现|编写|写|生成|整理|分析|总结|测试|验证|设计|完成|处理|阅读|查看|等|执行|review\b|inspect\b|analy[sz]e\b|create\b|check\b|fix\b|implement\b|write\b|test\b|summari[sz]e\b)/iu.test(task) || steps.some(s => s.kind === kind)) return null
    const boundary = `${steps.at(-1)?.task || ''}${match[1]}${task.slice(0, 18)}`
    const sequential = i > 0 && (/然后|最后|接着|完成后|之后|等待|等.{0,8}完成|then|finally|after/iu.test(boundary) || match[1] === '再')
    steps.push({ kind, task, dependsOn: sequential ? steps.map(s => s.kind) : [] })
  }
  return steps.length ? steps : null
}

export function assignmentPrompt(plan, kind) {
  const step = plan?.find(s => s.kind === kind)
  return step ? `Explicit user assignment for ${kind}: ${step.task}\nPerform only your assigned task. Other members own their assignments. Use predecessor results as evidence; do not claim their work as your own.` : ''
}
export function assignmentIsReadOnly(task) {
  const value=String(task || '').replace(/(?:不要|不许|无需|不用|禁止)\s*(?:修改|写入|保存|编辑|删除)/g,'')
  return /检查|审查|核对|查看|看看|看一下|分析|总结|阅读|review|inspect|check|analy[sz]e|summari[sz]e/i.test(value)
    && !/修改|修复|编辑|优化|调整|写入|生成|创建|保存|删除|重写|改成|实现|fix|edit|write|create|implement|save|delete/i.test(value)
}

export function inspectAgentAssignments(text, kinds = []) {
  const source = String(text || '')
  const aliases = kinds.flatMap(kind => [...new Set([kind, ...(LABELS[kind] || [])])].map(alias => ({ kind, alias })))
    .sort((a, b) => b.alias.length - a.alias.length)
  const named = []
  for (const { kind, alias } of aliases) {
    if (new RegExp(`(?:^|[\\s，,。.;；])@?${escape(alias)}(?![a-z0-9_-])`, 'iu').test(source) && !named.includes(kind)) named.push(kind)
  }
  const addressed = aliases.some(({ alias }) => new RegExp(`^\\s*(?:请|麻烦)?\\s*@?${escape(alias)}(?![a-z0-9_-])`, 'iu').test(source))
  const steps = parseAgentAssignments(source, kinds)
  const bareName = aliases.some(({ alias }) => new RegExp(`(?:^|\\s|[，,:：])@?${escape(alias)}\\s*$`, 'iu').test(source))
  const incomplete = addressed && (bareName || (steps && named.some(kind => !steps.some(step => step.kind === kind)))
    || (!steps && named.length > 1 && /你负责|你去|负责|然后|最后/.test(source)))
  return { steps: steps || [], namedKinds: addressed ? named : [], incomplete: Boolean(incomplete) }
}
