import { Component, type ReactNode } from 'react';
import { reportError } from '../../utils/reportError';
import '../ErrorState/ErrorState.css';

/*
  If a component throws while rendering, show a message instead of a blank
  screen. (Only a class can do this in React.) Give it a `key` that changes,
  e.g. the URL, and it starts afresh.
*/
export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    reportError(error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="error-state page" role="alert">
        <p>Something went wrong on this page.</p>
        <button type="button" className="btn btn--ghost" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}
