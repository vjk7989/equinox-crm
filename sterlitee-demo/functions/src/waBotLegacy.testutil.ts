import { DEFAULT_WA_BOT, type BotNode, type WaBotSettings } from './waBotLib'

// The first-generation tree (in-chat visit and call booking, people-routed Relationship Manager): the engine still supports
// every kind in it, so the booking and routing tests keep running against it while the default tree books on the website.
const nodes: Record<string, BotNode> = {
  ...DEFAULT_WA_BOT.nodes,
  visit: { id: 'visit', kind: 'book_visit', title: 'Curated visit', text: 'Let us book your private site tour and model villa showcase.', booking: { label: 'Private site tour & model villa showcase', durationMin: 60, route: { mode: 'owner', people: [], role: '' } } },
  hierarchy: { ...DEFAULT_WA_BOT.nodes.hierarchy, children: ['advisor', 'rm', 'leaders'] },
  rm: { id: 'rm', kind: 'book_call', title: 'Relationship Manager', text: 'Let us book a call with our Relationship Manager.', booking: { label: 'Call with Relationship Manager', durationMin: 15, route: { mode: 'people', people: ['Admin'], role: '' } } },
  info: { ...DEFAULT_WA_BOT.nodes.info, title: 'More info' },
  root: { ...DEFAULT_WA_BOT.nodes.root, title: 'Main menu' },
}
export const LEGACY_WA_BOT: WaBotSettings = { ...DEFAULT_WA_BOT, nodes }
