// C6 · Channels (beta) in the window.
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChannelsHost, OPEN_CHANNELS_EVENT } from '../src/components/Channels/ChannelsHost'
import { ChannelsDialog } from '../src/components/Channels/ChannelsDialog'
import { useThreadStore } from '../src/store/thread.store'
import type { Channel, ChannelView } from '../shared/types/channel'

const channel: Channel = { id: 'c1', workspaceId: 'w', projectId: 'p', rootPath: '/p', name: 'release', purpose: '', leadMemberId: 'm1', createdAt: 1,
  members: [{ id: 'm1', channelId: 'c1', label: 'Ana', provider: 'claude', createdAt: 1 }, { id: 'm2', channelId: 'c1', label: 'Rui', provider: 'codex', createdAt: 1 }] }
const view: ChannelView = { channel, tasks: [{ id: 't1', channelId: 'c1', rootRequestSeq: 1, assigneeMemberId: 'm2', text: '@Rui tests', kind: 'work', resultPosted: false, author: { kind: 'person' }, state: 'running', revision: 1, createdAt: 1, updatedAt: 1 }],
  events: [
    { seq: 1, channelId: 'c1', kind: 'message', author: { kind: 'person' }, text: '@Rui run the tests', createdAt: 1 },
    { seq: 2, channelId: 'c1', kind: 'result', author: { kind: 'member', memberId: 'm1', label: 'Ana' }, text: 'All green', createdAt: 2 },
    { seq: 3, channelId: 'c1', kind: 'note', author: { kind: 'system' }, text: '', code: 'channelLeadRequired', createdAt: 3 },
    { seq: 4, channelId: 'c1', kind: 'transferred', author: { kind: 'member', memberId: 'm1', label: 'Ana' }, text: '@Rui', createdAt: 4 },
    { seq: 5, channelId: 'c1', kind: 'note', author: { kind: 'system' }, text: '', code: 'delegationLimit', createdAt: 5 }
  ] }
const stub = (channelApi: object | undefined) => { Object.defineProperty(window, 'oxe', { value: { channel: channelApi }, configurable: true, writable: true }) }
afterEach(() => { cleanup(); useThreadStore.setState({ snapshot: null } as never) })

