// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { AiAdvisorDrawer } from '../AiAdvisorDrawer.tsx';
import { AccountantView } from '../AccountantView.tsx';
import { DocumentCenterTab, type DocumentsOverview } from '../enterprise/DocumentCenterTab.tsx';
import { EnterpriseOpsView } from '../enterprise/EnterpriseOpsView.tsx';
import { SalesLogisticsTab, type SalesLogisticsOverview } from '../enterprise/SalesLogisticsTab.tsx';
import { SupportReturnsTab, type SupportOverview } from '../enterprise/SupportReturnsTab.tsx';
import { TreasuryReconcileTab, type TreasuryOverview } from '../enterprise/TreasuryReconcileTab.tsx';
import { GovernanceIntelligencePanel } from '../GovernanceIntelligencePanel.tsx';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { ImportWizardModal } from '../ImportWizardModal.tsx';
import IslandAttention from '../island/IslandAttention.tsx';
import { LedgerGapNotice } from '../LedgerGapNotice.tsx';
import { OperationsStockAndMatchPanel } from '../OperationsStockAndMatchPanel.tsx';
import { PhotoReviewView } from '../PhotoReviewView.tsx';
import { ServicesView } from '../catalogue/ServicesView.tsx';
import { UserPoliciesPanel } from '../UserPoliciesPanel.tsx';
import { WorkCenterDetailPanel } from '../workcenter/WorkCenterDetailPanel.tsx';
import { WorkPodBoardView } from '../WorkPodBoardView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

/** `docs/design-tokens.md`, section 14: every list filled from data shows one page and reaches the rest. */
const many = <T,>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index + 1));
const ws = (over: Record<string, unknown> = {}) => appSnapshot(over) as unknown as WorkspaceSnapshot;
const fa = (node: ReactNode) => <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>{node}</I18nContext.Provider>;
const save = vi.fn(async () => {});

/** One page of rows is on screen; the last one is reached by pressing next. */
function expectPaged(rows: RegExp, pageSize: number, total: number) {
  const shown = () => screen.queryAllByText(rows);
  expect(shown()).toHaveLength(pageSize);
  // The list's own pager is the first one that follows its rows.
  const next = () => {
    for (let at: Element | null = shown().slice(-1)[0]; at; at = at.parentElement) {
      for (let after = at.nextElementSibling; after; after = after.nextElementSibling) {
        if (after.matches('nav.list-pager')) return within(after as HTMLElement).getByRole('button', { name: 'بعدی' });
      }
    }
    throw new Error('no pager follows this list');
  };
  const first = shown()[0].textContent;
  const pages = Math.ceil(total / pageSize);
  for (let page = 1; page < pages; page++) fireEvent.click(next());
  expect(shown()).toHaveLength(total - pageSize * (pages - 1));
  expect(shown()[0].textContent).not.toBe(first);
}

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}))));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('Purchasing, settlements and positions', () => {
  const open = (tab: 'procurement' | 'settlements' | 'organization', payload: unknown) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(payload)));
    render(fa(<EnterpriseOpsView workspace={ws()} authToken="t" initialTab={tab} />));
  };

  it('reaches every requisition, order, receipt, held item and match', async () => {
    open('procurement', {
      requisitions: many(12, (n) => ({ id: `r${n}`, number: `PR-${n}`, requestedByName: 'x', status: 'pending_approval', estimatedTotalRial: 10, lines: [] })),
      orders: many(12, (n) => ({ id: `o${n}`, number: `PO-${n}`, supplierId: 's', supplierName: 'x', warehouseId: 'w', status: 'ordered', totalAmountRial: 10, lines: [] })),
      grns: many(12, (n) => ({ id: `g${n}`, number: `GRN-${n}`, poId: null, supplierName: 'x', status: 'received', totalReceivedValueRial: 10, uninvoiced: n > 6, lines: [] })),
      inspections: many(9, (n) => ({ id: `q${n}`, productName: `قلم ${n}`, quarantinedQty: 1, status: 'pending' })),
      matches: many(9, (n) => ({ id: `m${n}`, status: 'matched', summary: { poNumber: `تطبیق ${n}`, grnNumber: 'g', invoiceNumber: 'i' }, discrepancies: n === 1 ? many(9, (d) => ({ detailFa: `اختلاف ${d}` })) : [] })),
      permissions: { canApprove: true, canReceive: true, canMatch: true },
    });
    await waitFor(() => expect(screen.getAllByText(/^PR-\d+$/).length).toBeGreaterThan(0));
    expectPaged(/^PR-\d+$/, 5, 12);
    expectPaged(/^PO-\d+$/, 5, 12);
    expectPaged(/^GRN-\d+$/, 5, 12);
    expectPaged(/^قلم \d+$/, 4, 9);
    expectPaged(/^اختلاف \d+$/, 4, 9);
    expectPaged(/تطبیق \d+ \/ g/, 4, 9);
  });

  it('pages the settlement papers and keeps their count over the whole list', async () => {
    open('settlements', {
      payments: many(30, (n) => ({ id: `p${n}`, direction: 'receive', partyName: `طرف ${n}`, dateIso: '2026-05-01', method: 'cash', totalAmountRial: 10, unallocatedAmountRial: 0, status: 'posted' })),
      openInvoices: [],
      canReverse: true,
    });
    await waitFor(() => expect(screen.getAllByText(/^طرف \d+$/).length).toBeGreaterThan(0));
    expectPaged(/^طرف \d+$/, 8, 30);
    expect(screen.getByText(/اسناد تسویه ثبت‌شده/).textContent).toContain('۳۰');
  });

  it('pages who holds which position', async () => {
    open('organization', {
      departments: [], positions: [], delegations: [], canManage: false, isOwner: true,
      assignments: many(30, (n) => ({ id: `a${n}`, userName: `همکار ${n}`, positionTitle: 'x', permissionRole: 'sales', active: true })),
    });
    await waitFor(() => expect(screen.getAllByText(/^همکار \d+$/).length).toBeGreaterThan(0));
    expectPaged(/^همکار \d+$/, 8, 30);
  });
});

