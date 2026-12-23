import { create } from 'zustand'

/**
 * OXE-563 · the folder the new-conversation screen will start in, as its project picker shows it: the one source the
 * status bar reads while that screen is open (it said "No project selected" beside a picked project). Null when no
 * new-conversation screen is open.
 */
interface NewConversationTargetState {
  rootPath: string | null
  setRootPath: (rootPath: string | null) => void
}

export const useNewConversationTarget = create<NewConversationTargetState>(set => ({
  rootPath: null,
  setRootPath: rootPath => set(state => state.rootPath === rootPath ? state : { rootPath })
}))
