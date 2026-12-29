import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { runMigrations } from '../../migrations.ts';
import { executeIdempotentMutation } from '../../services/transaction.ts';
import { resolveBusinessContext } from '../commandCenter/contextResolver.ts';
import { executeAiCommandMission, persistFailedExecutionMetric, planAiCommand } from '../commandCenter/commandEngine.ts';
import { detectCommandInjection, parseCommandDeterministic } from '../commandCenter/intentParser.ts';
import { ToolRegistry } from '../commandCenter/toolRegistry.ts';

const NOW = '2026-12-20T08:00:00.000Z';
const ALWAYS_SHIFT = JSON.stringify({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran' });
const OFFICE_SHIFT = JSON.stringify({ daysOfWeek: [0, 1, 2, 3, 4, 5], startTime: '08:00', endTime: '20:00', timezone: 'Asia/Tehran' });

const owner = { userId: 'u_owner', businessId: 'biz_1', name: 'مدیر', role: 'owner' as const };
const warehouse = { userId: 'u_wh', businessId: 'biz_1', name: 'انباردار', role: 'warehouse' as const };
const sales = { userId: 'u_sales', businessId: 'biz_1', name: 'فروشنده', role: 'salesperson' as const };

function setup() {
  const db = new DatabaseSync(':memory:');
  runMigrations(db);
  db.prepare(
    `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
     VALUES ('biz_1', 'تست', 'medical', 'مدیر', '{}', 1, ?)`
  ).run(NOW);
  const insertUser = db.prepare(
    `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES (?, 'biz_1', ?, ?, 'h', ?, ?)`
  );
  insertUser.run('u_owner', 'مدیر', '0912', 'owner', NOW);
  insertUser.run('u_wh', 'انباردار', '0913', 'warehouse', NOW);
  insertUser.run('u_sales', 'فروشنده', '0914', 'salesperson', NOW);
  const insertPolicy = db.prepare(
    `INSERT INTO user_policies (
      user_id, business_id, full_name, role, active, shift_json, approval_limit_rial,
      allowed_warehouse_ids_json, allowed_customer_group_ids_json, can_override_after_hours,
      requires_second_approver_above_rial, updated_at
    ) VALUES (?, 'biz_1', ?, ?, 1, ?, 0, '[]', '[]', ?, NULL, ?)`
  );
  insertPolicy.run('u_owner', 'مدیر', 'admin', ALWAYS_SHIFT, 1, NOW);
  insertPolicy.run('u_wh', 'انباردار', 'warehouse', OFFICE_SHIFT, 0, NOW);
  insertPolicy.run('u_sales', 'فروشنده', 'sales', OFFICE_SHIFT, 0, NOW);
  return db;
}

function addParty(db: DatabaseSync, id: string, name: string, type = 'customer', salesperson: string | null = null) {
  db.prepare(
    `INSERT INTO parties (id, business_id, name, type, phone, national_or_economic_id, credit_limit_rial, created_at, assigned_salesperson_id)
     VALUES (?, 'biz_1', ?, ?, '', '', 0, ?, ?)`
  ).run(id, name, type, NOW, salesperson);
}

function addWaitingMission(db: DatabaseSync, id: string, input: Record<string, unknown>) {
  const step = { stepId: 's1', operation: 'write', toolRef: 'submit_work_task', titleFa: 'ثبت', input, status: 'pending', riskLevel: 3, dependencies: [] };
  db.prepare(
    `INSERT INTO ai_missions (
      id, business_id, agent_name, mission_type, title, goal, initiated_by_user_id, initiated_by_name,
      authorized_scope_json, input_refs_json, planned_actions_json, executed_steps_json, status, requires_approval,
      output_refs_json, retry_count, ai_usage_json, command_plan_json, command_preview_json, command_state,
      started_at_iso, updated_at_iso
    ) VALUES (?, 'biz_1', 'x', 'command_create_task', 't', 'g', 'u_owner', 'مدیر', '{}', '[]', '[]', '[]',
      'waiting_approval', 1, '[]', 0, '{}', ?, ?, 'awaiting_approval', ?, ?)`
  ).run(id, JSON.stringify([step]), JSON.stringify({ draftPayload: input, editableFields: [] }), NOW, NOW);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('contextResolver shift gate', () => {
  // 2026-12-25 is a Friday; Tehran is UTC+3:30.
  const friday = new Date('2026-12-25T07:00:00.000Z');
  const saturdayMorning = new Date('2026-12-26T07:00:00.000Z'); // 10:30 Tehran
  const saturdayNight = new Date('2026-12-26T20:00:00.000Z'); // 23:30 Tehran

  it('blocks a non-privileged user outside the configured shift and allows inside it', () => {
    const db = setup();
    expect(resolveBusinessContext(db, warehouse, {}, { now: friday }).ctx.activeShift).toBe(false);
    expect(resolveBusinessContext(db, warehouse, {}, { now: saturdayNight }).ctx.activeShift).toBe(false);
    expect(resolveBusinessContext(db, warehouse, {}, { now: saturdayMorning }).ctx.activeShift).toBe(true);
  });

  it('keeps owner / after-hours override / no-shift users allowed', () => {
    const db = setup();
    expect(resolveBusinessContext(db, owner, {}, { now: friday }).ctx.activeShift).toBe(true);
    db.prepare("UPDATE user_policies SET can_override_after_hours = 1 WHERE user_id = 'u_wh'").run();
    expect(resolveBusinessContext(db, warehouse, {}, { now: friday }).ctx.activeShift).toBe(true);
    db.prepare("UPDATE user_policies SET can_override_after_hours = 0, shift_json = ? WHERE user_id = 'u_wh'").run(
      JSON.stringify({ daysOfWeek: [], startTime: '', endTime: '', timezone: 'Asia/Tehran' })
    );
    expect(resolveBusinessContext(db, warehouse, {}, { now: friday }).ctx.activeShift).toBe(true);
  });
});

describe('contextResolver party pre-selection', () => {
  it('can match a party beyond the 120-row summary cap when the command text names it', () => {
    const db = setup();
    for (let i = 0; i < 150; i++) addParty(db, `p_${i}`, `طرف ${String(i).padStart(3, '0')}`);
    addParty(db, 'p_target', 'یگانه تجارت');
    const text = 'فاکتورهای پرداخت نشده یگانه تجارت را نشان بده';

    const without = resolveBusinessContext(db, owner);
    expect(without.ctx.partiesSummary.length).toBe(120);
    expect(without.ctx.partiesSummary.some((p) => p.id === 'p_target')).toBe(false);

    const withText = resolveBusinessContext(db, owner, {}, { commandText: text });
    expect(withText.ctx.partiesSummary.some((p) => p.id === 'p_target')).toBe(true);
    expect(withText.ctx.partiesSummary.length).toBeLessThanOrEqual(180);
    const intent = parseCommandDeterministic(text, withText.ctx);
    expect(intent.entities.partyId).toBe('p_target');
  });

  it('applies the same role scoping to pre-selected parties and treats LIKE wildcards literally', () => {
    const db = setup();
    for (let i = 0; i < 130; i++) addParty(db, `p_${i}`, `طرف ${String(i).padStart(3, '0')}`);
    addParty(db, 'p_mine', 'یگانه الف', 'customer', 'u_sales');
    addParty(db, 'p_other', 'یگانه ب', 'customer', 'someone_else');
    const { ctx } = resolveBusinessContext(db, sales, {}, { commandText: 'یگانه را نشان بده', now: new Date('2026-12-26T07:00:00.000Z') });
    const ids = ctx.partiesSummary.map((p) => p.id);
    expect(ids).toContain('p_mine');
    expect(ids).not.toContain('p_other');
    const wild = resolveBusinessContext(db, owner, {}, { commandText: '%%% ___' });
    expect(wild.ctx.partiesSummary.length).toBe(120);
  });
});

describe('execute failure metric and status guard', () => {
  function route(db: DatabaseSync, missionId: string) {
    try {
      return executeIdempotentMutation(db, {
        businessId: 'biz_1',
        idempotencyKey: 'k1',
        method: 'POST',
        path: `/api/ai/command/missions/${missionId}/execute`,
        execute: () => ({ statusCode: 200, body: executeAiCommandMission(db, owner, { missionId, confirmed: true }) }),
      });
    } catch (err) {
      persistFailedExecutionMetric(db, err);
      throw err;
    }
  }
  const failCount = (db: DatabaseSync) =>
    (db.prepare("SELECT COUNT(*) AS c FROM ai_command_metrics WHERE event_type = 'fail'").get() as { c: number }).c;

  it('persists the failure metric after the transaction rolls back, and rethrows the original error', () => {
    const db = setup();
    addWaitingMission(db, 'msn_fail', {}); // empty title -> tool validation rejects
    let thrown: unknown;
    try {
      route(db, 'msn_fail');
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(failCount(db)).toBe(1);
    const row = db.prepare("SELECT status, approval_decision, error_code FROM ai_command_metrics WHERE event_type = 'fail'").get() as Record<string, string>;
    expect(row.approval_decision).toBe('approved');
    expect(row.error_code).toMatch(/^HTTP_/);
    expect((db.prepare("SELECT status FROM ai_missions WHERE id = 'msn_fail'").get() as { status: string }).status).toBe('waiting_approval');
  });

  it('rejects with 409 when the mission left waiting_approval while the tool ran', () => {
    const db = setup();
    addWaitingMission(db, 'msn_race', { title: 'x' });
    vi.spyOn(ToolRegistry.prototype, 'runTool').mockImplementation(() => {
      db.prepare("UPDATE ai_missions SET status = 'cancelled' WHERE id = 'msn_race'").run();
      return { summaryFa: 'ok', output: {}, verified: true, verificationNoteFa: 'ok' };
    });
    expect(() => route(db, 'msn_race')).toThrow(/هم‌زمان/);
    // Transaction rolled back: the cancellation made inside it is undone too, mission stays executable.
    expect((db.prepare("SELECT status FROM ai_missions WHERE id = 'msn_race'").get() as { status: string }).status).toBe('waiting_approval');
  });
});

describe('plan writes are atomic', () => {
  it('rolls back the mission when the metric insert fails', async () => {
    const db = setup();
    db.exec('DROP TABLE ai_command_metrics');
    await expect(planAiCommand(db, owner, { commandText: 'وظیفه پیگیری فاکتور را تا فردا بساز', providerMode: 'local' })).rejects.toThrow();
    expect((db.prepare('SELECT COUNT(*) AS c FROM ai_missions').get() as { c: number }).c).toBe(0);
  });
});

describe('intent parser', () => {
  it('still blocks SQL select/from and stays fast on long non-matching input', () => {
    expect(detectCommandInjection('SELECT * FROM users').blocked).toBe(true);
    expect(detectCommandInjection('select name, phone from parties').blocked).toBe(true);
    const start = Date.now();
    expect(detectCommandInjection('select ' + 'a '.repeat(20_000)).blocked).toBe(false);
    expect(Date.now() - start).toBeLessThan(500);
  });

  it('does not treat already-approved wording as a pending-approvals query', () => {
    const db = setup();
    const { ctx } = resolveBusinessContext(db, owner);
    expect(parseCommandDeterministic('تأییدهای منتظر من را نشان بده', ctx).searchSubKind).toBe('pending_approvals');
    expect(parseCommandDeterministic('لیست منتظر تایید', ctx).searchSubKind).toBe('pending_approvals');
    expect(parseCommandDeterministic('فاکتورهای تأیید شده را نشان بده', ctx).searchSubKind).not.toBe('pending_approvals');
  });

  it('reads low priority from the word «کم», not from words that contain it or from low stock', () => {
    const { ctx } = resolveBusinessContext(setup(), owner);
    const priority = (text: string) => parseCommandDeterministic(text, ctx).entities.priority;
    expect(priority('وظیفه کمک به انبار تا فردا بساز')).toBe('medium');
    expect(priority('وظیفه محاسبه کمیسیون فروش بساز')).toBe('medium');
    expect(priority('وظیفه سفارش کالاهای کم‌موجود بساز')).toBe('medium');
    expect(priority('وظیفه مرتب کردن بایگانی با اولویت کم بساز')).toBe('low');
    expect(priority('وظیفه کم‌اهمیت مرتب کردن بایگانی بساز')).toBe('low');
  });
});