describe('channels beta', () => {
  it('offers retry instead of creating a duplicate channel when the list fails', async () => {
    const listAll = vi.fn().mockRejectedValueOnce(new Error('Unavailable')).mockResolvedValueOnce([channel])
    stub({ listAll, read: async () => view, onChanged: () => () => {} })
    render(<ChannelsDialog onClose={() => {}} />)
    const retry = await screen.findByRole('button', { name: 'Reload channels' })
    expect(screen.queryByLabelText('Channel name')).toBeNull()
    await userEvent.click(retry)
    expect(await screen.findByLabelText('Message')).toBeInTheDocument()
  })

  it('keeps drafts separate while switching channels and returns focus after dismissing creation', async () => {
    const user = userEvent.setup()
    const other = { ...channel, id: 'c2', name: 'review' }
    const send = vi.fn()
    stub({ listAll: async () => [channel, other], read: async (id: string) => ({ ...view, channel: id === 'c1' ? channel : other }), send, onChanged: () => () => {} })
    render(<ChannelsDialog onClose={() => {}} />)
    await user.type(await screen.findByLabelText('Message'), 'first')
    const trigger = screen.getByRole('button', { name: 'New channel' })
    await user.click(trigger)
    const name = await screen.findByLabelText('Channel name')
    await user.type(name, '###  ')
    expect(screen.getByRole('button', { name: 'Create channel' })).toBeDisabled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(trigger).toHaveFocus())
    await user.click(screen.getByRole('button', { name: /^review,/ }))
    expect(await screen.findByLabelText('Message')).toHaveValue('')
    await user.type(screen.getByLabelText('Message'), 'second')
    await user.click(screen.getByRole('button', { name: /^release,/ }))
    expect(await screen.findByLabelText('Message')).toHaveValue('first')
    expect(send).not.toHaveBeenCalled()
  })

  it('creates the first channel, adds an agent and addresses the draft without sending it', async () => {
    useThreadStore.setState({ snapshot: { thread: { id: 'x', workspaceId: 'w', projectId: 'p', rootPath: '/p' } } } as never)
    let current: Channel = { ...channel, members: [], leadMemberId: null }
    const list: Channel[] = []
    const create = vi.fn(async () => { list.push(current); return current })
    const addMember = vi.fn(async () => { current = { ...current, members: [channel.members[0]] } })
    const send = vi.fn(async () => ({ seq: 1, taskIds: [] }))
    stub({ list: async () => [...list], create, addMember, send, read: async () => ({ channel: current, events: [], tasks: [] }), onChanged: () => () => {} })
    render(<ChannelsDialog onClose={() => {}} />)
    const input = await screen.findByLabelText('Channel name')
    expect(screen.queryByRole('complementary')).toBeNull()
    await userEvent.type(input, 'release')
    await userEvent.click(screen.getByRole('button', { name: 'Create channel' }))
    const member = await screen.findByLabelText('Name (used after @)')
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ name: 'release', accessMode: 'ask' }))
    expect(screen.queryByLabelText('Message')).toBeNull()
    await userEvent.type(member, 'Ana')
    await userEvent.click(screen.getByRole('button', { name: 'Add member' }))
    const message = await screen.findByLabelText('Message')
    await userEvent.type(message, 'review')
    await userEvent.click(screen.getByRole('button', { name: 'Message @Ana' }))
    expect(message).toHaveFocus()
    expect(message).toHaveValue('@Ana review')
    message.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }))
    message.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, repeat: true, bubbles: true }))
    expect(send).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith('c1', '@Ana review')
  })
  it('shows nothing and listens to nothing while the beta is off', async () => {
    const state = vi.fn(async () => ({ enabled: false }))
    stub({ state })
    const { container } = render(<ChannelsHost />)
    await waitFor(() => expect(state).toHaveBeenCalled())
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_CHANNELS_EVENT)) })
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByTestId('channels-dialog')).toBeNull()
  })

  it('opens from the palette event when the beta is on', async () => {
    stub({ state: vi.fn(async () => ({ enabled: true })), list: vi.fn(async () => []), read: vi.fn(), onChanged: vi.fn(() => () => {}) })
    render(<ChannelsHost />)
    await waitFor(() => expect(window.oxe.channel?.state).toHaveBeenCalled())
    await act(async () => { await Promise.resolve() })
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_CHANNELS_EVENT)) })
    expect(await screen.findByTestId('channels-dialog')).toBeInTheDocument()
  })

  it('lists the project channels, shows who said what and sends the person text', async () => {
    useThreadStore.setState({ snapshot: { thread: { id: 'x', workspaceId: 'w', projectId: 'p', rootPath: '/p' } } } as never)
    const send = vi.fn(async () => ({ seq: 4, taskIds: ['t2'] }))
    const cancel = vi.fn(async () => {})
    stub({ list: vi.fn(async () => [channel, { ...channel, id: 'other', projectId: 'q', name: 'elsewhere' }]), read: vi.fn(async () => view), send, cancel, onChanged: vi.fn(() => () => {}) })
    render(<ChannelsDialog onClose={() => {}} />)
    expect(await screen.findByText('All green')).toBeInTheDocument()
    expect(screen.queryByText('elsewhere')).toBeNull() // another project's channel
    expect(screen.getByText('Nobody was picked: write @Name or choose a lead.')).toBeInTheDocument()
    expect(screen.getByText('@Rui is working')).toBeInTheDocument()
    expect(screen.getByText('@Ana handed the task to @Rui.')).toBeInTheDocument()
    expect(screen.getByText(/reached their limit of active tasks/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel task' }))
    expect(cancel).toHaveBeenCalledWith('c1', 't1')
    await userEvent.type(screen.getByLabelText('Message'), '@Ana review')
    await userEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenCalledWith('c1', '@Ana review')
  })
})