describe('Sales orders, support, documents and the bank', () => {
  const tab = { workspace: ws(), authToken: 't', onSuccess: save, onError: vi.fn() };

  it('pages orders and deliveries, and keeps a note typed on a delivery while paging', () => {
    const line = (n: number) => ({ productId: `p${n}`, productName: 'x', qty: 1, unitPriceRial: 1 });
    const data = {
      orders: many(10, (n) => ({ id: `o${n}`, number: `SO-${n}`, partyName: 'x', status: 'delivered', lines: many(2, line), totalAmountRial: 10 })),
      reservations: [],
      deliveries: many(10, (n) => ({ id: `d${n}`, number: `DLV-${n}`, partyName: 'x', driverName: '', status: 'in_transit', lines: [], proofOfDeliveryNote: '' })),
      permissions: { canCreateOrder: false, canDispatch: true, canReturnDelivery: true },
    } as unknown as SalesLogisticsOverview;
    render(fa(<SalesLogisticsTab {...tab} data={data} />));
    expectPaged(/^SO-\d+$/, 4, 10);

    const note = () => screen.getAllByPlaceholderText(/نام گیرنده/)[0] as HTMLInputElement;
    fireEvent.change(note(), { target: { value: 'تحویل نگهبانی' } });
    expectPaged(/^DLV-\d+$/, 4, 10);
    expect(note().value).toBe('');
    fireEvent.click(screen.getAllByRole('button', { name: 'قبلی' }).slice(-1)[0]);
    fireEvent.click(screen.getAllByRole('button', { name: 'قبلی' }).slice(-1)[0]);
    expect(note().value).toBe('تحویل نگهبانی');
  });

  it('pages tickets and returns', () => {
    const data = {
      tickets: many(20, (n) => ({ id: `t${n}`, number: `TK-${n}`, partyName: 'x', priority: 'low', status: 'closed', subject: 's' })),
      returns: many(20, (n) => ({ id: `r${n}`, number: `RT-${n}`, partyName: 'x', reason: 'r', status: 's', totalReturnRial: 1, lines: [] })),
    } as unknown as SupportOverview;
    render(fa(<SupportReturnsTab {...tab} data={data} />));
    expectPaged(/^TK-\d+$/, 8, 20);
    expectPaged(/^RT-\d+$/, 6, 20);
  });

  it('pages the document centre', () => {
    const data = {
      documents: many(11, (n) => ({ id: `d${n}`, title: `مدرک ${n}`, category: 'c', accessScope: 'internal', currentVersion: 1, versionHistory: [], referenceUrlOrCode: '' })),
    } as unknown as DocumentsOverview;
    render(fa(<DocumentCenterTab {...tab} data={data} />));
    expectPaged(/^مدرک \d+$/, 4, 11);
  });

  it('pages the bank statement lines', () => {
    const data = {
      accounts: [],
      statements: many(40, (n) => ({ id: `s${n}`, txDateIso: '2026-05-01', direction: 'in', amountRial: 10, referenceNumber: '', counterpartyName: `واریز ${n}`, status: 'open', matchScore: 0, matchExplanation: [] })),
      unmatchedCount: 40, matchedCount: 0,
    } as unknown as TreasuryOverview;
    render(fa(<TreasuryReconcileTab {...tab} data={data} />));
    expectPaged(/واریز \d+/, 8, 40);
  });

  it('pages the accountant’s bank comparison', () => {
    render(<AccountantView workspace={ws()} onUpdatePeriodLock={save} />);
    fireEvent.click(screen.getByRole('button', { name: /تطبیق بانک|مغایرت/ }));
    const csv = many(20, (n) => `1405-09-12, ردیف بانک ${n}, ${n}00000`).join('\n');
    fireEvent.change(document.querySelector('textarea.font-mono') as HTMLTextAreaElement, { target: { value: csv } });
    expectPaged(/^ردیف بانک \d+$/, 6, 20);
  });
});

