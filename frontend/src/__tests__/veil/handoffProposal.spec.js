import { describe, expect, it } from 'vitest'
import { readHandoffProposal } from '../../handoffProposal.js'

describe('handoff draft evidence', () => {
  const source = { id: 'source', groupId: 'arm' }
  const entry = { kind: 'decision', text: 'ESP32', sourceId: 'source' }
  const reply = entries => ({ role: 'agent', groupId: 'arm', id: 'reply',
    content: JSON.stringify({ type: 'veil-handoff', entries }) })
  it('accepts a grounded proposal and leaves unsupported categories empty', () => {
    expect(readHandoffProposal(reply([entry]), [source])).toEqual([entry])
  })
  it('rejects invented citations, unrelated conversations, and ambiguous decisions', () => {
    expect(readHandoffProposal(reply([entry]), [])).toBeNull()
    expect(readHandoffProposal(reply([entry]), [{ ...source, groupId: 'other' }])).toBeNull()
    expect(readHandoffProposal(reply([entry, { ...entry, text: 'STM32' }]), [source])).toBeNull()
  })
})
