import { useId, useState, type FormEvent } from 'react';
import type { RoleId } from '../engine/osContracts.ts';

export interface NewUserInput {
  name: string;
  phoneOrEmail: string;
  role: RoleId;
  password: string;
  warehouseIds: string[];
}

const FIELD = 'w-full min-h-[40px] px-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]';
const LABEL = 'block text-[var(--text-secondary)] mb-1';
const SUBMIT =
  'min-h-[40px] px-5 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white font-semibold whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50';
/** Roles whose work is limited to the warehouses assigned to them. */
const WAREHOUSE_ROLES = new Set<RoleId>(['warehouse', 'buyer', 'sales', 'medical_plugin']);

function useSubmit() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (e: FormEvent, action: () => Promise<void>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'عملیات انجام نشد.');
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

export function AddUserForm({
  roles,
  warehouses,
  signInUrl,
  onCreateUser,
}: {
  roles: Array<{ id: RoleId; label: string }>;
  warehouses: Array<{ id: string; name: string }>;
  signInUrl?: string;
  onCreateUser: (input: NewUserInput) => Promise<void>;
}) {
  const id = useId();
  const [name, setName] = useState('');
  const [phoneOrEmail, setPhoneOrEmail] = useState('');
  const [role, setRole] = useState<RoleId>('sales');
  const [password, setPassword] = useState('');
  const [warehouseIds, setWarehouseIds] = useState<string[]>([]);
  const { busy, error, run } = useSubmit();
  const picksWarehouse = warehouses.length > 1 && WAREHOUSE_ROLES.has(role);

  return (
    <form
      aria-label="افزودن همکار"
      onSubmit={(e) =>
        run(e, async () => {
          await onCreateUser({
            name,
            phoneOrEmail,
            role,
            password,
            warehouseIds: picksWarehouse ? warehouseIds : warehouses.map((w) => w.id),
          });
          setName('');
          setPhoneOrEmail('');
          setPassword('');
          setWarehouseIds([]);
        })
      }
      className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs pt-4 border-t border-[var(--border-hairline)]"
    >
      <h3 className="sm:col-span-2 lg:col-span-4 text-sm font-semibold">افزودن همکار</h3>
      <div>
        <label htmlFor={`${id}-name`} className={LABEL}>نام همکار</label>
        <input id={`${id}-name`} required value={name} onChange={(e) => setName(e.target.value)} className={FIELD} />
      </div>
      <div>
        <label htmlFor={`${id}-login`} className={LABEL}>موبایل یا ایمیل</label>
        <input id={`${id}-login`} required value={phoneOrEmail} onChange={(e) => setPhoneOrEmail(e.target.value)} className={FIELD} />
      </div>
      <div>
        <label htmlFor={`${id}-role`} className={LABEL}>نقش همکار</label>
        <select id={`${id}-role`} value={role} onChange={(e) => setRole(e.target.value as RoleId)} className={FIELD}>
          {roles.map((r) => (
            <option key={r.id} value={r.id}>{r.label}</option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-pass`} className={LABEL}>رمز موقت</label>
        <input
          id={`${id}-pass`}
          type="password"
          autoComplete="new-password"
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={FIELD}
        />
      </div>
      {picksWarehouse && (
        <fieldset className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center gap-4">
          <legend className={LABEL}>انبارهای همکار</legend>
          {warehouses.map((w) => (
            <label key={w.id} className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={warehouseIds.includes(w.id)}
                onChange={() =>
                  setWarehouseIds((prev) => (prev.includes(w.id) ? prev.filter((x) => x !== w.id) : [...prev, w.id]))
                }
              />
              <span>{w.name}</span>
            </label>
          ))}
        </fieldset>
      )}
      <div className="sm:col-span-2 lg:col-span-4 flex flex-wrap items-center justify-between gap-3">
        <span className={error ? 'text-[var(--status-danger)]' : 'text-[var(--text-secondary)]'} role={error ? 'alert' : undefined}>
          {error ?? 'رمز موقت را به همکار بدهید؛ در اولین ورود باید رمز خودش را تعیین کند.'}
        </span>
        <button type="submit" disabled={busy} className={SUBMIT}>
          {busy ? 'در حال افزودن...' : 'افزودن همکار'}
        </button>
      </div>
      {signInUrl && (
        <p className="sm:col-span-2 lg:col-span-4 text-[var(--text-secondary)]">
          نشانی ورود همکار: <bdi dir="ltr" className="select-all break-all">{signInUrl}</bdi>
        </p>
      )}
    </form>
  );
}

export function ResetPasswordForm({ name, onReset }: { name: string; onReset: (password: string) => Promise<void> }) {
  const id = useId();
  const [password, setPassword] = useState('');
  const { busy, error, run } = useSubmit();
  return (
    <form
      aria-label="بازنشانی رمز"
      onSubmit={(e) =>
        run(e, async () => {
          await onReset(password);
          setPassword('');
        })
      }
      className="flex flex-wrap items-end gap-3 text-xs pt-4 border-t border-[var(--border-hairline)]"
    >
      <div className="flex-1 min-w-[200px]">
        <label htmlFor={`${id}-pass`} className={LABEL}>رمز موقت تازه برای {name}</label>
        <input
          id={`${id}-pass`}
          type="password"
          autoComplete="new-password"
          required
          minLength={6}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={FIELD}
        />
      </div>
      <button type="submit" disabled={busy} className={SUBMIT}>
        {busy ? 'در حال ثبت...' : 'بازنشانی رمز و خروج از همه دستگاه‌ها'}
      </button>
      {error && <p role="alert" className="w-full text-[var(--status-danger)]">{error}</p>}
    </form>
  );
}
