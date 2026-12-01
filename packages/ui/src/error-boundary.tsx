import { Component, type ErrorInfo, type ReactNode } from 'react';
import { ErrorPage } from './error-page.js';

export interface AppErrorBoundaryProps {
  children: ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
  onReload?: () => void;
}

interface AppErrorBoundaryState {
  error: Error | null;
}

/** 共享 React 渲染异常边界，捕获未处理渲染异常并兜底为 500 错误页 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): AppErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <ErrorPage
          variant="500"
          fullPage
          detail={this.state.error.message || undefined}
          onPrimaryAction={() => {
            this.setState({ error: null });
            if (this.props.onReload) {
              this.props.onReload();
            } else {
              globalThis.location?.reload();
            }
          }}
        />
      );
    }
    return this.props.children;
  }
}
