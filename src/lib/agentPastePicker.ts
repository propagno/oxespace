import { create } from 'zustand'

export type PasteSource = 'reviewSource' | 'browserSource' | 'querySource'

export interface PasteTarget {
  paneId: string
  label: string
  path?: string
}

interface Picker {
  source: PasteSource
  prompt: string
  targets: PasteTarget[]
  choose: (id?: string) => void
}

export const useAgentPastePicker = create<{ picker?: Picker }>(() => ({}))

export function choosePasteTarget(prompt: string, targets: Picker['targets'], source: PasteSource = 'reviewSource'): Promise<string | undefined> {
  if (useAgentPastePicker.getState().picker) return Promise.resolve(undefined)
  return new Promise(resolve => {
    const choose = (id?: string) => {
      if (useAgentPastePicker.getState().picker?.choose !== choose) return
      useAgentPastePicker.setState({ picker: undefined })
      resolve(id)
    }
    useAgentPastePicker.setState({ picker: { prompt, targets, choose, source } })
  })
}
