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
- **`.soft-card` / `.glass-card`:** `border-radius: var(--radius-lg)`، پس‌زمینهٔ `--bg-surface`، حاشیهٔ `--border-hairline`، سایهٔ `--shadow-resting`. کارت‌های محتوا بلور ندارند (تست `mac_glass_performance` این را حفظ می‌کند).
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

## ۷. حرکت (Motion)
منبع حقیقت فنرها ماژول `src/lib/motion.ts` است؛ زمان‌بندی‌های پراکنده (مثل `duration: 0.18` یا `stiffness/damping` دستی) استفاده نشود.

| نام | مقدار | کی استفاده شود |
|---|---|---|
| `spring.default` | `{ type: 'spring', bounce: 0, duration: 0.4 }` | بیشتر رابط: پنل‌ها، شیت‌ها، جزیره، ورود سطوح |
| `spring.snappy` | `{ type: 'spring', bounce: 0, duration: 0.28 }` | المان کوچک: سوییچ، تیک، نشانگر لغزان |
| `spring.momentum` | `{ type: 'spring', bounce: 0.18, duration: 0.42 }` | **فقط** پس از رها کردن درگ/فلیک کاربر |
| `exitFast` | `duration: 0.14` | خروج سطوح (حداکثر ۱۶۰ms)، از همان مسیر ورود |
| `reducedFade` | `duration: 0.15` خطی | جایگزین فنر وقتی `prefers-reduced-motion` فعال است |
| `materialise(reduced, { blur })` | `opacity 0→1` + `scale 0.98→1` (+ `blur(8px)→0` فقط روی سطوح شیشه‌ای کوچک) | ورود/خروج مودال، شیت، پنل. در کاهش حرکت فقط `opacity` |
| `projectMomentum(v)` / `rubberband(x, dim)` | تابع | تصمیم بستن شیت از روی نقطهٔ پیش‌بینی‌شده؛ مقاومت لاستیکی بالاتر از موقعیت باز |

متغیرهای CSS: `--ease-out-soft: cubic-bezier(0.22, 1, 0.36, 1)`، `--press-duration: 100ms`، `--fade-fast: 120ms`.

- **بازخورد لمس:** هر `button`، `[role="button"]` و `a` که غیرفعال نباشد هنگام فشردن (`:active`) `scale(0.97)` در ۱۰۰ms می‌گیرد؛ فقط خود عنصر فشرده‌شده (نه والدینش). برای عنصری که ترنسفورم خودش را با `motion` می‌چرخاند کلاس `.no-press` بگذارید. در کاهش حرکت به‌جای مقیاس، کدر شدن (`opacity: 0.7`) اعمال می‌شود.
- ورود: بدون جهش (bounce) برای چیزی که فقط ظاهر می‌شود. پنل‌های کناری از لبهٔ **پایان درون‌خطی** (چپ در RTL، راست در LTR) می‌لغزند و همان‌جا برمی‌گردند.
- شیت‌های لمسی (`GlassSheet`): درگ ۱‌به‌۱ با Pointer Events و pointer capture؛ تصمیم بستن از نقطهٔ پیش‌بینی‌شده (آستانه ۳۵٪ ارتفاع)؛ فلیک سریع حتی کوتاه می‌بندد؛ بالاتر از موقعیت باز لاستیکی می‌شود.
- هیچ انیمیشن بی‌پایانی هنگام بیکاری اضافه نشده است؛ در کاهش حرکت همهٔ انیمیشن‌های CSS یک‌بار و کوتاه اجرا می‌شوند.

## ۸. شعاع (Radius)
| توکن | مقدار | کاربرد |
|---|---|---|
| `--radius-sm` | `10px` | چیپ، فیلد کوچک، دکمهٔ آیکونی |
| `--radius-md` | `14px` | دکمه، ورودی، ردیف قابل لمس |
| `--radius-lg` | `20px` | کارت محتوا (`.soft-card`/`.glass-card`) |
| `--radius-xl` | `28px` | شیت، پنل و پنجرهٔ شناور (`.mac-glass-window`) |
| `--radius-pill` | `999px` | قرص، جزیره، نشان |

