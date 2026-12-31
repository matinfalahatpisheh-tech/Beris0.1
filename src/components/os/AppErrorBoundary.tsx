import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** What "load again" does. Defaults to reloading the page. */
  onReload?: () => void;
}

/**
 * The last line of defence: if a screen throws while drawing, the person sees a plain message and
 * one way to carry on, never a blank window (Nielsen: help people recognise and recover from errors).
 * The error itself goes to the console for whoever supports the installation; nothing internal is
 * shown. Nothing recorded is at risk: a drawing error happens in the browser, after the server saved.
 */
export class AppErrorBoundary extends Component<Props, { broken: boolean }> {
  state = { broken: false };

  static getDerivedStateFromError(): { broken: boolean } {
    return { broken: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Beris: a screen failed to draw', error, info.componentStack);
  }

  render(): ReactNode {
    if (!this.state.broken) return this.props.children;
    const reload = this.props.onReload ?? (() => window.location.reload());
    return (
      <div dir="rtl" className="min-h-screen spatial-backdrop flex items-center justify-center p-6">
        <div role="alert" className="glass-card max-w-md w-full p-6 space-y-4 text-center">
          <h1 className="text-lg font-bold text-[var(--text-primary)]">این صفحه باز نشد</h1>
          <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
            هنگام نمایش این صفحه مشکلی پیش آمد. چیزی از اطلاعات ثبت‌شده از بین نرفته است؛ با بارگذاری دوباره به برنامه برمی‌گردید.
          </p>
          <button
            type="button"
            onClick={reload}
            className="min-h-[44px] px-6 rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer"
          >
            بارگذاری دوباره
          </button>
        </div>
      </div>
    );
  }
}
