import type { Register } from 'claude-code'

// outstanding-mcp's tools, as Claude Code names them.
const RAISE = 'mcp__outstanding__raise'
const UPDATE = 'mcp__outstanding__update'
const RESOLVE = 'mcp__outstanding__resolve'
const OURS = new Set([RAISE, UPDATE, RESOLVE])

type ItemInput = { id?: number; name?: string; description?: string; type?: string }

// The tools answer with the item as JSON text. The stored result's exact shape
// isn't promised, so look for the item's JSON anywhere in it.
function itemFrom(output: unknown): ItemInput | null {
  const text = typeof output === 'string' ? output : JSON.stringify(output ?? null)
  const candidates = [text]
  try {
    const parsed = JSON.parse(text)
    const walk = (v: unknown) => {
      if (typeof v === 'string') candidates.push(v)
      else if (Array.isArray(v)) v.forEach(walk)
      else if (v && typeof v === 'object') Object.values(v).forEach(walk)
    }
    walk(parsed)
  } catch {}
  for (const c of candidates) {
    try {
      const v = JSON.parse(c)
      if (v && typeof v === 'object' && typeof v.id === 'number') return v as ItemInput
    } catch {}
  }
  return null
}

export const register: Register = on => {
  // Claude Code folds runs of MCP calls into one line ("Called outstanding 3
  // times"). A group holding one of ours is unfolded so each call draws as its
  // own row; the ids remember which rows were unfolded here, as opposed to a
  // full view (ctrl+o, --verbose) that unfolds everything itself.
  const unfolded = new Set<string>()

  on('ui.render', { component: 'ToolGroup' }, async ($, e, next) => {
    const ours = e.props.calls.filter(c => OURS.has(c.tool))
    if (ours.length === 0 || e.props.isExpanded) return next(e)
    for (const c of ours) if (c.tool_use_id) unfolded.add(c.tool_use_id)
    return next({ ...e, props: { ...e.props, isExpanded: true } })
  })

  on('ui.render', { component: 'ToolUse' }, async ($, e, next) => {
    const { tool, tool_use_id, input, output, isRunning, isErrored, isInterrupted, isExpanded } = e.props
    // Full views keep the engine's row, unless it was unfolded above; errors
    // and interruptions keep it too.
    const full = isExpanded && !unfolded.has(tool_use_id)
    if (!OURS.has(tool) || full || isErrored || isInterrupted) return next(e)

    const { Box, Text, Markdown } = $.ui.resolve(e)
    const args = (input ?? {}) as ItemInput
    const item = output === undefined ? null : itemFrom(output)
    const id = item?.id ?? args.id
    const tag = id === undefined ? '' : `#${id} `

    if (tool === RAISE) {
      const blocking = args.type === 'blocking'
      return (
        <Box flexDirection="column" borderStyle="round" borderColor={blocking ? 'warning' : 'suggestion'} paddingX={1}>
          <Box flexDirection="row" gap={1}>
            <Text color={blocking ? 'warning' : 'suggestion'} bold>
              {blocking ? '? Question' : '? Provisional'}
            </Text>
            <Text bold>{`${tag}${args.name ?? ''}`}</Text>
            {isRunning ? <Text dimColor>raising…</Text> : null}
          </Box>
          <Markdown text={args.description ?? ''} />
        </Box>
      )
    }

    const name = item?.name ?? args.name ?? ''
    if (tool === UPDATE) {
      return (
        <Box flexDirection="column">
          <Text dimColor>{`↻ Updated question ${tag}${name}`}</Text>
          {args.description ? (
            <Box borderStyle="round" borderColor="subtle" paddingX={1}>
              <Markdown text={args.description} dimColor />
            </Box>
          ) : null}
        </Box>
      )
    }
    return <Text dimColor>{`✓ Resolved question ${tag}${name}`}</Text>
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
