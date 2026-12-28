import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import type { LifecycleActor } from '../invoiceLifecycleService.ts';
import {
  createWorkTaskTx,
  getWorkCenterInbox,
  listWorkTasks,
  transitionWorkTaskStatusTx,
} from '../workCenterService.ts';

function setup() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_1', 'Test', 'medical', 'Owner', '{}', 1, ?)`
  ).run(now);
  const insertUser = db.prepare(
    `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at)
     VALUES (?, 'biz_1', ?, ?, 'hash', ?, ?)`
  );
  insertUser.run('u_owner', 'Owner', '0912', 'owner', now);
  insertUser.run('u_wh', 'Warehouse', '0913', 'warehouse', now);
  insertUser.run('u_other', 'Other', '0914', 'warehouse', now);
  const shift = JSON.stringify({
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
    startTime: '00:00',
    endTime: '23:59',
    timezone: 'Asia/Tehran',
  });
  const insertPolicy = db.prepare(
    `INSERT INTO user_policies (
      user_id, business_id, full_name, role, active, shift_json, approval_limit_rial,
      allowed_warehouse_ids_json, allowed_customer_group_ids_json, can_override_after_hours,
      requires_second_approver_above_rial, updated_at
    ) VALUES (?, 'biz_1', ?, ?, 1, ?, 0, '[]', '[]', 0, NULL, ?)`
  );
  insertPolicy.run('u_owner', 'Owner', 'admin', shift, now);
  insertPolicy.run('u_wh', 'Warehouse', 'warehouse', shift, now);
  insertPolicy.run('u_other', 'Other', 'warehouse', shift, now);
  db.prepare(
    `INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json,
      auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
     VALUES ('pod_1', 'biz_1', 'پاد', '["u_owner","u_wh"]', '["task"]', 0, '[]', ?, ?)`
  ).run(now, now);
  const actor = (userId: string, name: string, role: LifecycleActor['role']): LifecycleActor => ({
    userId,
    businessId: 'biz_1',
    name,
    role,
  });
  return {
    db,
    owner: actor('u_owner', 'Owner', 'owner'),
    wh: actor('u_wh', 'Warehouse', 'warehouse'),
    other: actor('u_other', 'Other', 'warehouse'),
  };
}

function insertTask(db: DatabaseSync, id: string, updatedAt: string, creator: string, assignee: string | null) {
  db.prepare(
    `INSERT INTO work_tasks (
      id, business_id, title, description, creator_id, creator_name, assignee_id, assignee_name, pod_id,
      priority, sensitive, status, dependency_ids_json, attachment_refs_json, comments_json, history_json,
      created_at_iso, updated_at_iso
    ) VALUES (?, 'biz_1', ?, '', ?, 'x', ?, NULL, NULL, 'medium', 0, 'open', '[]', '[]', '[]', '[]', ?, ?)`
  ).run(id, `task ${id}`, creator, assignee, updatedAt, updatedAt);
}

describe('work tasks visibility and pod actions', () => {
  it('lists visible tasks even when more than 500 newer tasks are invisible', () => {
    const { db, wh } = setup();
    for (let i = 0; i < 520; i++) {
      insertTask(db, `t_new_${i}`, `2026-12-20T00:${String(i % 60).padStart(2, '0')}:00.000Z`, 'u_owner', 'u_other');
    }
    insertTask(db, 't_mine_old', '2026-01-01T00:00:00.000Z', 'u_owner', 'u_wh');
    const ids = listWorkTasks(db, wh).map((t) => t.id);
    expect(ids).toEqual(['t_mine_old']);
  });

  it('lets a pod member act on a pod task they can see', () => {
    const { db, owner, wh } = setup();
    const { task } = createWorkTaskTx(db, owner, { title: 'کار پاد', podId: 'pod_1' });
    expect(listWorkTasks(db, wh).some((t) => t.id === task.id)).toBe(true);
    const res = transitionWorkTaskStatusTx(db, wh, { taskId: task.id, nextStatus: 'accepted' });
    expect(res.task.status).toBe('accepted');
  });

  it('loads policy, users and pods once per inbox request', () => {
    const { db, owner } = setup();
    const counts = { policy: 0, users: 0, pods: 0 };
    const orig = db.prepare.bind(db);
    (db as unknown as { prepare: (sql: string) => unknown }).prepare = (sql: string) => {
      if (/FROM user_policies WHERE business_id = \? AND user_id = \?/.test(sql)) counts.policy++;
      if (/FROM users WHERE business_id = \?$/.test(sql.trim())) counts.users++;
      if (/FROM work_pods WHERE business_id = \?/.test(sql)) counts.pods++;
      return orig(sql);
    };
    const inbox = getWorkCenterInbox(db, owner);
    expect(inbox).toBeTruthy();
    expect(counts).toEqual({ policy: 1, users: 1, pods: 1 });
  });
});
