# توکن‌های طراحی بریس (Beris Design Tokens)

این سند مقادیر فعلی سیستم طراحی بصری برنامهٔ **بریس (Beris)** را بر اساس فایل `src/index.css` ثبت می‌کند. منبع حقیقت خود CSS است؛ اگر مقداری تغییر کرد، این سند باید با آن هم‌گام شود.
آخرین هم‌گام‌سازی با `src/index.css`: ۲۰۲۶-۱۲-۲۸.

---

## ۱. پالت رنگی تم روشن (`:root`)

| توکن CSS | مقدار | کاربرد |
|---|---|---|
| `--bg-canvas` | `#F2F2F7` | پس‌زمینهٔ اصلی بوم برنامه |
| `--bg-surface` | `rgba(255, 255, 255, 0.76)` | سطح نیمه‌شفاف کارت‌ها و پنل‌ها |
| `--bg-surface-solid` | `#FFFFFF` | سطح کاملاً مات (جایگزین سطوح شیشه‌ای) |
| `--bg-surface-muted` | `rgba(118, 118, 128, 0.12)` | دکمه‌های خنثی، تب‌ها و المان‌های ثانویه |
| `--bg-glass` | `rgba(255, 255, 255, 0.74)` | سطح شیشه‌ای نوار بالا و منوها |
| `--bg-glass-strong` | `rgba(255, 255, 255, 0.84)` | شیشهٔ پررنگ‌تر (مثلاً `.glass-pill`) |
| `--header-frost` | `rgba(242, 242, 247, 0.82)` | پس‌زمینهٔ یخ‌زدهٔ هدر |
| `--header-fade` | `rgba(242, 242, 247, 0.72)` | محو شدن زیر هدر |
| `--border-hairline` | `rgba(15, 23, 42, 0.08)` | حاشیهٔ ظریف کارت‌ها و جداکننده‌ها |
| `--border-specular` | `rgba(255, 255, 255, 0.7)` | لبهٔ براق شیشه |
| `--text-primary` | `#111318` | متن اصلی و تیترها |
| `--text-secondary` | `#5C6270` | متن توضیحی (کنتراست ۶٫۱:۱ روی سطح سفید) |
| `--text-tertiary` | `#686E7C` | متن کم‌اهمیت‌تر؛ کنتراست ۵٫۱:۱ روی `#FFFFFF` و ۴٫۶:۱ روی بوم |
| `--brand-primary` | `#0B877A` | رنگ اصلی برند (فیروزه‌ای) |
| `--brand-primary-hover` | `#086F64` | حالت هاور دکمه‌های اصلی |
| `--brand-primary-soft` | `rgba(11, 135, 122, 0.12)` | پس‌زمینهٔ نرم وضعیت فعال و برند |
| `--backdrop-glow-a` / `-b` | `rgba(11, 135, 122, 0.11)` / `rgba(185, 130, 30, 0.06)` | درخشش پس‌زمینهٔ `.spatial-backdrop` |
| `--brand-gold` | `#B9821E` | رنگ تاکیدی طلایی |
| `--brand-gold-soft` | `rgba(185, 130, 30, 0.12)` | پس‌زمینهٔ نرم طلایی |
| `--status-success` | `#1E7E45` | موفق / تسویه / آنلاین |
| `--status-warning` | `#A36100` | هشدار / در انتظار بررسی |
| `--status-danger` | `#C03025` | خطا / برگشتی / ریسک بالا |
| `--shadow-glass` | `0 1px 2px rgba(15,23,42,.04), 0 12px 32px rgba(15,23,42,.07)` | سایهٔ کارت |
| `--shadow-float` | `0 8px 30px rgba(15,23,42,.10), 0 1px 3px rgba(15,23,42,.05)` | سایهٔ سطوح شناور |

## ۲. پالت رنگی تم تیره (`.dark`)

| توکن CSS | مقدار |
|---|---|
| `--bg-canvas` | `#050508` |
| `--bg-surface` | `rgba(22, 24, 34, 0.72)` |
| `--bg-surface-solid` | `#11131B` |
| `--bg-surface-muted` | `rgba(255, 255, 255, 0.09)` |
| `--bg-glass` | `rgba(18, 20, 30, 0.72)` |
| `--bg-glass-strong` | `rgba(20, 22, 32, 0.84)` |
| `--header-frost` / `--header-fade` | `rgba(8, 9, 14, 0.80)` / `rgba(8, 9, 14, 0.68)` |
| `--border-hairline` | `rgba(255, 255, 255, 0.09)` |
| `--border-specular` | `rgba(255, 255, 255, 0.12)` |
| `--text-primary` | `#F5F6FA` |
| `--text-secondary` | `#98A0B3` (کنتراست ۷٫۱:۱ روی `#11131B`) |
| `--text-tertiary` | `#838BA0` (کنتراست ۵٫۴:۱ روی `#11131B`) |
| `--brand-primary` | `#2DD4BF` |
| `--brand-primary-hover` | `#14B8A6` |
| `--brand-primary-soft` | `rgba(45, 212, 191, 0.15)` |
| `--backdrop-glow-a` / `-b` | `rgba(45, 212, 191, 0.14)` / `rgba(245, 184, 65, 0.065)` |
| `--brand-gold` | `#F5B841` |
| `--brand-gold-soft` | `rgba(245, 184, 65, 0.15)` |
| `--status-success` | `#34D399` |
| `--status-warning` | `#FBBF24` |
| `--status-danger` | `#F87171` |
| `--shadow-glass` | `0 1px 2px rgba(0,0,0,.45), 0 16px 38px rgba(0,0,0,.44)` |
| `--shadow-float` | `0 12px 36px rgba(0,0,0,.55), 0 0 0 1px rgba(255,255,255,.06)` |

