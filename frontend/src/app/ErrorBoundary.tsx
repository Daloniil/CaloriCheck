import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw } from 'lucide-react';
import { Button } from '@/shared/ui/button';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false };

  static getDerivedStateFromError(): State {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('CaloriCheck UI error:', error, info);
  }

  private handleHardReload = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if ('caches' in window) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } finally {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-6">
        <div className="w-full max-w-xs rounded-xl border border-border bg-card p-5 text-center space-y-4">
          <div className="space-y-1.5">
            <h1 className="text-base font-semibold text-foreground">Доступно обновление</h1>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Интерфейс устарел или произошёл сбой. Нажми кнопку ниже, чтобы обновить приложение.
            </p>
          </div>
          <Button className="w-full" onClick={() => void this.handleHardReload()}>
            <RefreshCw className="h-4 w-4" />
            Обновить приложение
          </Button>
        </div>
      </div>
    );
  }
}
