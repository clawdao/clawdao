/**
 * services/memory/types — shared TabType used by MemoryTab subcomponents.
 *
 * Kept in a separate file so the tab-routing tabs/index can share with
 * each subtab without dragging the whole MemoryTab module graph.
 */

import type { MemoryType, MemoryScope } from '../../../../services/memory/types';

export type TabType = 'memories' | 'episodes' | 'scratchpad' | 'kb-links';

export type TypeFilter = MemoryType | 'all';
export type ScopeFilter = MemoryScope | 'all';
