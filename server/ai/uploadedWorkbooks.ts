import type { DatabaseSync } from 'node:sqlite';
import { normalizePersianText, sanitizeUntrustedDocumentText } from '../../src/engine/persian.ts';

/**
 * The saved analysis of an Excel file, cut down to what the assistant needs to explain it.
 * Only the person who uploaded the file gets it, as on the screen where it was analysed.
 */
export function latestWorkbookForAssistant(db: DatabaseSync, owner: { businessId: string; userId: string }, fileName: string): unknown {
  const rows = db
    .prepare(
      `SELECT source_name, evidence_json, interpretation_json, created_at_iso FROM ai_workbook_analyses
       WHERE business_id = ? AND created_by_user_id = ? ORDER BY created_at_iso DESC LIMIT 20`
    )
    .all(owner.businessId, owner.userId) as Array<{ source_name: string; evidence_json: string; interpretation_json: string; created_at_iso: string }>;
  const wanted = normalizePersianText(fileName).toLowerCase();
  const row = (wanted && rows.find((item) => normalizePersianText(item.source_name).toLowerCase().includes(wanted))) || rows[0];
  if (!row) return { found: false, note: 'هنوز فایل اکسلی تحلیل نشده است. کاربر می‌تواند فایل را همین‌جا پیوست کند.' };

  const evidence = JSON.parse(row.evidence_json) as { sheetCount?: number; estimatedDataRows?: number };
  const found = JSON.parse(row.interpretation_json) as {
    summaryFa?: string;
    workbookPurpose?: string;
    sheets?: Array<{ sheetName?: string; businessRole?: string; rowMeaning?: string; columns?: Array<{ column?: string; canonicalField?: string }> }>;
    dataRisks?: Array<{ severity?: string; sheetName?: string; issue?: string; recommendedCheck?: string }>;
    recommendedNextSteps?: string[];
    warnings?: string[];
  };
  const text = (value: unknown, max: number) => sanitizeUntrustedDocumentText(String(value ?? '')).slice(0, max);
  return {
    found: true,
    fileName: text(row.source_name, 120),
    analysedAtIso: row.created_at_iso,
    sheetCount: evidence.sheetCount,
    estimatedDataRows: evidence.estimatedDataRows,
    summary: text(found.summaryFa, 600),
    purpose: text(found.workbookPurpose, 300),
    sheets: (found.sheets ?? []).slice(0, 15).map((sheet) => ({
      name: text(sheet.sheetName, 80),
      role: text(sheet.businessRole, 80),
      rowMeaning: text(sheet.rowMeaning, 120),
      columns: (sheet.columns ?? []).slice(0, 20).map((column) => `${text(column.column, 8)}: ${text(column.canonicalField, 60)}`),
    })),
    risks: (found.dataRisks ?? []).slice(0, 10).map((risk) => ({
      severity: risk.severity,
      sheet: text(risk.sheetName, 80),
      issue: text(risk.issue, 200),
      check: text(risk.recommendedCheck, 200),
    })),
    nextSteps: (found.recommendedNextSteps ?? []).slice(0, 6).map((step) => text(step, 200)),
    warnings: (found.warnings ?? []).slice(0, 6).map((warning) => text(warning, 200)),
  };
}
