import './ErrorState.css';

interface ErrorStateProps {
  message: string;
  onRetry: () => void;
}

/* "That didn't load" + Try again. Used wherever a request can fail. */
export function ErrorState({ message, onRetry }: ErrorStateProps) {
  return (
    <div className="error-state" role="alert">
      <p>{message}</p>
      <button type="button" className="btn btn--ghost" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}
