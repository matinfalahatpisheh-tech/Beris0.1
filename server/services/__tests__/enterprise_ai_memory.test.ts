import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import {
  listAllAiUserMemoriesForRanking,
  rankAiUserMemories,
  saveAiUserMemory,
} from '../aiUserMemoryService.ts';

describe('AI memory ranking sees every memory', () => {
  it('recalls a memory older than the 50 most recent', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE ai_user_memories (
      id TEXT PRIMARY KEY, business_id TEXT NOT NULL, user_id TEXT NOT NULL, memory_type TEXT NOT NULL,
      title TEXT NOT NULL, content TEXT NOT NULL, source TEXT NOT NULL,
      created_at_iso TEXT NOT NULL, updated_at_iso TEXT NOT NULL);`);
    const owner = { businessId: 'b', userId: 'u' };
    for (let i = 0; i < 100; i++) {
      const title = i === 0 ? 'گزارش زعفران' : `یادداشت ${i}`;
      const content = i === 0 ? 'همیشه زعفران را جدا گزارش کن' : `قاعده کاری ${i}`;
      saveAiUserMemory(db, owner, { title, content, memoryType: 'workflow' }, new Date(2026, 0, 1, 0, i).toISOString());
    }
    const all = listAllAiUserMemoriesForRanking(db, owner);
    expect(all).toHaveLength(100);
    const ranked = rankAiUserMemories(all, 'زعفران');
    expect(ranked[0].title).toBe('گزارش زعفران');
  });
});
