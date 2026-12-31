import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  FileText,
  Landmark,
  LifeBuoy,
  PackageCheck,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  ShoppingCart,
  Truck,
  Wallet,
} from 'lucide-react';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { fetchApiJson, mutateApiJson } from '../../lib/apiClient.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { GlassCard, GlassSheet } from '../os/GlassPrimitives.tsx';
import { PagedItems } from '../os/ListPager.tsx';
import { DocumentCenterTab, type DocumentsOverview } from './DocumentCenterTab.tsx';
import { SalesLogisticsTab, type SalesLogisticsOverview } from './SalesLogisticsTab.tsx';
import { SupportReturnsTab, type SupportOverview } from './SupportReturnsTab.tsx';
import { TreasuryReconcileTab, type TreasuryOverview } from './TreasuryReconcileTab.tsx';
import { useAsyncAction } from './useAsyncAction.ts';
import { ConfirmAction } from '../os/ConfirmAction.tsx';

type EnterpriseTab =
  | 'sales'
  | 'procurement'
  | 'settlements'
  | 'treasury'
  | 'support'
  | 'documents'
  | 'organization';

interface ProcurementOverview {
  requisitions: Array<{
    id: string;
    number: string;
    requestedByName: string;
    status: string;
    estimatedTotalRial: number;
    lines: Array<{ productId: string; productName: string; qty: number; unitPriceRial: number }>;
    convertedPoId: string | null;
    createdAtIso: string;
  }>;
  orders: Array<{
    id: string;
    number: string;
    supplierId: string;
    supplierName: string;
    warehouseId: string;
    status: string;
    totalAmountRial: number;
    lines: Array<{ productId: string; productName: string; qty: number; unitPriceRial: number }>;
    createdAtIso: string;
  }>;
  grns: Array<{
    id: string;
    number: string;
    poId: string | null;
    supplierName: string;
    status: string;
    totalReceivedValueRial: number;
    uninvoiced?: boolean;
    receivedDateIso: string;
    lines: Array<{
      productId: string;
      productName: string;
      orderedQty: number;
      acceptedQty: number;
      quarantinedQty: number;
      damagedQty: number;
      unitCostRial: number;
    }>;
  }>;
  inspections: Array<{
    id: string;
    productName: string;
    quarantinedQty: number;
    acceptedQty: number;
    damagedQty: number;
    status: string;
    needsLot?: boolean;
  }>;
  matches: Array<{
    id: string;
    poId: string;
    grnId: string;
    invoiceId: string;
    status: string;
    summary: { poNumber?: string; grnNumber?: string; invoiceNumber?: string; discrepancyCount?: number; orderRemainingQty?: number };
    discrepancies: Array<{ kind?: string; detailFa: string; poVal?: number; grnVal?: number; invVal?: number }>;
  }>;
  receiptConflicts?: Array<{
    invoiceId: string;
    invoiceNumber: string;
    supplierName: string;
    grandTotalRial: number;
    receipts: Array<{ id: string; number: string }>;
  }>;
  permissions: { canApprove: boolean; canReceive: boolean; canMatch: boolean };
}

interface SettlementOverview {
  payments: Array<{
    id: string;
    direction: string;
    partyName: string;
    dateIso: string;
    method: string;
    totalAmountRial: number;
    allocatedAmountRial: number;
    unallocatedAmountRial: number;
    status: string;
    notes: string;
  }>;
  openInvoices: Array<{
    invoiceId: string;
    number: string;
    type: string;
    partyId: string;
    partyName: string;
    grandTotalRial: number;
    outstandingRial: number;
  }>;
  canReverse: boolean;
}

interface OrgOverview {
  departments: Array<{ id: string; name: string; code: string; active: boolean }>;
  positions: Array<{
    id: string;
    title: string;
    code: string;
    permissionRole: string;
    approvalLimitRial: number;
    active: boolean;
  }>;
  assignments: Array<{
    id: string;
    userId: string;
    userName: string;
    positionTitle: string;
    permissionRole: string;
    isPrimary: boolean;
    active: boolean;
    effectiveFromIso: string;
  }>;
  delegations: Array<{
    id: string;
    fromUserName: string;
    toUserName: string;
    scopeRole: string;
    endsAtIso: string;
    active: boolean;
  }>;
  canManage: boolean;
  isOwner: boolean;
}

interface EnterpriseOpsViewProps {
  workspace: WorkspaceSnapshot;
  authToken: string | null;
  isOffline?: boolean;
  pendingQueueCount?: number;
  onQueueOfflineMutation?: (mutation: {
    url: string;
    method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    expectedVersion?: number;
    idempotencyKey: string;
    description: string;
  }) => number;
  onRefreshWorkspace?: () => Promise<void>;
  onToast?: (msg: string) => void;
  initialTab?: EnterpriseTab;
}