قاعده: شعاع داخلی = شعاع بیرونی − فاصلهٔ داخلی (padding).

## ۹. ارتفاع/سایه (Elevation)
فقط دو سطح؛ `--shadow-glass` و `--shadow-float` قدیمی برای سازگاری می‌مانند ولی در کد جدید استفاده نشود.

| توکن | روشن | تیره | کاربرد |
|---|---|---|---|
| `--shadow-resting` | `0 1px 2px rgba(15,23,42,.04), 0 8px 24px rgba(15,23,42,.06)` | `0 1px 2px rgba(0,0,0,.45), 0 12px 32px rgba(0,0,0,.40)` | کارت و سطح محتوا |
| `--shadow-floating` | `0 4px 16px rgba(15,23,42,.08), 0 28px 64px -18px rgba(15,23,42,.24)` | `0 6px 20px rgba(0,0,0,.42), 0 32px 80px -18px rgba(0,0,0,.72)` | عنصر شناور: شیت، پنل، جزیره، `.glass-pill`، `.mac-glass-window` |
| `--edge-highlight` | `inset 0 1px 0 rgba(255,255,255,.85)` | `inset 0 1px 0 rgba(255,255,255,.12)` | لبهٔ روشن بالایی؛ همراه سایهٔ شناور: `box-shadow: var(--edge-highlight), var(--shadow-floating)` |

## ۱۰. فاصله‌گذاری (Spacing)
شبکهٔ ۴ نقطه‌ای: `--space-2: 8px`، `--space-3: 12px`، `--space-4: 16px`، `--space-6: 24px`، `--space-8: 32px`، `--space-12: 48px`. فاصلهٔ کناری صفحه و بین بخش‌ها فقط از همین مقادیر؛ دور عنوان صفحه و بین بخش‌ها فضای بیشتر (`--space-8`/`--space-12`).

## ۱۱. مقیاس تایپ (Type scale)
| اندازه | ارتفاع خط | توکن‌ها | کاربرد |
|---|---|---|---|
| 12 | 16 | `--fs-12` / `--lh-12` | برچسب بخش، متن کمکی |
| 13 | 18 | `--fs-13` / `--lh-13` | متن ثانویه، ردیف فشرده |
| 15 | 22 | `--fs-15` / `--lh-15` | متن اصلی |
| 17 | 24 | `--fs-17` / `--lh-17` | عنوان ردیف/کارت |
| 20 | 28 | `--fs-20` / `--lh-20` | عنوان بخش |
| 28 | 36 | `--fs-28` / `--lh-28` | عنوان صفحه (موبایل)، عدد کلیدی |
| 34 | 44 | `--fs-34` / `--lh-34` | عنوان صفحه (دسکتاپ) |

وزن‌ها: ۴۰۰/۵۰۰/۶۰۰؛ ۷۰۰ فقط برای عنوان صفحه.

- **`.screen-title`:** `clamp(28px, 1.2vw + 22px, 34px)`، وزن ۷۰۰، `text-wrap: balance`. برای فارسی `line-height: 1.3` و **بدون فاصلهٔ منفی حروف** (حروف وصل‌شدهٔ وزیرمتن با tracking منفی به هم می‌چسبند)؛ فقط در `:lang(en)` / `dir="ltr"` مقدار `letter-spacing: -0.022em` و `line-height: 1.15` اعمال می‌شود.
- **`.scroll-edge-fade`:** محو شدن ۱۶px بالا و پایین ظرف اسکرول با `mask-image` (به‌جای خط جداکنندهٔ سخت)؛ روی خود ظرف اسکرول بگذارید، نه روی سطحی که پس‌زمینه دارد.
- **`.overlay-scrim` / `.overlay-surface`:** ورود یک‌باره (fade و scale 0.98→1) برای مودال‌هایی که با کتابخانهٔ motion کنترل نمی‌شوند. `.scrim-blur` روی پرده‌هایی که بلور دارند تا در `prefers-reduced-transparency` بلور حذف شود.
