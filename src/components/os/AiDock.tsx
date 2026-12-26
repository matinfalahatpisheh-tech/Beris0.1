import { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Bot,
  Camera,
  ChevronDown,
  ChevronUp,
  FileUp,
  LayoutGrid,
  Loader2,
  History,
  Mic,
  ShieldCheck,
  Sparkles,
  Square,
  X,
} from 'lucide-react';

export type AiDockIntent = 'idle' | 'search' | 'transaction' | 'policy';

interface AiDockProps {
  workspaceContextLabel?: string;
  commandInput?: string;
  onCommandInputChange?: (val: string) => void;
  onSubmitCommand?: (text: string) => void;
  commandBusy?: boolean;
  intent?: AiDockIntent;
  intentLabel?: string | null;
  isRecordingVoice: boolean;
  onToggleVoice: () => void;
  onTriggerScanCamera: () => void;
  onTriggerUploadFile?: () => void;
  onOpenAiConversation?: () => void;
  onOpenAiWorkspace?: () => void;
  sidebarCollapsed?: boolean;
  isEn?: boolean;
}

const WAVE_BARS = [
  { delay: '0ms', height: 'h-2' },
  { delay: '140ms', height: 'h-3.5' },
  { delay: '260ms', height: 'h-2.5' },
  { delay: '90ms', height: 'h-4' },
  { delay: '320ms', height: 'h-3' },
  { delay: '180ms', height: 'h-5' },
  { delay: '60ms', height: 'h-3.5' },
  { delay: '280ms', height: 'h-4' },
  { delay: '150ms', height: 'h-3' },
  { delay: '340ms', height: 'h-3.5' },
  { delay: '210ms', height: 'h-2' },
];

interface SmartPromptChip {
  id: string;
  labelFa: string;
  labelEn: string;
  promptFa: string;
  promptEn: string;
  categoryFa: string;
  categoryEn: string;
}

const QUICK_AI_PROMPTS: SmartPromptChip[] = [
  {
    id: 'today_brief',
    labelFa: 'خلاصه امروز کسب‌وکار',
    labelEn: 'Today briefing',
    promptFa: 'خلاصه وضعیت امروز کسب‌وکار، چک‌ها و نقدینگی چطوره؟',
    promptEn: 'How is our business doing today? Summarize cash, checks, and alerts.',
    categoryFa: 'هوشمند',
    categoryEn: 'Pulse',
  },
  {
    id: 'sale_draft',
    labelFa: 'پیش‌نویس فروش نسیه',
    labelEn: 'Credit sale draft',
    promptFa: 'به آقای رضایی ۱۰ جعبه دستکش نسیه بفروش',
    promptEn: 'Sell 10 boxes of gloves on credit to Rezaei',
    categoryFa: 'فروش',
    categoryEn: 'Sales',
  },
  {
    id: 'purchase_draft',
    labelFa: 'پیش‌نویس خرید کالا',
    labelEn: 'Purchase draft',
    promptFa: 'از شرکت پارس ۵ کارتن سرم خرید کن',
    promptEn: 'Purchase 5 cartons of saline from Pars Co',
    categoryFa: 'خرید',
    categoryEn: 'Purchase',
  },
  {
    id: 'checks_due',
    labelFa: 'تحلیل چک‌های سررسید',
    labelEn: 'Due checks summary',
    promptFa: 'چک‌های سررسید این هفته را بررسی کن',
    promptEn: 'Review checks due this week',
    categoryFa: 'مالی',
    categoryEn: 'Finance',
  },
  {
    id: 'policy_rule',
    labelFa: 'تغییر سقف تایید دسترسی',
    labelEn: 'Update approval policy',
    promptFa: 'سقف تایید حسابدار را ۲۰ میلیون کن',
    promptEn: 'Set accountant approval limit to 20M',
    categoryFa: 'سیاست',
    categoryEn: 'Policy',
  },
  {
    id: 'low_stock',
    labelFa: 'کالاهای رو به اتمام',
    labelEn: 'Low stock items',
    promptFa: 'کالاهای رو به اتمام انبار را نشان بده',
    promptEn: 'Show low stock warehouse items',
    categoryFa: 'انبار',
    categoryEn: 'Stock',
  },
];

/**
 * Full Floating Bottom AI Command Console.
 * Features voice waveform visualizer, luminous AI processing feedback,
 * natural-language intent detection, and direct access to all Beris AI tools.
 */
