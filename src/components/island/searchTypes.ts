import type { ShellPillarId } from '../../navigation/navigationRegistry.ts';

/** Record categories returned by the server-scoped `/api/search` endpoint. */
export type GlobalSearchCategory =
  | 'customers'
  | 'suppliers'
  | 'products'
  | 'invoices'
  | 'orders'
  | 'documents'
  | 'tasks'
  | 'payments'
  | 'checks'
  | 'employees'
  | 'activities';

export interface GlobalSearchResultItem {
  id: string;
  recordId: string;
  category: GlobalSearchCategory;
  categoryLabelFa: string;
  categoryLabelEn: string;
  title: string;
  subtitle: string;
  meta?: string;
  pillar: ShellPillarId;
  subTarget?: string;
}

export interface GlobalSearchResponse {
  query: string;
  total: number;
  truncated: boolean;
  countsByCategory: Partial<Record<GlobalSearchCategory, number>>;
  results: GlobalSearchResultItem[];
  groups: Array<{
    category: GlobalSearchCategory;
    labelFa: string;
    labelEn: string;
    count: number;
    items: GlobalSearchResultItem[];
  }>;
}

export type CommandIntent = 'idle' | 'search' | 'transaction' | 'policy';