export function EnterpriseOpsView({
  workspace,
  authToken,
  isOffline = false,
  pendingQueueCount = 0,
  onQueueOfflineMutation,
  onRefreshWorkspace,
  onToast,
  initialTab = 'procurement',
}: EnterpriseOpsViewProps) {
  const { lang, t } = useI18n();
  const isEn = lang === 'en';
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));

  const [tab, setTab] = useState<EnterpriseTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [salesData, setSalesData] = useState<SalesLogisticsOverview | null>(null);
  const [procurement, setProcurement] = useState<ProcurementOverview | null>(null);
  const [settlements, setSettlements] = useState<SettlementOverview | null>(null);
  const [treasury, setTreasury] = useState<TreasuryOverview | null>(null);
  const [support, setSupport] = useState<SupportOverview | null>(null);
  const [docsData, setDocsData] = useState<DocumentsOverview | null>(null);
  const [org, setOrg] = useState<OrgOverview | null>(null);

  // Quick PR form state
  const [prProductId, setPrProductId] = useState('');
  const [prQty, setPrQty] = useState('1');
  const [prPriceRial, setPrPriceRial] = useState('');
  const [grnPoId, setGrnPoId] = useState<string | null>(null);
  const [grnSubmitting, setGrnSubmitting] = useState(false);
  const [grnError, setGrnError] = useState<string | null>(null);
  const [grnLineValues, setGrnLineValues] = useState<Record<string, {
    acceptedQty: string;
    quarantinedQty: string;
    damagedQty: string;
    unitCostRial: string;
    lotNumber?: string;
    expiryDateIso?: string;
  }>>({});
  const [qcLots, setQcLots] = useState<Record<string, { lotNumber: string; expiryDateIso: string }>>({});
  const isTracked = (productId: string) => Boolean(workspace.products?.find((p) => p.id === productId)?.trackBatches);
  const [matchPoId, setMatchPoId] = useState('');
  const [matchGrnId, setMatchGrnId] = useState('');
  const [matchInvoiceId, setMatchInvoiceId] = useState('');
  const [matchSubmitting, setMatchSubmitting] = useState(false);
  const [matchError, setMatchError] = useState<string | null>(null);

  // Quick Mixed Settlement form state
  const [stDirection, setStDirection] = useState<'receive' | 'pay'>('receive');
  const [stPartyId, setStPartyId] = useState('');
  const [stCashRial, setStCashRial] = useState('');
  const [stBankRial, setStBankRial] = useState('');
  const [stInvoiceId, setStInvoiceId] = useState('');

  // Quick Dept / Position / Assignment state
  const [deptName, setDeptName] = useState('');
  const [deptCode, setDeptCode] = useState('');
  const [posTitle, setPosTitle] = useState('');
  const [posCode, setPosCode] = useState('');
  const [posRole, setPosRole] = useState('buyer');
  const [assignUserId, setAssignUserId] = useState('');
  const [assignPosId, setAssignPosId] = useState('');

  // Only the newest load may write state: starting a load aborts the previous one, so a slow
  // older response (for example the tab the user just left) can never overwrite newer data.
  const loadControllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => loadControllerRef.current?.abort(), []);

  const loadTabData = useCallback(
    async (target: EnterpriseTab) => {
      loadControllerRef.current?.abort();
      const controller = new AbortController();
      loadControllerRef.current = controller;
      const { signal } = controller;
      setLoading(true);
      setErrorMsg(null);
      try {
        if (target === 'sales') {
          const data = await fetchApiJson<SalesLogisticsOverview>({
            url: '/api/enterprise/sales-logistics',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setSalesData(data);
        } else if (target === 'procurement') {
          const data = await fetchApiJson<ProcurementOverview>({
            url: '/api/enterprise/procurement',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setProcurement(data);
        } else if (target === 'settlements') {
          const data = await fetchApiJson<SettlementOverview>({
            url: '/api/enterprise/settlements',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setSettlements(data);
        } else if (target === 'treasury') {
          const data = await fetchApiJson<TreasuryOverview>({
            url: '/api/enterprise/treasury',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setTreasury(data);
        } else if (target === 'support') {
          const data = await fetchApiJson<SupportOverview>({
            url: '/api/enterprise/support',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setSupport(data);
        } else if (target === 'documents') {
          const data = await fetchApiJson<DocumentsOverview>({
            url: '/api/enterprise/documents',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setDocsData(data);
        } else {
          const data = await fetchApiJson<OrgOverview>({
            url: '/api/enterprise/org',
            token: authToken,
            signal,
          });
          if (signal.aborted) return;
          setOrg(data);
        }
      } catch (err) {
        if (signal.aborted) return;
        setErrorMsg(err instanceof Error ? err.message : t('خطا در دریافت اطلاعات.', 'Failed to load data.'));
      } finally {
        if (loadControllerRef.current === controller) setLoading(false);
      }
    },
    [authToken, t]
  );

  useEffect(() => {
    if (isOffline) {
      setLoading(false);
      return;
    }
    void loadTabData(tab);
  }, [tab, loadTabData, isOffline]);

  // Live: when the business's change mark moves (a colleague recorded something), this tab's lists
  // are read again. What is on screen stays in place while they load.
  const changeMark = workspace.changeMark;
  const seenChangeMarkRef = useRef(changeMark);
  useEffect(() => {
    if (seenChangeMarkRef.current === changeMark) return;
    seenChangeMarkRef.current = changeMark;
    if (!isOffline) void loadTabData(tab);
  }, [changeMark, isOffline, loadTabData, tab]);

  const previousQueueCountRef = useRef(pendingQueueCount);
  useEffect(() => {
    const queueWasDrained = pendingQueueCount < previousQueueCountRef.current;
    previousQueueCountRef.current = pendingQueueCount;
    if (queueWasDrained && !isOffline) {
      void loadTabData(tab);
    }
  }, [pendingQueueCount, isOffline, tab, loadTabData]);

  const { run: runAction, isBusy } = useAsyncAction();

  // `skipWorkspaceRefresh` is for staging-only steps that change no workspace data.
  const notifyOk = async (msg: string, reloadTab: EnterpriseTab, opts?: { skipWorkspaceRefresh?: boolean }) => {
    setSuccessMsg(msg);
    setErrorMsg(null);
    onToast?.(msg);
    await Promise.all([
      loadTabData(reloadTab),
      opts?.skipWorkspaceRefresh ? undefined : onRefreshWorkspace?.(),
    ]);
  };

  const handleCreatePr = async () => {
    const product = workspace.products.find((p) => p.id === prProductId) ?? workspace.products[0];
    if (!product) {
      setErrorMsg(t('ابتدا حداقل یک کالا تعریف کنید.', 'Create at least one product first.'));
      return;
    }
    const qty = Math.max(1, Math.trunc(Number(prQty) || 1));
    const unitPriceRial = prPriceRial ? Math.max(0, Math.trunc(Number(prPriceRial))) : product.costPriceRial;
    try {
      await runAction('pr:create', async (idempotencyKey) => {
        await mutateApiJson({
          url: '/api/enterprise/procurement/requisitions',
          method: 'POST',
          token: authToken,
          idempotencyKey,
          body: { lines: [{ productId: product.id, qty, unitPriceRial }] },
        });
        setPrQty('1');
        setPrPriceRial('');
        await notifyOk(t('درخواست خرید (PR) ثبت شد ✓', 'Purchase requisition created ✓'), 'procurement');
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('خطا در ثبت درخواست خرید.', 'Failed to create PR.'));
    }
  };

  const selectedGrnOrder = procurement?.orders.find((order) => order.id === grnPoId) ?? null;
  // A receipt still waiting for its invoice asks for work, so it comes before the settled ones.
  const receiptsToInvoiceFirst = useMemo(
    () => [...(procurement?.grns ?? [])].sort((a, b) => Number(Boolean(b.uninvoiced)) - Number(Boolean(a.uninvoiced))),
    [procurement?.grns]
  );
  const pendingInspections = useMemo(
    () => (procurement?.inspections ?? []).filter((qc) => qc.status === 'pending'),
    [procurement?.inspections]
  );
  // One pass over all GRNs: received qty (accepted + quarantined + damaged) per `poId:productId`.
  const receivedQtyByPoProduct = useMemo(() => {
    const totals = new Map<string, number>();
    for (const grn of procurement?.grns ?? []) {
      if (!grn.poId) continue;
      for (const line of grn.lines ?? []) {
        const key = `${grn.poId}:${line.productId}`;
        totals.set(key, (totals.get(key) ?? 0) + line.acceptedQty + line.quarantinedQty + line.damagedQty);
      }
    }
    return totals;
  }, [procurement?.grns]);
  const getPreviouslyReceivedQty = (poId: string, productId: string): number =>
    receivedQtyByPoProduct.get(`${poId}:${productId}`) ?? 0;

  const openGoodsReceipt = (po: ProcurementOverview['orders'][number]) => {
    setGrnPoId(po.id);
    setGrnError(null);
    setGrnLineValues(Object.fromEntries(po.lines.map((line) => {
      const remainingQty = Math.max(0, line.qty - getPreviouslyReceivedQty(po.id, line.productId));
      return [line.productId, {
        acceptedQty: String(remainingQty),
        quarantinedQty: '0',
        damagedQty: '0',
        unitCostRial: String(line.unitPriceRial),
      }];
    })));
  };

  const handlePostGoodsReceipt = async () => {
    if (!selectedGrnOrder || !procurement?.permissions.canReceive) return;
    const lines = selectedGrnOrder.lines.map((line) => {
      const values = grnLineValues[line.productId] ?? {
        acceptedQty: '0',
        quarantinedQty: '0',
        damagedQty: '0',
        unitCostRial: String(line.unitPriceRial),
      };
      return {
        productId: line.productId,
        acceptedQty: Number(values.acceptedQty),
        quarantinedQty: Number(values.quarantinedQty),
        damagedQty: Number(values.damagedQty),
        unitCostRial: Number(values.unitCostRial),
        ...(isTracked(line.productId)
          ? { lotNumber: values.lotNumber?.trim() ?? '', expiryDateIso: values.expiryDateIso ?? '' }
          : {}),
      };
    });
    const invalidLine = lines.find((line) => {
      const remaining = Math.max(0,
        (selectedGrnOrder.lines.find((item) => item.productId === line.productId)?.qty ?? 0) -
        getPreviouslyReceivedQty(selectedGrnOrder.id, line.productId)
      );
      const physicalQty = line.acceptedQty + line.quarantinedQty + line.damagedQty;
      return !Number.isSafeInteger(line.acceptedQty) || line.acceptedQty < 0 ||
        !Number.isSafeInteger(line.quarantinedQty) || line.quarantinedQty < 0 ||
        !Number.isSafeInteger(line.damagedQty) || line.damagedQty < 0 ||
        !Number.isSafeInteger(line.unitCostRial) || line.unitCostRial < 0 ||
        !Number.isSafeInteger(physicalQty) || physicalQty > remaining;
    });
    if (invalidLine) {
      setGrnError(t('مقادیر باید عدد صحیح و نامنفی باشند و از مانده سفارش بیشتر نشوند.', 'Enter whole non-negative quantities within the remaining order quantity.'));
      return;
    }
    const receivedLines = lines.filter((line) =>
      line.acceptedQty + line.quarantinedQty + line.damagedQty > 0
    );
    if (receivedLines.length === 0) {
      setGrnError(t('مقدار دریافتی حداقل یک کالا را وارد کنید.', 'Enter a received quantity for at least one product.'));
      return;
    }

    if (receivedLines.some((line) => 'lotNumber' in line && line.acceptedQty + line.quarantinedQty > 0 && (!line.lotNumber || !line.expiryDateIso))) {
      setGrnError(t('شماره لات و تاریخ انقضای کالاهای بچ‌دار را وارد کنید.', 'Enter the lot number and expiry date of batch-tracked goods.'));
      return;
    }

    setGrnSubmitting(true);
    setGrnError(null);
    try {
      const url = '/api/enterprise/procurement/grns';
      const method = 'POST' as const;
      const body = {
        poId: selectedGrnOrder.id,
        supplierId: selectedGrnOrder.supplierId,
        warehouseId: selectedGrnOrder.warehouseId,
        lines: receivedLines,
      };
      const queueReceipt = (idempotencyKey: string) => {
        if (!onQueueOfflineMutation) return false;
        const remaining = onQueueOfflineMutation({
          url,
          method,
          idempotencyKey,
          body,
          description: `ثبت رسید کالا برای سفارش ${selectedGrnOrder.number}`,
        });
        const queuedMessage = t(
          `رسید کالا برای سفارش ${selectedGrnOrder.number} در صف آفلاین ذخیره شد. موجودی تا همگام‌سازی تغییر نمی‌کند. (${fmtNum(remaining)} عملیات در صف)`,
          `Goods receipt for ${selectedGrnOrder.number} is queued offline. Stock remains unchanged until sync. (${remaining} queued operations)`
        );
        setGrnPoId(null);
        setSuccessMsg(queuedMessage);
        setErrorMsg(null);
        onToast?.(queuedMessage);
        return true;
      };

      const browserOffline = typeof navigator !== 'undefined' && !navigator.onLine;
      // The same receipt sent again after a lost connection keeps its key; a corrected one gets a new key.
      const outcome = await runAction(`grn:${JSON.stringify(body)}`, async (idempotencyKey) => {
        if (isOffline || browserOffline) {
          if (!queueReceipt(idempotencyKey)) {
            throw new Error(t('صف آفلاین در دسترس نیست؛ رسید ثبت نشد.', 'Offline queue is unavailable; the receipt was not submitted.'));
          }
          return 'queued' as const;
        }
        try {
          await mutateApiJson({ url, method, token: authToken, idempotencyKey, body });
          return 'posted' as const;
        } catch (requestError) {
          const connectionDropped = typeof navigator !== 'undefined' && !navigator.onLine;
          if (connectionDropped && queueReceipt(idempotencyKey)) return 'queued' as const;
          throw requestError;
        }
      });
      if (outcome !== 'posted') return;

      setGrnPoId(null);
      await notifyOk(
        t('رسید کالا ثبت شد؛ موجودی سالم به‌روزرسانی شد و اقلام قرنطینه در انتظار کنترل کیفیت هستند.', 'Goods receipt posted. Accepted stock was updated and quarantined items await quality review.'),
        'procurement'
      );    } catch (err) {
      setGrnError(err instanceof Error ? err.message : t('ثبت رسید کالا ناموفق بود.', 'Goods receipt could not be posted.'));
    } finally {
      setGrnSubmitting(false);
    }
  };

  const selectedMatchOrder = procurement?.orders.find((order) => order.id === matchPoId) ?? null;
  const availableMatchGrns = (procurement?.grns ?? []).filter(
    (grn) => grn.poId === matchPoId && grn.status !== 'qc_pending'
  );
  const availableMatchInvoices = (Array.isArray(workspace.invoices) ? workspace.invoices : []).filter(
    (invoice) =>
      invoice.type === 'purchase' &&
      invoice.status !== 'reversed' &&
      Boolean(selectedMatchOrder) &&
      invoice.partyId === selectedMatchOrder?.supplierId
  );
  const alreadyMatchedInvoiceIds = new Set((procurement?.matches ?? []).filter((match) => match.status === 'matched').map((match) => match.invoiceId));

  const handleRunThreeWayMatch = async () => {
    if (!procurement?.permissions.canMatch) return;
    const order = procurement.orders.find((item) => item.id === matchPoId);
    const grn = procurement.grns.find((item) => item.id === matchGrnId && item.poId === matchPoId);
    const invoice = workspace.invoices?.find((item) => item.id === matchInvoiceId);
    if (!order || !grn || !invoice || invoice.type !== 'purchase' ||
        invoice.status === 'reversed' || invoice.partyId !== order.supplierId) {
      setMatchError(t(
        'ترکیب سفارش، رسید و فاکتور معتبر نیست. تأمین‌کننده هر سه سند باید یکسان باشد.',
        'The selected PO, GRN and invoice are not a valid combination. All three documents must belong to the same supplier.'
      ));
      return;
    }
    if (grn.status === 'qc_pending') {
      setMatchError(t('ابتدا کنترل کیفیت تمام اقلام رسید را تعیین تکلیف کنید.', 'Resolve all quality inspections before matching.'));
      return;
    }
    setMatchSubmitting(true);
    setMatchError(null);
    try {
      const body = { poId: order.id, grnId: grn.id, invoiceId: invoice.id, toleranceBps: 100 };
      const result = await runAction(`match:${JSON.stringify(body)}`, (idempotencyKey) =>
        mutateApiJson<{ status: string; discrepancies: Array<{ detailFa: string }> }>({
          url: '/api/enterprise/procurement/three-way-match',
          method: 'POST',
          token: authToken,
          idempotencyKey,
          body,
        })
      );
      if (!result) return;
      await notifyOk(
        result.status === 'matched'
          ? t('سه سند مطابق هستند. کنترل سه‌طرفه ثبت شد.', 'All three documents match. Control record saved.')
          : t(
              `تطبیق انجام شد، اما ${result.discrepancies.length} مغایرت پیدا شد. جزئیات در گزارش پایین ثبت شده است.`,
              `Match completed with ${result.discrepancies.length} discrepancies. See the report below.`
            ),
        'procurement'
      );
      setMatchInvoiceId('');
    } catch (err) {
      setMatchError(err instanceof Error ? err.message : t('اجرای تطبیق سه‌طرفه ناموفق بود.', 'Three-way match failed.'));
    } finally {
      setMatchSubmitting(false);
    }
  };

  // The server only accepts an allocation to an invoice of the payment's party whose type
  // matches the direction (receive: sale / purchase_return, pay: purchase / sale_return).
  const settlementPartyId = stPartyId || workspace.parties[0]?.id || '';
  const allocatableInvoices = (settlements?.openInvoices ?? []).filter(
    (inv) =>
      inv.partyId === settlementPartyId &&
      (stDirection === 'receive'
        ? inv.type === 'sale' || inv.type === 'purchase_return'
        : inv.type === 'purchase' || inv.type === 'sale_return')
  );

  const handleCreateMixedSettlement = async () => {
    const partyId = stPartyId || workspace.parties[0]?.id;
    if (!partyId) {
      setErrorMsg(t('طرف‌حساب را انتخاب کنید.', 'Select a party.'));
      return;
    }
    const instruments: Array<{ kind: 'cash' | 'bank_transfer'; amountRial: number }> = [];
    const cash = Math.max(0, Math.trunc(Number(stCashRial) || 0));
    const bank = Math.max(0, Math.trunc(Number(stBankRial) || 0));
    if (cash > 0) instruments.push({ kind: 'cash', amountRial: cash });
    if (bank > 0) instruments.push({ kind: 'bank_transfer', amountRial: bank });
    if (instruments.length === 0) {
      setErrorMsg(t('حداقل مبلغ نقد یا بانکی باید بزرگ‌تر از صفر باشد.', 'Enter cash or bank amount > 0.'));
      return;
    }
    const total = cash + bank;
    const inv = allocatableInvoices.find((i) => i.invoiceId === stInvoiceId);
    const allocations = inv
      ? [{ invoiceId: inv.invoiceId, amountRial: Math.min(total, inv.outstandingRial) }]
      : [];

    try {
      await runAction('settlement:create', async (idempotencyKey) => {
        await mutateApiJson({
          url: '/api/enterprise/settlements',
          method: 'POST',
          token: authToken,
          idempotencyKey,
          body: { direction: stDirection, partyId, instruments, allocations },
        });
        setStCashRial('');
        setStBankRial('');
        setStInvoiceId('');
        await notifyOk(t('سند تسویه و تخصیص فاکتور ثبت شد ✓', 'Settlement & allocation posted ✓'), 'settlements');
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('خطا در ثبت تسویه.', 'Failed to post settlement.'));
    }
  };

  const tabs: Array<{ id: EnterpriseTab; label: string; icon: typeof Scale }> = [
    { id: 'sales', label: t('فروش، رزرو و ارسال', 'Sales & Logistics'), icon: Truck },
    { id: 'procurement', label: t('تدارکات و کنترل ۳طرفه', 'Procurement & 3-Way Match'), icon: ShoppingCart },
    { id: 'settlements', label: t('تسویه ترکیبی و تخصیص', 'Mixed Settlements'), icon: Wallet },
    { id: 'treasury', label: t('خزانه‌داری و تطبیق بانکی', 'Treasury & Match'), icon: Landmark },
    { id: 'support', label: t('پشتیبانی و مرجوعی', 'Support & Returns'), icon: LifeBuoy },
    { id: 'documents', label: t('مرکز اسناد', 'Document Center'), icon: FileText },
    { id: 'organization', label: t('ساختار سازمانی و سمت‌ها', 'Org & Positions'), icon: Building2 },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-[var(--text-primary)]">
            {t('مرکز کنترل عملیات و حاکمیت سازمانی', 'Enterprise Operations & Governance Center')}
          </h2>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            {t(
              'فروش و ارسال با رزرو موجودی، تدارکات سه‌طرفه، تسویه ترکیبی، تطبیق بانکی چندسیگناله، پشتیبانی و مرجوعی قرنطینه، مرکز اسناد نسخه‌بندی‌شده و ساختار چندسمتی',
              'Sales & reservations, 3-way procurement, mixed settlements, multi-signal treasury matching, support & quarantine returns, versioned docs, and org governance.'
            )}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadTabData(tab)}
          className="min-h-[38px] px-3.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{t('بروزرسانی', 'Refresh')}</span>
        </button>
      </div>

      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)]/60 w-fit">
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                setSuccessMsg(null);
                setTab(item.id);
              }}
              className={`min-h-[36px] px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                active
                  ? 'bg-[var(--brand-primary)] text-white'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {errorMsg && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--status-danger)]/40 bg-[var(--status-danger)]/10 text-[var(--status-danger)] px-3.5 py-2.5 text-xs flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {successMsg && (
        <div className="rounded-xl border border-[var(--status-success)]/35 bg-[var(--status-success)]/10 text-[var(--status-success)] px-3.5 py-2 text-xs font-medium inline-flex items-center gap-1.5 w-full">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{successMsg}</span>
        </div>
      )}

      {/* TAB 0: SALES, RESERVATION & LOGISTICS */}
      {tab === 'sales' && (
        <SalesLogisticsTab
          data={salesData}
          workspace={workspace}
          authToken={authToken}
          onSuccess={(msg) => notifyOk(msg, 'sales')}
          onError={(msg) => setErrorMsg(msg)}
        />
      )}

      {/* TAB 1: PROCUREMENT */}
      {tab === 'procurement' && (
        <div className="space-y-4">
          <GlassCard as="section" className="space-y-3">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              {t('ثبت درخواست خرید جدید (PR)', 'New Purchase Requisition (PR)')}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <select
                value={prProductId}
                onChange={(e) => setPrProductId(e.target.value)}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
              >
                {workspace.products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={1}
                value={prQty}
                onChange={(e) => setPrQty(e.target.value)}
                placeholder={t('تعداد', 'Qty')}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs tabular-nums"
              />
              <input
                type="number"
                min={0}
                value={prPriceRial}
                onChange={(e) => setPrPriceRial(e.target.value)}
                placeholder={t('قیمت واحد برآوردی (ریال)', 'Est. unit price (Rial)')}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs tabular-nums"
              />
              <button
                type="button"
                disabled={isBusy('pr:create')}
                onClick={() => void handleCreatePr()}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {t('ثبت درخواست خرید', 'Submit PR')}
              </button>
            </div>
          </GlassCard>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <GlassCard as="section" className="space-y-2.5">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <Scale className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>
                  {t('درخواست‌ها و سفارش‌های خرید', 'Requisitions & Purchase Orders')} ({fmtNum(procurement?.requisitions.length ?? 0)} / {fmtNum(procurement?.orders.length ?? 0)})
                </span>
              </h3>
              {(procurement?.requisitions.length ?? 0) === 0 && (procurement?.orders.length ?? 0) === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  {t('هنوز درخواست یا سفارش خریدی ثبت نشده است.', 'No requisitions or orders recorded yet.')}
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] text-xs">
                  <PagedItems items={procurement?.requisitions ?? []} pageSize={5}>{(pr) => (
                    <div key={pr.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-bold">{pr.number}</span>
                        <span className="text-[var(--text-secondary)]"> · {pr.requestedByName} · {formatToman(pr.estimatedTotalRial)}</span>
                        <div className="text-[12px] text-[var(--text-secondary)]">{pr.status}</div>
                      </div>
                      {procurement?.permissions.canApprove && pr.status === 'pending_approval' && (
                        <button
                          type="button"
                          disabled={isBusy(`pr:approve:${pr.id}`)}
                          onClick={async () => {
                            try {
                              await runAction(`pr:approve:${pr.id}`, async (idempotencyKey) => {
                                await mutateApiJson({
                                  url: `/api/enterprise/procurement/requisitions/${pr.id}/decision`,
                                  method: 'POST',
                                  token: authToken,
                                  idempotencyKey,
                                  body: { decision: 'approve' },
                                });
                                await notifyOk(t(`درخواست ${pr.number} تأیید شد ✓`, `${pr.number} approved ✓`), 'procurement');
                              });
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : t('خطا در تأیید.', 'Approve failed.'));
                            }
                          }}
                          className="min-h-[30px] px-2.5 rounded-lg bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {t('تأیید', 'Approve')}
                        </button>
                      )}
                    </div>
                  )}</PagedItems>
                  <PagedItems items={procurement?.orders ?? []} pageSize={5}>{(po) => (
                    <div key={po.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="font-bold">{po.number}</span>
                        <span className="text-[var(--text-secondary)]"> · {po.supplierName} · {formatToman(po.totalAmountRial)}</span>
                        <div className="text-[12px] text-[var(--text-secondary)]">
                          {po.status} · {t('بدون افزایش موجودی قبل از GRN', 'No stock impact until GRN')}
                        </div>
                      </div>
                      {procurement?.permissions.canReceive && !['cancelled', 'received'].includes(po.status) && (
                        <button
                          type="button"
                          onClick={() => openGoodsReceipt(po)}
                          className="min-h-[32px] px-3 rounded-lg bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] text-[12px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <PackageCheck className="w-3.5 h-3.5" />
                          {t('ثبت رسید', 'Receive')}
                        </button>
                      )}
                    </div>
                  )}</PagedItems>
                </div>
              )}
            </GlassCard>

            <GlassCard as="section" className="space-y-2.5">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <PackageCheck className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>
                  {t('رسید کالا (GRN)، کنترل کیفیت و تطبیق ۳طرفه', 'GRNs, Quality Control & 3-Way Match')}
                </span>
              </h3>
              {procurement?.permissions.canMatch && (
                <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
                  <div>
                    <div className="text-xs font-semibold">{t('کنترل سه‌طرفه سفارش، رسید و فاکتور', 'PO · GRN · Supplier invoice control')}</div>
                    <p className="text-[12px] mt-1 text-[var(--text-secondary)]">
                      {t('فقط اسناد یک تأمین‌کننده قابل انتخاب هستند. تلورانس پیش‌فرض اختلاف قیمت ۱٪ است.', 'Only documents from the same supplier can be selected. Default price tolerance is 1%.')}
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <label className="space-y-1 text-[12px] text-[var(--text-secondary)]">
                      <span>{t('سفارش خرید (PO)', 'Purchase order (PO)')}</span>
                      <select
                        aria-label="سفارش خرید برای تطبیق"
                        value={matchPoId}
                        onChange={(event) => {
                          setMatchPoId(event.target.value);
                          setMatchGrnId('');
                          setMatchInvoiceId('');
                          setMatchError(null);
                        }}
                        className="w-full min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-2.5 text-xs"
                      >
                        <option value="">{t('انتخاب سفارش…', 'Select order…')}</option>
                        {procurement.orders.filter((order) => order.status !== 'cancelled').map((order) => (
                          <option key={order.id} value={order.id}>{order.number} · {order.supplierName}</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-[12px] text-[var(--text-secondary)]">
                      <span>{t('رسید کالا (GRN)', 'Goods receipt (GRN)')}</span>
                      <select
                        aria-label="رسید کالا برای تطبیق"
                        value={matchGrnId}
                        onChange={(event) => setMatchGrnId(event.target.value)}
                        disabled={!selectedMatchOrder}
                        className="w-full min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-2.5 text-xs disabled:opacity-50"
                      >
                        <option value="">{t('انتخاب رسید تأییدشده…', 'Select cleared receipt…')}</option>
                        {availableMatchGrns.map((grn) => (
                          <option key={grn.id} value={grn.id}>{grn.number} · {formatToman(grn.totalReceivedValueRial)}</option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1 text-[12px] text-[var(--text-secondary)]">
                      <span>{t('فاکتور تأمین‌کننده', 'Supplier invoice')}</span>
                      <select
                        aria-label="فاکتور تأمین‌کننده برای تطبیق"
                        value={matchInvoiceId}
                        onChange={(event) => setMatchInvoiceId(event.target.value)}
                        disabled={!selectedMatchOrder}
                        className="w-full min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-2.5 text-xs disabled:opacity-50"
                      >
                        <option value="">{t('انتخاب فاکتور خرید…', 'Select purchase invoice…')}</option>
                        {availableMatchInvoices.map((invoice) => (
                          <option key={invoice.id} value={invoice.id}>
                            {invoice.number} · {invoice.status === 'draft' ? t('پیش‌نویس', 'Draft') : t('تأییدشده', 'Confirmed')} · {formatToman(invoice.grandTotalRial)}
                            {alreadyMatchedInvoiceIds.has(invoice.id) ? ` · ${t('تطبیق‌شده، بررسی مجدد', 'Matched, recheck')}` : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {selectedMatchOrder && availableMatchInvoices.length === 0 && (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      {t('برای این تأمین‌کننده هنوز فاکتور خرید قابل تطبیقی در فضای کاری وجود ندارد.', 'No eligible supplier invoice is available for this supplier.')}
                    </p>
                  )}
                  {selectedMatchOrder && availableMatchGrns.length === 0 && (
                    <p className="text-[12px] text-[var(--text-secondary)]">
                      {t('رسیدِ قابل تطبیقی برای این سفارش وجود ندارد؛ رسیدهای دارای کنترل کیفیت باز تا تعیین تکلیف قابل انتخاب نیستند.', 'No eligible receipt is available. Receipts with pending quality checks cannot be selected.')}
                    </p>
                  )}
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <span className="text-[12px] text-[var(--text-secondary)]">
                      {t('مقایسه خودکار تعداد فیزیکی دریافت، تعداد فاکتور و قیمت واحد با تلورانس ۱٪', 'Compares physical received quantity, invoiced quantity and unit prices with 1% tolerance')}
                    </span>
                    <button
                      type="button"
                      disabled={matchSubmitting || !matchPoId || !matchGrnId || !matchInvoiceId}
                      onClick={() => void handleRunThreeWayMatch()}
                      className="min-h-[38px] px-4 rounded-lg bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold disabled:opacity-45 inline-flex items-center justify-center gap-2"
                    >
                      <Scale className="w-3.5 h-3.5" />
                      {matchSubmitting ? t('در حال تطبیق…', 'Matching…') : t('اجرای تطبیق سه‌طرفه', 'Run three-way match')}
                    </button>
                  </div>
                  {matchError && (
                    <p role="alert" className="rounded-lg border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 p-2.5 text-[12px] text-[var(--status-danger)]">
                      {matchError}
                    </p>
                  )}
                </div>
              )}
              {(procurement?.grns.length ?? 0) === 0 && (procurement?.inspections.length ?? 0) === 0 && (procurement?.matches.length ?? 0) === 0 ? (
                <p className="text-xs text-[var(--text-secondary)]">
                  {t('رسید کالا یا تطبیق سه‌طرفه‌ای هنوز ثبت نشده است.', 'No GRNs, QC records, or 3-way matches yet.')}
                </p>
              ) : (
                <div className="divide-y divide-[var(--border-hairline)] text-xs">
                  <PagedItems items={procurement?.receiptConflicts ?? []} pageSize={3}>{(c) => (
                    <div key={c.invoiceId} className="py-2 space-y-1.5">
                      <p className="leading-relaxed">
                        {t(
                          `پیش‌نویس ${c.invoiceNumber} (${c.supplierName}، ${formatToman(c.grandTotalRial)}) کالاهایی دارد که با رسید ${c.receipts.map((r) => r.number).join('، ')} وارد انبار شده‌اند. اگر فاکتور همان رسید است، با تطبیق سه‌طرفه وصلش کنید یا از خود رسید فاکتور بسازید.`,
                          `Draft ${c.invoiceNumber} (${c.supplierName}, ${formatToman(c.grandTotalRial)}) lists goods already received with ${c.receipts.map((r) => r.number).join(', ')}. If it is the bill for that receipt, link them with the three-way match or create the invoice from the receipt.`
                        )}
                      </p>
                      <button
                        type="button"
                        disabled={isBusy(`invoice:separate:${c.invoiceId}`)}
                        onClick={async () => {
                          try {
                            await runAction(`invoice:separate:${c.invoiceId}`, async (idempotencyKey) => {
                              await mutateApiJson({
                                url: `/api/invoices/${c.invoiceId}/confirm`,
                                method: 'POST',
                                token: authToken,
                                idempotencyKey,
                                body: { separateFromReceipts: true },
                              });
                              await notifyOk(t('خرید جداگانه ثبت قطعی شد ✓', 'Separate purchase posted ✓'), 'procurement');
                            });
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : t('خطا در ثبت فاکتور.', 'Failed to post the invoice.'));
                          }
                        }}
                        className="min-h-[30px] px-2.5 rounded-lg border border-[var(--border-hairline)] font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {t('خرید جداگانه است؛ ثبت قطعی', 'It is a separate purchase, post it')}
                      </button>
                    </div>
                  )}</PagedItems>
                  <PagedItems items={receiptsToInvoiceFirst} pageSize={5}>{(g) => (
                      <div key={g.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          <span className="font-bold">{g.number}</span> · {g.supplierName} · {formatToman(g.totalReceivedValueRial)} ({g.status})
                        </span>
                        {g.uninvoiced && g.status !== 'qc_pending' && procurement?.permissions.canMatch && (
                          <button
                            type="button"
                            disabled={isBusy(`grn:invoice:${g.id}`)}
                            onClick={async () => {
                              try {
                                await runAction(`grn:invoice:${g.id}`, async (idempotencyKey) => {
                                  await mutateApiJson({
                                    url: `/api/enterprise/procurement/grns/${g.id}/invoice-draft`,
                                    method: 'POST',
                                    token: authToken,
                                    idempotencyKey,
                                    body: {},
                                  });
                                  await notifyOk(t('پیش‌نویس فاکتور از رسید ساخته شد ✓', 'Invoice draft created from the receipt ✓'), 'procurement');
                                });
                              } catch (err) {
                                setErrorMsg(err instanceof Error ? err.message : t('خطا در ساخت پیش‌نویس فاکتور.', 'Failed to create the invoice draft.'));
                              }
                            }}
                            className="min-h-[30px] px-2.5 rounded-lg border border-[var(--border-hairline)] font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {t('ساخت پیش‌نویس فاکتور', 'Create invoice draft')}
                          </button>
                        )}
                      </div>
                  )}</PagedItems>
                  <PagedItems items={pendingInspections} pageSize={4}>{(qc) => (
                      <div key={qc.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          {t('قرنطینه:', 'Quarantine:')} <strong>{qc.productName}</strong> ({fmtNum(qc.quarantinedQty)})
                        </span>
                        {qc.needsLot &&
                          (
                            [
                              ['lotNumber', t('شماره لات', 'Lot number'), 'text'],
                              ['expiryDateIso', t('تاریخ انقضا', 'Expiry date'), 'date'],
                            ] as const
                          ).map(([key, label, type]) => (
                            <input
                              key={key}
                              type={type}
                              aria-label={label}
                              placeholder={label}
                              value={qcLots[qc.id]?.[key] ?? ''}
                              onChange={(e) => setQcLots((prev) => ({
                                ...prev,
                                [qc.id]: { ...(prev[qc.id] ?? { lotNumber: '', expiryDateIso: '' }), [key]: e.target.value },
                              }))}
                              className="min-h-[30px] px-2 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)]"
                            />
                          ))}
                        <button
                          type="button"
                          disabled={isBusy(`qc:release:${qc.id}`)}
                          onClick={async () => {
                            try {
                              await runAction(`qc:release:${qc.id}`, async (idempotencyKey) => {
                                await mutateApiJson({
                                  url: `/api/enterprise/procurement/inspections/${qc.id}/resolve`,
                                  method: 'POST',
                                  token: authToken,
                                  idempotencyKey,
                                  body: { acceptedQty: qc.quarantinedQty, damagedQty: 0, notes: 'تأیید کیفیت سالم', ...qcLots[qc.id] },
                                });
                                await notifyOk(t('کالا از قرنطینه آزاد شد ✓', 'Released from quarantine ✓'), 'procurement');
                              });
                            } catch (err) {
                              setErrorMsg(err instanceof Error ? err.message : t('خطا در آزادسازی.', 'QC release failed.'));
                            }
                          }}
                          className="min-h-[30px] px-2.5 rounded-lg bg-[var(--status-success)]/15 text-[var(--status-success)] font-semibold cursor-pointer disabled:opacity-50"
                        >
                          {t('آزادسازی سالم', 'Release OK')}
                        </button>
                      </div>
                  )}</PagedItems>
                  <PagedItems items={procurement?.matches ?? []} pageSize={4}>{(m) => (
                    <div key={m.id} className="py-2 space-y-1.5">
                      <div>
                        <span className={m.status === 'matched' ? 'text-[var(--status-success)] font-bold' : 'text-[var(--status-danger)] font-bold'}>
                          {m.status === 'matched' ? t('مطابق', 'Matched') : t('مغایرت', 'Discrepancy')}
                        </span>{' '}
                        · {m.summary.poNumber} / {m.summary.grnNumber} / {m.summary.invoiceNumber}
                        {Number(m.summary.orderRemainingQty ?? 0) > 0 && (
                          <span className="text-[var(--text-secondary)]"> · {t('مانده سفارش:', 'Order remaining:')} {fmtNum(Number(m.summary.orderRemainingQty))}</span>
                        )}
                      </div>
                      <PagedItems items={m.discrepancies} pageSize={4}>{(item, index) => (
                        <p key={index} className="ps-2 border-s-2 border-[var(--status-danger)]/50 text-[12px] leading-relaxed text-[var(--status-danger)]">
                          {item.detailFa}
                        </p>
                      )}</PagedItems>
                    </div>
                  )}</PagedItems>
                </div>
              )}
            </GlassCard>
          </div>
        </div>
      )}

      {/* TAB 2: MIXED SETTLEMENTS */}
      {tab === 'settlements' && (
        <div className="space-y-4">
          <GlassCard as="section" className="space-y-3">
            <h3 className="text-sm font-bold text-[var(--text-primary)]">
              {t('ثبت دریافت/پرداخت ترکیبی و تخصیص فاکتور', 'Post Mixed Payment & Invoice Allocation')}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <select
                value={stDirection}
                onChange={(e) => {
                  setStDirection(e.target.value as 'receive' | 'pay');
                  setStInvoiceId('');
                }}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
              >
                <option value="receive">{t('دریافت از مشتری', 'Customer Receipt')}</option>
                <option value="pay">{t('پرداخت به تأمین‌کننده', 'Supplier Payment')}</option>
              </select>
              <select
                value={stPartyId}
                onChange={(e) => {
                  setStPartyId(e.target.value);
                  setStInvoiceId('');
                }}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
              >
                {workspace.parties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                min={0}
                value={stCashRial}
                onChange={(e) => setStCashRial(e.target.value)}
                placeholder={t('نقد (ریال)', 'Cash (Rial)')}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs tabular-nums"
              />
              <input
                type="number"
                min={0}
                value={stBankRial}
                onChange={(e) => setStBankRial(e.target.value)}
                placeholder={t('بانکی (ریال)', 'Bank (Rial)')}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs tabular-nums"
              />
              <select
                value={stInvoiceId}
                onChange={(e) => setStInvoiceId(e.target.value)}
                className="min-h-[40px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
              >
                <option value="">{t('اعتبار آزاد (بدون تخصیص)', 'Unallocated credit')}</option>
                {allocatableInvoices.map((inv) => (
                  <option key={inv.invoiceId} value={inv.invoiceId}>
                    {inv.number} ({formatToman(inv.outstandingRial)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={isBusy('settlement:create')}
                onClick={() => void handleCreateMixedSettlement()}
                className="min-h-[40px] px-4 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {t('ثبت سند تسویه', 'Post Settlement')}
              </button>
            </div>
          </GlassCard>

          <GlassCard as="section" className="space-y-2.5">
            <h3 className="text-sm font-bold">
              {t('اسناد تسویه ثبت‌شده', 'Posted Settlement Payments')} ({fmtNum(settlements?.payments.length ?? 0)})
            </h3>
            {(settlements?.payments.length ?? 0) === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">
                {t('هنوز سند تسویه مستقلی ثبت نشده است.', 'No independent settlement payments posted yet.')}
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] text-xs tabular-nums">
                <PagedItems items={settlements?.payments ?? []}>{(p) => (
                  <div key={p.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold">{p.partyName}</span>
                      <span className="text-[var(--text-secondary)]">
                        {' · '}{p.direction === 'receive' ? t('دریافت', 'Receipt') : t('پرداخت', 'Payment')}
                        {' · '}{p.method}
                        {' · '}{t('کل:', 'Total:')} {formatToman(p.totalAmountRial)}
                        {' · '}{t('آزاد:', 'Unalloc:')} {formatToman(p.unallocatedAmountRial)}
                      </span>
                      <div className="text-[12px] text-[var(--text-secondary)]">{p.status} · {p.dateIso}</div>
                    </div>
                    {settlements?.canReverse && p.status === 'posted' && (
                      <ConfirmAction
                        disabled={isBusy(`settlement:reverse:${p.id}`)}
                        question={t(
                          `سند ${formatToman(p.totalAmountRial)} با «${p.partyName}» با یک سند معکوس خنثی می‌شود. برگردان شود؟`,
                          `This ${formatToman(p.totalAmountRial)} settlement with ${p.partyName} will be offset by a reversing entry. Reverse it?`
                        )}
                        confirmLabel={t('بله، برگردان شود', 'Yes, reverse it')}
                        onConfirm={async () => {
                          try {
                            await runAction(`settlement:reverse:${p.id}`, async (idempotencyKey) => {
                              await mutateApiJson({
                                url: `/api/enterprise/settlements/${p.id}/reverse`,
                                method: 'POST',
                                token: authToken,
                                idempotencyKey,
                                body: { reason: 'اصلاح سند تسویه از مرکز کنترل مالی' },
                              });
                              await notifyOk(t('سند تسویه برگردان شد ✓', 'Settlement reversed ✓'), 'settlements');
                            });
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : t('برگردان ناموفق بود.', 'Reverse failed.'));
                          }
                        }}
                        className="min-h-[30px] px-2.5 rounded-lg border border-[var(--status-danger)]/40 text-[var(--status-danger)] font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{t('برگردان', 'Reverse')}</span>
                      </ConfirmAction>
                    )}
                  </div>
                )}</PagedItems>
              </div>
            )}
          </GlassCard>
        </div>
      )}

      {/* TAB 3: TREASURY & MULTI-SIGNAL RECONCILIATION */}
      {tab === 'treasury' && (
        <TreasuryReconcileTab
          data={treasury}
          authToken={authToken}
          onSuccess={(msg, opts) => notifyOk(msg, 'treasury', opts)}
          onError={(msg) => setErrorMsg(msg)}
        />
      )}

      {/* TAB 4: SUPPORT TICKETS & QUARANTINE RETURNS */}
      {tab === 'support' && (
        <SupportReturnsTab
          data={support}
          workspace={workspace}
          authToken={authToken}
          onSuccess={(msg) => notifyOk(msg, 'support')}
          onError={(msg) => setErrorMsg(msg)}
        />
      )}

      {/* TAB 5: VERSIONED DOCUMENT CENTER */}
      {tab === 'documents' && (
        <DocumentCenterTab
          data={docsData}
          authToken={authToken}
          onSuccess={(msg) => notifyOk(msg, 'documents')}
          onError={(msg) => setErrorMsg(msg)}
        />
      )}

      {/* TAB 6: ORGANIZATION & POSITIONS */}
      {tab === 'organization' && (
        <div className="space-y-4">
          {org?.canManage && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <GlassCard as="section" className="space-y-2.5">
                <h3 className="text-sm font-bold">{t('ایجاد واحد سازمانی', 'Create Department')}</h3>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={deptName}
                    onChange={(e) => setDeptName(e.target.value)}
                    placeholder={t('نام واحد (مثلاً تدارکات)', 'Department name')}
                    className="min-h-[38px] flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
                  />
                  <input
                    value={deptCode}
                    onChange={(e) => setDeptCode(e.target.value)}
                    placeholder={t('کد (PROC)', 'Code')}
                    className="min-h-[38px] w-28 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
                  />
                  <button
                    type="button"
                    disabled={isBusy('org:dept')}
                    onClick={async () => {
                      try {
                        await runAction('org:dept', async (idempotencyKey) => {
                          await mutateApiJson({
                            url: '/api/enterprise/org/departments',
                            method: 'POST',
                            token: authToken,
                            idempotencyKey,
                            body: { name: deptName, code: deptCode },
                          });
                          setDeptName('');
                          setDeptCode('');
                          await notifyOk(t('واحد سازمانی ایجاد شد ✓', 'Department created ✓'), 'organization');
                        });
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : t('خطا.', 'Failed.'));
                      }
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {t('ثبت', 'Add')}
                  </button>
                </div>
              </GlassCard>

              <GlassCard as="section" className="space-y-2.5">
                <h3 className="text-sm font-bold">{t('ایجاد سمت و سطح دسترسی', 'Create Position')}</h3>
                <div className="flex flex-wrap gap-2">
                  <input
                    value={posTitle}
                    onChange={(e) => setPosTitle(e.target.value)}
                    placeholder={t('عنوان سمت', 'Position title')}
                    className="min-h-[38px] flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
                  />
                  <input
                    value={posCode}
                    onChange={(e) => setPosCode(e.target.value)}
                    placeholder={t('کد', 'Code')}
                    className="min-h-[38px] w-24 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
                  />
                  <select
                    value={posRole}
                    onChange={(e) => setPosRole(e.target.value)}
                    className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 text-xs"
                  >
                    <option value="buyer">buyer</option>
                    <option value="warehouse">warehouse</option>
                    <option value="sales">sales</option>
                    <option value="accountant">accountant</option>
                    <option value="hr">hr</option>
                    <option value="quality">quality</option>
                    <option value="logistics">logistics</option>
                  </select>
                  <button
                    type="button"
                    disabled={isBusy('org:position')}
                    onClick={async () => {
                      try {
                        await runAction('org:position', async (idempotencyKey) => {
                          await mutateApiJson({
                            url: '/api/enterprise/org/positions',
                            method: 'POST',
                            token: authToken,
                            idempotencyKey,
                            body: { title: posTitle, code: posCode, permissionRole: posRole },
                          });
                          setPosTitle('');
                          setPosCode('');
                          await notifyOk(t('سمت سازمانی ایجاد شد ✓', 'Position created ✓'), 'organization');
                        });
                      } catch (err) {
                        setErrorMsg(err instanceof Error ? err.message : t('خطا.', 'Failed.'));
                      }
                    }}
                    className="min-h-[38px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    {t('ثبت', 'Add')}
                  </button>
                </div>
              </GlassCard>
            </div>
          )}

          {org?.canManage && org.positions.length > 0 && (
            <GlassCard as="section" className="space-y-2.5">
              <h3 className="text-sm font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>{t('انتساب چندسمتی به کاربر', 'Assign Position to User')}</span>
              </h3>
              <div className="flex flex-wrap gap-2">
                <select
                  value={assignUserId}
                  onChange={(e) => setAssignUserId(e.target.value)}
                  className="min-h-[38px] flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
                >
                  {workspace.users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.role})
                    </option>
                  ))}
                </select>
                <select
                  value={assignPosId}
                  onChange={(e) => setAssignPosId(e.target.value)}
                  className="min-h-[38px] flex-1 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
                >
                  {org.positions.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title} ({p.permissionRole})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={isBusy('org:assign')}
                  onClick={async () => {
                    const userId = assignUserId || workspace.users[0]?.id;
                    const positionId = assignPosId || org.positions[0]?.id;
                    if (!userId || !positionId) return;
                    try {
                      await runAction('org:assign', async (idempotencyKey) => {
                        await mutateApiJson({
                          url: '/api/enterprise/org/assignments',
                          method: 'POST',
                          token: authToken,
                          idempotencyKey,
                          body: { userId, positionId },
                        });
                        await notifyOk(t('سمت به کاربر تخصیص یافت ✓', 'Position assigned ✓'), 'organization');
                      });
                    } catch (err) {
                      setErrorMsg(err instanceof Error ? err.message : t('خطا.', 'Failed.'));
                    }
                  }}
                  className="min-h-[38px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                >
                  {t('انتساب', 'Assign')}
                </button>
              </div>
            </GlassCard>
          )}

          <GlassCard as="section" className="space-y-2.5">
            <h3 className="text-sm font-bold">
              {t('احکام انتساب فعال', 'Active Position Assignments')} ({fmtNum(org?.assignments.filter((a) => a.active).length ?? 0)})
            </h3>
            {(org?.assignments.length ?? 0) === 0 ? (
              <p className="text-xs text-[var(--text-secondary)]">
                {t('هنوز حکم انتساب سمتی ثبت نشده است.', 'No position assignments recorded yet.')}
              </p>
            ) : (
              <div className="divide-y divide-[var(--border-hairline)] text-xs">
                <PagedItems items={org?.assignments ?? []}>{(a) => (
                  <div key={a.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <strong>{a.userName}</strong> — {a.positionTitle} ({a.permissionRole}) ·{' '}
                      <span className="text-[var(--text-secondary)]">{a.active ? t('فعال', 'Active') : t('لغوشده', 'Revoked')}</span>
                    </div>
                    {org?.canManage && a.active && (
                      <button
                        type="button"
                        disabled={isBusy(`org:revoke:${a.id}`)}
                        onClick={async () => {
                          try {
                            await runAction(`org:revoke:${a.id}`, async (idempotencyKey) => {
                              await mutateApiJson({
                                url: `/api/enterprise/org/assignments/${a.id}/revoke`,
                                method: 'POST',
                                token: authToken,
                                idempotencyKey,
                                body: {},
                              });
                              await notifyOk(
                                t('سمت لغو و نشست‌های فعال کاربر ابطال شد ✓', 'Assignment revoked & sessions invalidated ✓'),
                                'organization'
                              );
                            });
                          } catch (err) {
                            setErrorMsg(err instanceof Error ? err.message : t('خطا در لغو.', 'Revoke failed.'));
                          }
                        }}
                        className="min-h-[30px] px-2.5 rounded-lg border border-[var(--status-danger)]/40 text-[var(--status-danger)] font-medium cursor-pointer disabled:opacity-50"
                      >
                        {t('لغو و ابطال نشست', 'Revoke')}
                      </button>
                    )}
                  </div>
                )}</PagedItems>
              </div>
            )}
          </GlassCard>
        </div>
      )}
      <GlassSheet
        open={Boolean(selectedGrnOrder)}
        title={selectedGrnOrder
          ? t(`ثبت رسید کالا برای ${selectedGrnOrder.number}`, `Goods receipt for ${selectedGrnOrder.number}`)
          : t('ثبت رسید کالا', 'Goods receipt')}
        subtitle={t(
          'مقادیر دریافتی را به سالم، قرنطینه و آسیب‌دیده تفکیک کنید. فقط کالای سالم وارد موجودی قابل فروش می‌شود.',
          'Split received quantities into accepted, quarantined and damaged. Only accepted goods enter available stock.'
        )}
        onClose={() => {
          if (!grnSubmitting) {
            setGrnPoId(null);
            setGrnError(null);
          }
        }}
        maxWidthClass="max-w-[760px]"
        footer={
          <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2">
            <button
              type="button"
              disabled={grnSubmitting}
              onClick={() => setGrnPoId(null)}
              className="min-h-[40px] px-4 rounded-xl border border-[var(--border-hairline)] text-xs font-semibold text-[var(--text-secondary)] disabled:opacity-40"
            >
              {t('انصراف', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={grnSubmitting || !selectedGrnOrder || !procurement?.permissions.canReceive}
              onClick={() => void handlePostGoodsReceipt()}
              className="min-h-[42px] px-5 rounded-xl bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <PackageCheck className="w-4 h-4" />
              {grnSubmitting ? t('در حال ثبت رسید…', 'Posting receipt…') : t('ثبت نهایی رسید کالا', 'Post goods receipt')}
            </button>
          </div>
        }
      >
        {selectedGrnOrder && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              <div className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3">
                <span className="block text-[var(--text-secondary)]">{t('تأمین‌کننده', 'Supplier')}</span>
                <strong className="block mt-1">{selectedGrnOrder.supplierName}</strong>
              </div>
              <div className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3">
                <span className="block text-[var(--text-secondary)]">{t('انبار مقصد', 'Destination warehouse')}</span>
                <strong className="block mt-1">{workspace.warehouses.find((warehouse) => warehouse.id === selectedGrnOrder.warehouseId)?.name ?? '—'}</strong>
              </div>
              <div className="rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] p-3">
                <span className="block text-[var(--text-secondary)]">{t('وضعیت سفارش', 'Order status')}</span>
                <strong className="block mt-1">{selectedGrnOrder.status}</strong>
              </div>
            </div>

            {selectedGrnOrder.lines.map((line) => {
              const receivedBefore = getPreviouslyReceivedQty(selectedGrnOrder.id, line.productId);
              const remainingQty = Math.max(0, line.qty - receivedBefore);
              const values = grnLineValues[line.productId] ?? {
                acceptedQty: '0',
                quarantinedQty: '0',
                damagedQty: '0',
                unitCostRial: String(line.unitPriceRial),
              };
              return (
                <section key={line.productId} className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <strong className="text-xs">{line.productName}</strong>
                    <span className="text-[12px] text-[var(--text-secondary)]">
                      {t('سفارش:', 'Ordered:')} {fmtNum(line.qty)} · {t('قبلاً دریافت:', 'Received:')} {fmtNum(receivedBefore)} · {t('مانده:', 'Remaining:')} {fmtNum(remainingQty)}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    {([
                      ['acceptedQty', t('سالم', 'Accepted')],
                      ['quarantinedQty', t('قرنطینه', 'Quarantined')],
                      ['damagedQty', t('آسیب‌دیده', 'Damaged')],
                      ['unitCostRial', t('بهای واحد (ریال)', 'Unit cost (Rial)')],
                    ] as const).map(([key, label]) => (
                      <label key={key} className="block space-y-1">
                        <span className="text-[12px] text-[var(--text-secondary)]">{label}</span>
                        <input
                          type="number"
                          min={0}
                          max={key === 'unitCostRial' ? undefined : remainingQty}
                          step={1}
                          inputMode="numeric"
                          value={values[key]}
                          disabled={grnSubmitting}
                          onChange={(event) => setGrnLineValues((previous) => ({
                            ...previous,
                            [line.productId]: { ...values, [key]: event.target.value },
                          }))}
                          className="w-full min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-2.5 text-xs tabular-nums"
                        />
                      </label>
                    ))}
                    {isTracked(line.productId) &&
                      (
                        [
                          ['lotNumber', t('شماره لات', 'Lot number'), 'text'],
                          ['expiryDateIso', t('تاریخ انقضا', 'Expiry date'), 'date'],
                        ] as const
                      ).map(([key, label, type]) => (
                        <label key={key} className="block space-y-1 sm:col-span-2">
                          <span className="text-[12px] text-[var(--text-secondary)]">{label}</span>
                          <input
                            type={type}
                            value={values[key] ?? ''}
                            disabled={grnSubmitting}
                            onChange={(event) => setGrnLineValues((previous) => ({
                              ...previous,
                              [line.productId]: { ...values, [key]: event.target.value },
                            }))}
                            className="w-full min-h-[40px] rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-2.5 text-xs"
                          />
                        </label>
                      ))}
                  </div>
                </section>
              );
            })}

            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
              {t(
                'ثبت رسید اتمیک است. اگر یکی از مقادیر از مانده سفارش بیشتر باشد یا تأمین‌کننده/انبار با سفارش یکی نباشد، هیچ بخشی ثبت نمی‌شود. اقلام قرنطینه تا تأیید کنترل کیفیت قابل فروش نیستند.',
                'Receipt posting is atomic. If any line exceeds the remaining order quantity or the supplier/warehouse does not match the PO, nothing is posted. Quarantined units remain unavailable until quality approval.'
              )}
            </p>
            {grnError && (
              <p role="alert" className="rounded-xl border border-[var(--status-danger)]/35 bg-[var(--status-danger)]/10 p-3 text-xs text-[var(--status-danger)]">
                {grnError}
              </p>
            )}
          </div>
        )}
      </GlassSheet>
    </div>
  );
}
