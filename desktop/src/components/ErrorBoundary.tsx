// A crash in one page must not blank the whole window (player, queue and sidebar keep working).
import { Component, type ReactNode } from "react";

export class ErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { error: Error | null; key: string }> {
  state = { error: null as Error | null, key: this.props.resetKey };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(p: { resetKey: string }, s: { key: string }) {
    return p.resetKey !== s.key ? { error: null, key: p.resetKey } : null;
  }

  componentDidCatch(error: Error) {
    console.error("page crashed:", error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="px-6 pt-6">
        <h1 className="font-display text-2xl font-semibold">Страница не открылась</h1>
        <p className="mt-2 text-sm text-muted">
          Скорее всего, интерфейс новее, чем запущенный Core. Перезапусти приложение (закрой окно и снова <code>make dev</code>).
        </p>
        <pre className="mt-4 max-w-full overflow-auto rounded-sm bg-surface-2 p-3 text-xs text-faint">{String(this.state.error.message)}</pre>
        <button className="mt-4 rounded-full bg-surface-3 px-4 py-1.5 text-sm hover:bg-surface-2" onClick={() => this.setState({ error: null })}>
          Попробовать снова
        </button>
      </div>
    );
  }
}
