import { describe, expect, it } from 'vitest'
import { sequentialTimelineMessages } from '../../conversationReadingOrder.js'

const reply = (id, status, runId = 'run') => ({ id, role: 'agent', agentKind: id,
  groupId: 'group', trace: { runId, status } })

describe('sequential timeline reading', () => {
  it('retains concurrent replies without revealing later replies before the first finishes', () => {
    const first = reply('first', 'running'), second = reply('second', 'completed')
    const question = { id: 'question', role: 'user' }
    const messages = [question, first, second]
    expect(sequentialTimelineMessages(messages)).toEqual([question, first])
    expect(messages).toEqual([question, first, second])
    expect(sequentialTimelineMessages([question, reply('first', 'completed'), second])).toHaveLength(3)
  })

  it.each(['completed', 'failed', 'timeout', 'stopped', 'cancelled', 'interrupted', 'partial', 'budget-exhausted', 'circuit-breaker'])(
    'releases later replies after %s and leaves other runs and notices accessible', status => {
      const first = reply('first', status), second = reply('second', 'running')
      const third = reply('third', 'completed'), other = reply('other', 'running', 'another-run')
      const notice = { id: 'warning', role: 'system', content: 'Action required' }
      expect(sequentialTimelineMessages([first, second, third, notice, other])).toEqual([first, second, notice, other])
    })

  it('handles queued/live placeholders and terminal system replies without hiding untraced history', () => {
    const first = { ...reply('first', ''), traceRunId: 'live', provisional: true }
    const failed = { ...reply('second', 'failed', 'live'), role: 'system' }
    const history = { id: 'history', role: 'agent', agentKind: 'first', content: 'Old answer' }
    expect(sequentialTimelineMessages([history, first, failed])).toEqual([history, first])
    first.liveAgentRun = { status: 'failed' }
    expect(sequentialTimelineMessages([history, first, failed])).toEqual([history, first, failed])
    expect(sequentialTimelineMessages([reply('queued', 'queued'), reply('second', 'running')])).toHaveLength(1)
  })
})