describe('People, assets and shared rooms', () => {
  it('pages employees, payroll runs and the people in one run', () => {
    render(fa(
      <HrAndAssetsView
        workspace={ws({
          enabledModules: ['hr_payroll'],
          employees: many(25, (n) => ({ id: `e${n}`, fullName: `کارمند ${n}`, roleTitle: 'x', phone: '', baseSalaryRial: 10, advancesRial: 0 })),
          payrollRuns: many(5, (r) => ({
            id: `run${r}`, periodJalali: `۱۴۰۵/${r}`, status: 'posted', policyDisclaimerFa: '',
            lines: r === 1 ? many(12, (n) => ({ employeeId: `e${n}`, employeeName: `حقوق‌بگیر ${n}`, baseSalaryRial: 10, overtimePayRial: 0, commissionRial: 0, taxAndInsuranceEstimateRial: 0, advanceDeductionRial: 0, loanDeductionRial: 0, netPayableRial: 10 })) : [],
          })),
        })}
        token="t"
        onRefreshWorkspace={save}
        onToast={vi.fn()}
      />
    ));
    expectPaged(/^کارمند \d+$/, 8, 25);
    expectPaged(/^حقوق‌بگیر \d+$/, 5, 12);
    expect(screen.getByText(/جمع خالص قابل پرداخت: ۱۲ تومان/)).toBeTruthy();
    expectPaged(/^دوره ۱۴۰۵/, 3, 5);
  });

  it('pages fixed assets and loans', () => {
    render(fa(
      <HrAndAssetsView
        workspace={ws({
          enabledModules: ['fixed_assets'],
          fixedAssets: many(20, (n) => ({ id: `a${n}`, name: `دارایی ${n}`, assetCode: 'c', category: 'x', purchaseCostRial: 10, salvageValueRial: 0, usefulLifeMonths: 10, purchaseDateIso: '2026-01-01' })),
          loans: many(20, (n) => ({ id: `l${n}`, lenderName: `بانک ${n}`, monthlyInstallmentRial: 10, remainingInstallments: 2, nextDueDateIso: '2026-05-01' })),
        })}
        token="t"
        onRefreshWorkspace={save}
        onToast={vi.fn()}
      />
    ));
    expectPaged(/^دارایی \d+ \(c\)$/, 8, 20);
    expectPaged(/^بانک \d+$/, 8, 20);
  });

  it('pages the hand-offs of a room', () => {
    const items = many(20, (n) => ({ id: `h${n}`, podId: 'pod', kind: 'task', titleFa: `ارجاع ${n}`, stage: 'posted', trace: { sourceType: 'manual', sourceId: 'x' }, createdByUserId: 'u', assignedToUserId: 'u', createdAtIso: '2026-05-01T00:00:00Z' }));
    render(
      <WorkPodBoardView
        workspace={ws({ workPods: [{ id: 'pod', nameFa: 'اتاق', memberUserIds: [], allowedKinds: ['task'], items, pinnedNotes: [] }], podHandoffs: items })}
        activeRoleId="admin"
        onUploadPhoto={save} onVerifyOcrFields={save} onHandoffOcrToPod={save} onCreatePod={save} onCreateHandoff={save}
        onTransitionHandoff={save} onAddPodNote={save} onOpenDetailedOcr={vi.fn()} onInspectTrace={vi.fn()}
      />
    );
    expectPaged(/^ارجاع \d+$/, 8, 20);
  });

  it('pages the colleagues whose access is being set', () => {
    const policies = many(40, (n) => ({
      userId: `u${n}`, fullName: `همکار ${n}`, role: 'sales', active: true, approvalLimitRial: 0, commissionRatePct: 0,
      shift: { startTime: '08:00', endTime: '20:00', daysOfWeek: [1] }, allowedWarehouseIds: [], allowedCustomerGroupIds: [],
    })) as unknown as Parameters<typeof UserPoliciesPanel>[0]['policies'];
    render(<UserPoliciesPanel policies={policies} onSavePolicy={save} />);
    expectPaged(/^همکار \d+ · /, 12, 40);
  });
});

