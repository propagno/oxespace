import { createContext, type ReactNode } from 'react'

/** Optional controls for the host of a conversation. Keep the shared title, tools and shortcuts. */
export const ConversationHeaderSlot = createContext<ReactNode>(null)
