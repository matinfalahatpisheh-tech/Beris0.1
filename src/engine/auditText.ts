/**
 * Words for the activity log. The log is read by the owner, so it names roles and documents the way the
 * rest of the app does, never by their internal codes (Nielsen: match between system and the real world).
 */
import type { RoleId } from './osContracts.ts';
import type { DocKind, UserRole } from './types.ts';

/**
 * Three sets of codes name a role: the sign-in role, the role chosen for a person in Settings
 * (`admin`, `sales`, `medical_plugin`) and the level of a position in the organisation chart
 * (`support`, `quality`, `logistics`). The log is written with all three.
 */
const ROLE_FA: Record<UserRole | RoleId | 'support' | 'quality' | 'logistics', string> = {
  owner: 'مالک',
  admin: 'مدیر',
  accountant: 'حسابدار',
  salesperson: 'فروشنده',
  sales: 'فروشنده',
  warehouse: 'انباردار',
  buyer: 'مسئول خرید',
  hr: 'منابع انسانی',
  medical_plugin: 'تخصصی تجهیزات پزشکی',
  support: 'پشتیبانی',
  quality: 'کنترل کیفیت',
  logistics: 'لجستیک',
  restricted: 'دسترسی محدود',
};

const DOC_KIND_FA: Record<DocKind, string> = {
  invoice: 'فاکتور',
  quote: 'استعلام قیمت',
  proforma: 'پیش‌فاکتور',
  order: 'سفارش',
};

/** An unknown code is shown as it is: a strange word is better than a missing one. */
export function roleLabelFa(role: string): string {
  return ROLE_FA[role as keyof typeof ROLE_FA] ?? role;
}

export function docKindLabelFa(kind: string): string {
  return DOC_KIND_FA[kind as DocKind] ?? kind;
}

const ROLE_CODES = Object.keys(ROLE_FA).join('|');
const DOC_KIND_CODES = Object.keys(DOC_KIND_FA).join('|');
// Codes are replaced only right after the Persian words they were written with, so file names and
// document numbers that happen to contain the same letters stay untouched.
const ROLE_AFTER_WORD = new RegExp(`(نقش:?\\s+|سطح دسترسی\\s+)(${ROLE_CODES})(?![\\w.-])`, 'g');
const KIND_AFTER_WORD = new RegExp(`(پیش‌نویس\\s+)(${DOC_KIND_CODES})(?![\\w.-])`, 'g');

/** For rows already stored with internal codes; new rows are written in Persian in the first place. */
export function humanizeAuditText(text: string): string {
  return text
    .replace(ROLE_AFTER_WORD, (_, lead: string, code: string) => lead + roleLabelFa(code))
    .replace(KIND_AFTER_WORD, (_, lead: string, code: string) => lead + docKindLabelFa(code));
}
