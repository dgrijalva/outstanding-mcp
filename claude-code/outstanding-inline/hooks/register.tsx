import type { Register } from 'claude-code'

// outstanding-mcp's tools, as Claude Code names them.
const RAISE = 'mcp__outstanding__raise'
const UPDATE = 'mcp__outstanding__update'
const RESOLVE = 'mcp__outstanding__resolve'
const OURS = new Set([RAISE, UPDATE, RESOLVE])

type ItemInput = { id?: number; name?: string; description?: string; type?: string }

// What both a standalone row and a call inside a folded group carry.
type Call = {
  tool: string
  input: unknown
  output?: unknown
  isRunning: boolean
  isErrored: boolean
  isInterrupted: boolean
}

// The tools answer with the item as JSON text. The stored result's exact shape
// isn't promised, so look for the item's JSON anywhere in it.
function itemFrom(output: unknown): ItemInput | null {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? null)
  const candidates = [text]
  try {
    const walk = (v: unknown) => {
      if (typeof v === 'string') candidates.push(v)
      else if (Array.isArray(v)) v.forEach(walk)
      else if (v && typeof v === 'object') Object.values(v).forEach(walk)
    }
    walk(JSON.parse(text))
  } catch {}
  for (const c of candidates) {
    try {
      const v = JSON.parse(c)
      if (v && typeof v === 'object' && typeof v.id === 'number') return v as ItemInput
    } catch {}
  }
  return null
}

type Elements = { Box: any; Text: any; Markdown: any }

// One of our calls, drawn: a box for a raise, a dim line for an update or a
// resolve.
function draw({ Box, Text, Markdown }: Elements, call: Call, key: string) {
  const args = (call.input ?? {}) as ItemInput
  const item = call.output === undefined ? null : itemFrom(call.output)
  const id = item?.id ?? args.id
  const tag = id === undefined ? '' : `#${id} `

  if (call.tool === RAISE) {
    const blocking = args.type === 'blocking'
    return (
      <Box key={key} flexDirection="column" borderStyle="round" borderColor={blocking ? 'warning' : 'suggestion'} paddingX={1}>
        <Box flexDirection="row" gap={1}>
          <Text color={blocking ? 'warning' : 'suggestion'} bold>
            {blocking ? '? Question' : '? Provisional'}
          </Text>
          <Text bold>{`${tag}${args.name ?? ''}`}</Text>
          {call.isRunning ? <Text dimColor>raising…</Text> : null}
        </Box>
        <Markdown text={args.description ?? ''} />
      </Box>
    )
  }

  const name = item?.name ?? args.name ?? ''
  if (call.tool === UPDATE) {
    return (
      <Box key={key} flexDirection="column">
        <Text dimColor>{`↻ Updated question ${tag}${name}`}</Text>
        {args.description ? (
          <Box borderStyle="round" borderColor="subtle" paddingX={1}>
            <Markdown text={args.description} dimColor />
          </Box>
        ) : null}
      </Box>
    )
  }
  return <Text key={key} dimColor>{`✓ Resolved question ${tag}${name}`}</Text>
}

// Errored or interrupted calls keep Claude Code's own drawing.
const drawable = (c: Call) => OURS.has(c.tool) && !c.isErrored && !c.isInterrupted

export const register: Register = on => {
  // Claude Code folds runs of calls into one line ("Called outstanding 3 times,
  // ran 2 shell commands"). The group stays folded; our calls are drawn under
  // its line. A group of nothing but our calls drops the line.
  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const { calls, isExpanded, isCallsOnly } = e.props
    const ours = calls.filter(c => drawable(c as Call))
    // Full views (ctrl+o, --verbose) draw every call as its own row.
    if (ours.length === 0 || isExpanded) return next(e)

    const elements = $.ui.resolve(e) as unknown as Elements
    const rows = ours.map((c, i) => draw(elements, c as Call, c.tool_use_id ?? `call-${i}`))
    const onlyOurs = ours.length === calls.length && isCallsOnly === true
    const { Box } = elements
    return (
      <Box flexDirection="column">
        {onlyOurs ? null : await next(e)}
        {rows}
      </Box>
    )
  })

  // A call drawn as a row of its own.
  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const call = e.props as Call & { isExpanded?: boolean }
    if (!drawable(call) || call.isExpanded) return next(e)
    return draw($.ui.resolve(e) as unknown as Elements, call, 'call')
  })

  // The tools' JSON answers stay out of the transcript; ctrl+o still shows them.
  on('ui.render', { component: 'ToolResult' }, async ($, e, next) => {
    const { tool } = e.props as { tool: string }
    const expanded = (e.props as { isExpanded?: boolean }).isExpanded
    if (!OURS.has(tool) || expanded) return next(e)
    const { Box } = $.ui.resolve(e)
    return <Box />
  })
}
