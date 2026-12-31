/**
 * What each assistant tool is called on screen. People read what was checked, never the tool's
 * internal name; a tool that is not listed yet is shown as a plain "data check".
 */
const TOOL_LABELS: Record<string, { fa: string; en: string }> = {
  get_business_profile: { fa: 'شناخت کسب‌وکار', en: 'Business profile' },
  reconciliation_overview: { fa: 'مرور مغایرت‌ها', en: 'Reconciliation overview' },
  reconcile_stock_with_ledger: { fa: 'انبار در برابر دفتر', en: 'Stock against the ledger' },
  find_uninvoiced_receipts: { fa: 'رسیدهای بدون فاکتور', en: 'Receipts without an invoice' },
  find_cheque_payments_without_cheque: { fa: 'پرداخت‌های چکی بدون برگ چک', en: 'Cheque payments without a cheque' },
  review_purchase_matching: { fa: 'تطبیق سفارش، رسید و فاکتور', en: 'Order, receipt and invoice match' },
  find_duplicate_parties: { fa: 'طرف‌حساب‌های تکراری', en: 'Duplicate parties' },
  get_trial_balance: { fa: 'تراز آزمایشی', en: 'Trial balance' },
  analyze_customer_value: { fa: 'ارزش مشتریان', en: 'Customer value' },
  analyze_stock_abc: { fa: 'دسته‌بندی کالاها', en: 'Stock ABC analysis' },
  analyze_business: { fa: 'پرسش از داده‌ها', en: 'Ask your data' },
  preview_bank_reconciliation: { fa: 'تطبیق بانک', en: 'Bank reconciliation' },
  get_uploaded_workbook: { fa: 'فایل اکسل شما', en: 'Your Excel file' },
  search_parties: { fa: 'حساب طرف‌حساب‌ها', en: 'Party accounts' },
  search_products_and_stock: { fa: 'کالا و موجودی', en: 'Products and stock' },
  get_financial_snapshot: { fa: 'خلاصهٔ مالی', en: 'Financial summary' },
  query_invoices: { fa: 'فاکتورها', en: 'Invoices' },
  detect_anomalies: { fa: 'هشدارها', en: 'Alerts' },
  prepare_document_draft: { fa: 'تهیهٔ پیش‌نویس', en: 'Draft preparation' },
  save_business_memory: { fa: 'حافظهٔ کسب‌وکار', en: 'Business memory' },
  save_user_memory: { fa: 'حافظهٔ شخصی', en: 'Personal memory' },
  list_personal_memory: { fa: 'حافظهٔ شخصی', en: 'Personal memory' },
  simulate_check_bounce: { fa: 'اثر برگشت چک', en: 'Cheque bounce impact' },
  analyze_supplier_prices: { fa: 'قیمت‌های خرید', en: 'Purchase prices' },
  get_application_guide: { fa: 'راهنمای برنامه', en: 'App guide' },
  get_my_work: { fa: 'کارهای من', en: 'My work' },
};

export function assistantToolLabel(tool: string, lang: 'fa' | 'en' = 'fa'): string {
  const label = TOOL_LABELS[tool];
  if (label) return lang === 'en' ? label.en : label.fa;
  return lang === 'en' ? 'Data check' : 'بررسی داده‌ها';
}

/** The labels of the tools behind one answer, each once, in the order they ran. */
export function assistantToolLabels(tools: readonly string[] | undefined, lang: 'fa' | 'en' = 'fa'): string[] {
  return [...new Set((tools ?? []).map((tool) => assistantToolLabel(tool, lang)))];
}