## ۳. پالت‌های تاکید (`data-accent`)

با گذاشتن `data-accent="…"` روی ریشه یا یک زیردرخت، توکن‌های `--brand-primary`، `--brand-primary-hover`، `--brand-primary-soft` و درخشش پس‌زمینه (`--backdrop-glow-a/-b`) عوض می‌شوند. هر پالت نسخهٔ تیره هم دارد (`.dark [data-accent]`). در حال حاضر **۱۰ پالت** در `src/index.css` تعریف شده است:

| `data-accent` | `--brand-primary` روشن | `--brand-primary` تیره |
|---|---|---|
| `teal` (پیش‌فرض) | `#0B877A` | `#2DD4BF` |
| `indigo` | `#4F46E5` | `#818CF8` |
| `emerald` | `#059669` | `#34D399` |
| `sky` | `#0284C7` | `#38BDF8` |
| `violet` | `#7C3AED` | `#A78BFA` |
| `amber` | `#B45309` | `#FBBF24` |
| `rose` | `#BE123C` | `#FB7185` |
| `cobalt` | `#2563EB` | `#60A5FA` |
| `plum` | `#A21CAF` | `#E879F9` |
| `cyan` | `#0E7490` | `#22D3EE` |

## ۴. تایپوگرافی و اعداد
- **فونت اصلی:** `'Vazirmatn', -apple-system, BlinkMacSystemFont, 'SF Pro Text', system-ui, sans-serif`
- **تراز ستونی اعداد:** `font-feature-settings: "tnum" 1` و کلاس `.tabular-nums` برای مبالغ ریال/تومان و تاریخ‌ها.
- **جهت‌چینی پیش‌فرض:** فارسی راست‌به‌چپ (`dir="rtl"`)، پشتیبانی دوزبانه (`dir="ltr"` در حالت انگلیسی). برای فاصله و تراز از کلاس‌های منطقی (`ms-`/`me-`/`ps-`/`pe-`/`text-start`/`text-end`) استفاده شود.

## ۵. کارت‌ها و سطوح شیشه‌ای (`src/index.css`)
- **`.soft-card` / `.glass-card`:** `border-radius: 22px`، پس‌زمینهٔ `--bg-surface`، حاشیهٔ `--border-hairline`، سایهٔ `--shadow-glass`. کارت‌های محتوا بلور ندارند (تست `mac_glass_performance` این را حفظ می‌کند).
- **`.frosted-surface`:** `--bg-glass` با `backdrop-filter: blur(22px) saturate(170%)` (در صورت پشتیبانی مرورگر؛ وگرنه `--bg-surface-solid`).
- **`.glass-pill`:** `--bg-glass-strong` با بلور ۱۸px.
- **`.sidebar-rail`:** گرادیان شیشه‌ای با بلور ۳۶px.
- **`.header-frosted` و `.header-island-wrap`:** هدر چسبان؛ بلور هدر فقط یک‌بار اعمال می‌شود و `.beris-top-island` داخل آن بلور جداگانه ندارد.
- **`.mac-glass-window`:** پنجرهٔ شناور با بلور ۲۸px.
- **`.beris-live-capsule` و `.ai-inline-panel`:** کپسول و پنل تیرهٔ دستیار با بلور ۲۶ تا ۳۲px.
- **`.ai-console-pill`:** گولهٔ دستیار پایین صفحه (`.ai-dock-shell` پوستهٔ آن است).
- **`.girih-subtle-bg`:** الگوی هندسی بسیار ملایم گره‌چینی با گرادیانت فیروزه‌ای و طلایی.
- **`.spatial-backdrop`:** پس‌زمینهٔ فضایی بر پایهٔ `--backdrop-glow-a/-b`.

## ۶. دسترس‌پذیری، عملکرد و چاپ
- `@media (prefers-reduced-motion: reduce)`: انیمیشن‌های دستیار و کپسول خاموش می‌شوند؛ نوار شمارش معکوس «واگرد» (`.capsule-undo-bar`) مخفی می‌شود.
- `@media (prefers-reduced-transparency: reduce)`: `.frosted-surface`، `.glass-pill`، `.sidebar-rail`، `.mac-glass-window`، `.header-frosted`، `.header-island-wrap` و `.beris-top-island` مات (`--bg-surface-solid`) و بدون `backdrop-filter` می‌شوند؛ کپسول و پنل دستیار هم پس‌زمینهٔ مات دارند.
- `@media (max-width: 640px)`: شعاع بلور سطوح همیشه‌روشن (هدر، ریل کناری، `.frosted-surface`، `.glass-pill`) حداکثر ۱۲px است.
- `will-change` دائمی روی سطوح شیشه‌ای و نوار موج استفاده نمی‌شود.
- `@media print` و کلاس `.no-print`.