export function AiDock({
  workspaceContextLabel,
  commandInput = '',
  onCommandInputChange,
  onSubmitCommand,
  commandBusy = false,
  intent = 'idle',
  intentLabel = null,
  isRecordingVoice,
  onToggleVoice,
  onTriggerScanCamera,
  onTriggerUploadFile,
  onOpenAiConversation,
  onOpenAiWorkspace,
  sidebarCollapsed = false,
  isEn = false,
}: AiDockProps) {
  const tr = (fa: string, en: string) => (isEn ? en : fa);
  const [minimized, setMinimized] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const hasText = commandInput.trim().length > 0;

  // Close capabilities tray on outside click or Escape
  useEffect(() => {
    if (!trayOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setTrayOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setTrayOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [trayOpen]);

  // Ctrl+J focuses the floating AI command dock.
  // Alt+A opens the dock for quick access to voice, camera and prompt shortcuts.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const wantsFocus =
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'j') ||
        (e.altKey && e.key.toLowerCase() === 'a');
      if (wantsFocus) {
        e.preventDefault();
        setMinimized(false);
        window.setTimeout(() => inputRef.current?.focus(), 0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = commandInput.trim();
    if (!trimmed || commandBusy) return;
    setTrayOpen(false);
    onSubmitCommand?.(trimmed);
  };

  const handlePromptClick = (promptText: string) => {
    onCommandInputChange?.(promptText);
    setTrayOpen(false);
    if (onSubmitCommand && !commandBusy) {
      onSubmitCommand(promptText);
    } else {
      inputRef.current?.focus();
    }
  };

  return (
    <div
      data-testid="beris-ai-dock"
      aria-label={tr('نوار ابزار هوشمند پایین صفحه', 'Bottom AI dock')}
      className={`no-print fixed inset-x-0 md:inset-x-auto md:end-0 ${
        sidebarCollapsed ? 'md:start-[74px]' : 'md:start-[248px]'
      } bottom-[calc(4.75rem+env(safe-area-inset-bottom))] md:bottom-4 z-[35] w-full md:w-auto flex justify-center px-3 sm:px-6 pb-1 pointer-events-none`}
    >
      <div
        ref={containerRef}
        data-ai-state={isRecordingVoice ? 'listening' : commandBusy ? 'thinking' : hasText ? 'ready' : 'idle'}
        className={`pointer-events-auto ai-dock-shell ${
          minimized
            ? 'w-auto'
            : hasText || commandBusy || isRecordingVoice
              ? 'w-full max-w-[640px]'
              : 'w-full max-w-[580px]'
        }`}
      >
      {minimized ? (
        <button
          type="button"
          onClick={() => setMinimized(false)}
          aria-label={tr('باز کردن نوار هوشمند', 'Expand AI dock')}
          className="ai-console-pill ai-console-minimized rounded-full h-9 px-3.5 flex items-center gap-2 text-[11.5px] font-medium cursor-pointer transition-all"
        >
          <Sparkles className="w-3.5 h-3.5 text-white/80" strokeWidth={1.8} />
          <span>{tr('گفتگو', 'Conversation')}</span>
          <ChevronUp className="w-3 h-3 text-white/60" />
        </button>
      ) : (
        <div className="relative flex flex-col items-center gap-2">
          {/* Expandable Full AI Capabilities & Smart Prompts Tray */}
          {trayOpen && (
            <div
              data-testid="ai-capabilities-tray"
              className="w-full max-h-[min(60vh,500px)] overflow-y-auto overscroll-contain rounded-[24px] mac-glass-window border border-[var(--border-hairline)] p-3.5 sm:p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-7 h-7 rounded-full bg-[var(--bg-surface-muted)] text-[var(--text-primary)] flex items-center justify-center shrink-0">
                    <Sparkles className="w-3.5 h-3.5" strokeWidth={1.8} />
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--text-primary)] truncate">
                      {tr('مرکز قابلیت‌های هوشمند بریس', 'Beris AI Capabilities')}
                    </div>
                    <div className="text-[10.5px] text-[var(--text-secondary)] truncate">
                      {workspaceContextLabel
                        ? tr(
                            `فعال روی فضای کاری: ${workspaceContextLabel}`,
                            `Active workspace: ${workspaceContextLabel}`
                          )
                        : tr(
                            'تشخیص خودکار فرمان، پیش‌نویس، تحلیل و قوانین دسترسی',
                            'Auto-detects intents, drafts, analytics & policy rules'
                          )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setTrayOpen(false)}
                  aria-label={tr('بستن پنل قابلیت‌های هوشمند', 'Close AI capabilities tray')}
                  className="w-7 h-7 rounded-full hover:bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] flex items-center justify-center cursor-pointer shrink-0"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Direct AI Modes Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {onOpenAiWorkspace && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrayOpen(false);
                      onOpenAiWorkspace();
                    }}
                    className="p-2.5 rounded-2xl bg-[var(--bg-canvas)]/80 hover:bg-[var(--brand-primary-soft)] border border-[var(--border-hairline)] hover:border-[var(--brand-primary)]/30 text-start transition-colors cursor-pointer group"
                  >
                    <Bot className="w-4 h-4 text-[var(--brand-primary)] mb-1.5" />
                    <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                      {tr('مرکز فرمان AI', 'AI Command Center')}
                    </div>
                    <div className="text-[10px] text-[var(--text-secondary)] truncate">
                      {tr('برنامه‌ریزی و اجرا', 'Plan & execute')}
                    </div>
                  </button>
                )}
                {onOpenAiConversation && (
                  <button
                    type="button"
                    onClick={() => {
                      setTrayOpen(false);
                      onOpenAiConversation();
                    }}
                    className="p-2.5 rounded-2xl bg-[var(--bg-canvas)]/80 hover:bg-[var(--brand-primary-soft)] border border-[var(--border-hairline)] hover:border-[var(--brand-primary)]/30 text-start transition-colors cursor-pointer"
                  >
                    <History className="w-4 h-4 text-[var(--brand-primary)] mb-1.5" />
                    <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                      {tr('گفتگو و تاریخچه', 'Conversation & History')}
                    </div>
                    <div className="text-[10px] text-[var(--text-secondary)] truncate">
                      {tr('پاسخ و مکالمات قبلی', 'Answers & past chats')}
                    </div>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setTrayOpen(false);
                    onTriggerScanCamera();
                  }}
                  className="p-2.5 rounded-2xl bg-[var(--bg-canvas)]/80 hover:bg-[var(--brand-primary-soft)] border border-[var(--border-hairline)] hover:border-[var(--brand-primary)]/30 text-start transition-colors cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-[var(--brand-primary)] mb-1.5" />
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                    {tr('اسکن هوشمند فاکتور', 'Camera OCR Scan')}
                  </div>
                  <div className="text-[10px] text-[var(--text-secondary)] truncate">
                    {tr('خواندن عکس و رسید', 'Scan receipt photo')}
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTrayOpen(false);
                    (onTriggerUploadFile ?? onTriggerScanCamera)();
                  }}
                  className="p-2.5 rounded-2xl bg-[var(--bg-canvas)]/80 hover:bg-[var(--brand-gold-soft)] border border-[var(--border-hairline)] hover:border-[var(--brand-gold)]/30 text-start transition-colors cursor-pointer"
                >
                  <FileUp className="w-4 h-4 text-[var(--brand-gold)] mb-1.5" />
                  <div className="text-[11px] font-semibold text-[var(--text-primary)]">
                    {tr('تحلیل تصویر یا PDF', 'Analyze Image/PDF')}
                  </div>
                  <div className="text-[10px] text-[var(--text-secondary)] truncate">
                    {tr('استخراج خودکار سند', 'Extract document')}
                  </div>
                </button>
              </div>

              {/* Clickable Real Natural-Language Prompts */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[10.5px] font-semibold text-[var(--text-secondary)] px-1">
                  <span>{tr('نمونه فرمان‌های آماده (کلیک برای اجرا)', 'Ready commands (click to run)')}</span>
                  <span className="inline-flex items-center gap-1 text-[10px]">
                    <ShieldCheck className="w-3 h-3 text-[var(--status-success)]" />
                    <span>{tr('نیاز به تأیید انسانی', 'Human-approved')}</span>
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_AI_PROMPTS.map((chip) => (
                    <button
                      key={chip.id}
                      type="button"
                      onClick={() => handlePromptClick(isEn ? chip.promptEn : chip.promptFa)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full bg-[var(--bg-canvas)] hover:bg-[var(--brand-primary-soft)] border border-[var(--border-hairline)] hover:border-[var(--brand-primary)]/35 text-[11px] text-[var(--text-primary)] transition-colors cursor-pointer"
                    >
                      <span className="text-[10px] font-semibold text-[var(--brand-primary)]">
                        {isEn ? chip.categoryEn : chip.categoryFa}
                      </span>
                      <span>{isEn ? chip.labelEn : chip.labelFa}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Active Dynamic Island chip — visible only while listening or thinking. */}
          {(isRecordingVoice || commandBusy) && (
            <div
              data-testid="ai-dynamic-island"
              data-state={isRecordingVoice ? 'listening' : 'thinking'}
              aria-live="polite"
              className="ai-dynamic-island inline-flex items-center justify-center gap-2 px-3.5 py-1.5 rounded-full text-[11px] font-medium"
            >
              {isRecordingVoice ? (
                <>
                  <span className="ai-dynamic-island-dot ai-dynamic-island-dot-live" />
                  <span>{tr('در حال شنیدن', 'Listening')}</span>
                  <span aria-hidden="true" className="flex items-center gap-[2.5px] h-3">
                    {WAVE_BARS.slice(2, 7).map((bar, idx) => (
                      <span
                        key={idx}
                        style={{ animationDelay: bar.delay }}
                        className="ai-wave-bar w-[2px] h-3 rounded-full bg-white/90"
                      />
                    ))}
                  </span>
                </>
              ) : (
                <>
                  <span className="ai-dynamic-island-dot" />
                  <span>{tr('در حال بررسی درخواست', 'Working on your request')}</span>
                  <span aria-hidden="true" className="ai-dynamic-island-loader" />
                </>
              )}
            </div>
          )}

          {/* Main Floating Obsidian Dynamic Island Capsule */}
          <div className="w-full">
            <form
              onSubmit={handleSubmit}
              className={`ai-console-pill rounded-full h-[52px] sm:h-[54px] px-1.5 sm:px-2 flex items-center gap-1 sm:gap-1.5 ${
                isRecordingVoice ? 'ai-console-recording' : ''
              } ${commandBusy ? 'ai-console-busy ai-glass-sheen' : ''}`}
            >
              {/* Start: compact crisp utility icons */}
              <div className="flex items-center gap-0.5 shrink-0">
                <button
                  type="button"
                  onClick={onToggleVoice}
                  aria-label={
                    isRecordingVoice
                      ? tr('توقف ضبط صدا', 'Stop recording')
                      : tr('دستور صوتی', 'Voice command')
                  }
                  title={
                    isRecordingVoice
                      ? tr('توقف ضبط صدا', 'Stop recording')
                      : tr('دستور صوتی', 'Voice command')
                  }
                  className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                    isRecordingVoice
                      ? 'bg-rose-500 text-white'
                      : 'text-white/65 hover:text-white hover:bg-white/10'
                  }`}
                >
                  {isRecordingVoice ? (
                    <Square className="w-3 h-3 fill-current" />
                  ) : (
                    <Mic className="w-[16px] h-[16px]" strokeWidth={1.75} />
                  )}
                </button>

                <button
                  type="button"
                  onClick={onTriggerScanCamera}
                  aria-label={tr('اسکن فوری با دوربین', 'Quick camera scan')}
                  title={tr('اسکن فوری با دوربین', 'Quick camera scan')}
                  className="w-8 h-8 sm:w-9 sm:h-9 rounded-full text-white/60 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  <Camera className="w-[16px] h-[16px]" strokeWidth={1.75} />
                </button>

                <button
                  type="button"
                  onClick={onTriggerUploadFile ?? onTriggerScanCamera}
                  aria-label={tr('آپلود تصویر یا فایل PDF', 'Upload image or PDF')}
                  title={tr('آپلود تصویر یا فایل PDF', 'Upload image or PDF')}
                  className="w-8 h-8 rounded-full text-white/60 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  <FileUp className="w-[15px] h-[15px]" strokeWidth={1.75} />
                </button>

                {onOpenAiConversation && (
                  <button
                    type="button"
                    onClick={onOpenAiConversation}
                    aria-label={tr('گفتگو و تاریخچه', 'Conversation and history')}
                    title={tr('گفتگو و تاریخچه', 'Conversation and history')}
                    className="w-8 h-8 rounded-full text-white/60 hover:text-white hover:bg-white/10 flex items-center justify-center shrink-0 cursor-pointer transition-colors"
                  >
                    <History className="w-[15px] h-[15px]" strokeWidth={1.75} />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setTrayOpen((v) => !v)}
                  aria-label={tr('قابلیت‌ها و فرمان‌های آماده هوشمند', 'AI capabilities & prompts')}
                  aria-expanded={trayOpen}
                  title={tr('قابلیت‌ها و فرمان‌های آماده هوشمند', 'AI capabilities & prompts')}
                  className={`hidden sm:flex w-8 h-8 rounded-full items-center justify-center shrink-0 cursor-pointer transition-colors ${
                    trayOpen
                      ? 'bg-white/16 text-white'
                      : 'text-white/60 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <LayoutGrid className="w-[15px] h-[15px]" strokeWidth={1.75} />
                </button>
              </div>

              <span aria-hidden="true" className="w-px h-4 bg-white/12 mx-0.5 shrink-0" />

              {/* Center: monochrome wave | calm progress | minimal prompt input */}
              <div className="flex-1 min-w-0 flex items-center px-1.5">
                {isRecordingVoice ? (
                  <div
                    data-testid="ai-voice-waveform"
                    className="w-full flex items-center justify-center gap-2.5"
                  >
                    <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-white whitespace-nowrap shrink-0">
                      <span className="ai-orb-pulse w-1.5 h-1.5 rounded-full bg-rose-400" />
                      <span className="hidden sm:inline">{tr('در حال شنیدن…', 'Listening…')}</span>
                    </span>
                    <div
                      aria-hidden="true"
                      className="flex items-center justify-center gap-[3.5px] h-5"
                    >
                      {WAVE_BARS.map((bar, idx) => (
                        <span
                          key={idx}
                          style={{ animationDelay: bar.delay }}
                          className={`ai-wave-bar w-[2px] ${bar.height} rounded-full bg-white/85`}
                        />
                      ))}
                    </div>
                  </div>
                ) : commandBusy ? (
                  <div
                    data-testid="ai-processing-fx"
                    className="w-full flex items-center gap-2.5 min-w-0"
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-white/85 ai-orb-pulse shrink-0" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-[12px] font-medium truncate ai-text-shimmer">
                        {tr('در حال تحلیل و اجرا…', 'Analyzing & executing…')}
                      </div>
                      <div className="h-[1.5px] w-full max-w-[180px] rounded-full bg-white/12 overflow-hidden">
                        <div className="h-full w-full ai-progress-track" />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="w-full flex items-center gap-1.5 min-w-0">
                    <input
                      ref={inputRef}
                      type="text"
                      value={commandInput}
                      onChange={(e) => onCommandInputChange?.(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && hasText) {
                          onCommandInputChange?.('');
                        }
                      }}
                      aria-label={tr(
                        'کنسول فرمان هوش مصنوعی',
                        'AI command console'
                      )}
                      placeholder={tr(
                        'از بریس بپرسید یا کاری بخواهید…',
                        'Ask Beris anything…'
                      )}
                      className="w-full min-w-0 bg-transparent text-[13px] text-white placeholder:text-white/45 py-1.5 focus:outline-none"
                    />
                    {hasText && (
                      <button
                        type="button"
                        onClick={() => {
                          onCommandInputChange?.('');
                          inputRef.current?.focus();
                        }}
                        aria-label={tr('پاک کردن دستور', 'Clear command')}
                        className="w-6 h-6 rounded-full hover:bg-white/12 text-white/55 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* End: crisp circular ArrowUp send trigger + subtle minimize */}
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="submit"
                  disabled={!hasText || commandBusy || isRecordingVoice}
                  aria-label={tr('اجرای دستور هوش مصنوعی', 'Execute AI command')}
                  title={tr('اجرای دستور هوش مصنوعی', 'Execute AI command')}
                  className={`ai-send-btn w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                    commandBusy
                      ? 'bg-white/16 text-white cursor-wait'
                      : hasText && !isRecordingVoice
                        ? 'bg-white text-[#0d0f14] hover:bg-white/90 shadow-sm cursor-pointer'
                        : 'bg-white/10 text-white/35 cursor-not-allowed'
                  }`}
                >
                  {commandBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                  ) : (
                    <ArrowUp className="w-4 h-4 shrink-0" strokeWidth={2.25} />
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setTrayOpen(false);
                    setMinimized(true);
                  }}
                  aria-label={tr('جمع کردن نوار هوشمند', 'Minimize AI dock')}
                  title={tr('جمع کردن نوار هوشمند', 'Minimize AI dock')}
                  className="hidden sm:flex w-7 h-7 rounded-full hover:bg-white/10 text-white/45 hover:text-white/85 items-center justify-center shrink-0 cursor-pointer transition-colors"
                >
                  <ChevronDown className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </div>
  );
}
