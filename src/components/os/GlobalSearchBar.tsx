/**
 * The top search bar was replaced by the bottom island (src/components/island/BerisIsland.tsx);
 * its search logic lives in src/components/island/useScopedSearch.ts.
 * This module only re-exports the search types for existing importers.
 */
export type {
  CommandIntent,
  GlobalSearchCategory,
  GlobalSearchResultItem,
} from '../island/searchTypes.ts';
