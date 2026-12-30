import { create } from 'zustand'

interface Picker {
  prompt: string
  targets: { paneId: string; label: string }[]
  choose: (id?: string) => void
}

export const useAgentPastePicker = create<{ picker?: Picker }>(() => ({}))

export function choosePasteTarget(prompt: string, targets: Picker['targets']): Promise<string | undefined> {
  if (useAgentPastePicker.getState().picker) return Promise.resolve(undefined)
  return new Promise(resolve => {
    const choose = (id?: string) => {
      if (useAgentPastePicker.getState().picker?.choose !== choose) return
      useAgentPastePicker.setState({ picker: undefined })
      resolve(id)
    }
    useAgentPastePicker.setState({ picker: { prompt, targets, choose } })
  })
}