describe('Smaller lists that also grow', () => {
  it('pages services, and does not page away from a row being edited', () => {
    const services = many(20, (n) => ({ id: `s${n}`, kind: 'service', sku: '', name: `خدمت ${String(n).padStart(2, '0')}`, unit: 'مورد', unitPriceRial: 10 })) as unknown as Parameters<typeof ServicesView>[0]['services'];
    render(<ServicesView services={services} canEdit onCreate={save} onUpdate={save} />);
    expectPaged(/^خدمت \d+$/, 8, 20);
    fireEvent.click(screen.getByRole('button', { name: 'ویرایش خدمت 17' }));
    expect(screen.queryByRole('button', { name: 'قبلی' })).toBeNull();
  });

  it('reaches every item of the four-part stock table', () => {
    const products = many(30, (n) => ({ id: `p${n}`, name: `قلم ${n}`, unit: 'عدد', stockQty: 5, minStockThreshold: 0 }));
    render(fa(<OperationsStockAndMatchPanel mode="inventory" workspace={ws({ products })} />));
    expectPaged(/^قلم \d+$/, 8, 30);
  });

  it('pages notifications inside the island', () => {
    const notifications = many(23, (n) => ({ id: `n${n}`, title: `اعلان ${n}`, body: 'b', isRead: true, createdAtIso: '2026-05-01T00:00:00Z' })) as unknown as Parameters<typeof IslandAttention>[0]['notifications'];
    render(<IslandAttention isEn={false} approvalCount={0} isOffline={false} pendingQueueCount={0} queues={[]} notifications={notifications} onDone={vi.fn()} />);
    expectPaged(/^اعلان \d+$/, 5, 23);
  });

  it('pages payments whose cheque was never recorded', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => jsonResponse(
      String(url).includes('missing')
        ? { missing: many(11, (n) => ({ documentType: 'invoice', documentId: `i${n}`, number: `F-${n}`, direction: 'receivable', partyName: 'x', amountRial: 10, dateIso: '2026-05-01' })) }
        : { gapRial: 0, quantityMismatches: [] }
    )));
    render(<LedgerGapNotice token="t" />);
    await waitFor(() => expect(screen.getAllByText(/فاکتور F-\d+/).length).toBeGreaterThan(0));
    expectPaged(/فاکتور F-\d+/, 4, 11);
  });

  it('pages what the assistant remembers about a person', async () => {
    render(
      <AiAdvisorDrawer
        open workspace={ws()} onClose={vi.fn()} onAskAdvisor={vi.fn()} onLoadLatestConversation={vi.fn().mockResolvedValue(null)}
        onLoadPersonalMemories={vi.fn().mockResolvedValue(many(11, (n) => ({ id: `m${n}`, memoryType: 'workflow', title: `حافظه ${n}`, content: 'c' })))}
        onDeletePersonalMemory={vi.fn()} onRunCommand={vi.fn()} onNavigate={vi.fn()} onOpenQuickAction={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /حافظه/ }));
    await waitFor(() => expect(screen.getAllByText(/^حافظه \d+$/).length).toBeGreaterThan(0));
    expectPaged(/^حافظه \d+$/, 4, 11);
  });

  it('pages the rows of a file before they are imported', () => {
    render(fa(
      <ImportWizardModal open existingParties={[]} existingProducts={[]} onClose={vi.fn()} onImportRows={vi.fn()} onCommitImport={vi.fn()} onListBatches={vi.fn()} onGetBatch={vi.fn()} />
    ));
    const csv = `نام,تلفن\n${many(50, (n) => `ردیف ${n},0912${n}`).join('\n')}`;
    fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: csv } });
    expectPaged(/^ردیف \d+$/, 6, 50);
  });

  it('keeps the strip of scanned photos short and follows the one under review', () => {
    const items = many(20, (n) => ({
      id: `rev_${n}`, kind: 'invoice_photo', title: `برگه ${n}`, invoiceType: 'sale', partyName: 'x', partyId: '', issueDateIso: '2026-12-15',
      dueDateIso: '2026-12-15', lines: [], fields: [], status: n === 15 ? 'pending' : 'approved', createdAt: '2026-12-15T09:00:00.000Z', providerName: 't',
    })) as unknown as Parameters<typeof PhotoReviewView>[0]['items'];
    render(<PhotoReviewView items={items} parties={[]} onUploadPhoto={save} onResolveItem={save} onInspectTrace={vi.fn()} />);
    const chips = () => screen.getAllByRole('button', { name: /^برگه \d+ ·/ });
    expect(chips()).toHaveLength(6);
    // The only photo still waiting is the 15th, so the strip opens on its page.
    expect(chips()[0].textContent).toContain('برگه 13');
    fireEvent.click(screen.getByRole('button', { name: 'قبلی' }));
    expect(chips()[0].textContent).toContain('برگه 7');
  });

  it('pages the history of a task', () => {
    const item = {
      id: 'task:1', kind: 'task', title: 'وظیفه', shortDescription: '', currentOwnerName: 'x', priority: 'high', priorityReasonFa: '', statusLabelFa: 'باز',
      createdAtIso: '2026-12-08T08:00:00Z', allowedActions: [], sla: { status: 'none', labelFa: '' },
      task: { id: '1', title: 'وظیفه', description: '', status: 'open', assigneeId: 'u', history: many(17, (n) => ({ action: `گام ${n}`, actorName: 'x', atIso: '2026-12-08T08:00:00Z' })) },
    } as unknown as Parameters<typeof WorkCenterDetailPanel>[0]['item'];
    render(
      <WorkCenterDetailPanel
        item={item} users={[]} busy={false} errorMsg={null} onClose={vi.fn()} onTransitionTask={vi.fn()} onDecideApproval={vi.fn()}
        onHandoffAction={vi.fn()} onRetryMission={vi.fn()} onDecideMission={vi.fn()} onMarkNotificationRead={vi.fn()}
      />
    );
    expectPaged(/^گام \d+ · x$/, 5, 17);
  });

  it('reaches every alert of the control radar', () => {
    const invoices = many(13, (n) => ({
      id: `i${n}`, number: `F-${n}`, type: 'sale', status: 'confirmed', confirmedBy: 'u', partyId: `p${n}`, partyName: `x${n}`, lines: [],
      issueDateIso: '2026-05-01', grandTotalRial: 100 * n, taxableBaseRial: 100, taxTotalRial: 0, confirmedAt: '2026-05-01T00:00:00Z',
    }));
    const limit = [{ userId: 'u', fullName: 'ناصر', role: 'sales', approvalLimitRial: 10 }];
    render(fa(<GovernanceIntelligencePanel mode="intelligence" workspace={ws({ invoices, userPolicies: limit })} />));
    expectPaged(/F-\d+$/, 5, 13);
  });
});
