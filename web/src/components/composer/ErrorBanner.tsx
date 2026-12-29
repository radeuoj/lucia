interface ErrorBannerProps {
  message: string;
  onDismiss: () => void;
}

export function ErrorBanner({ message, onDismiss }: ErrorBannerProps) {
  return (
    <div
      className="mx-auto mb-2.5 flex max-w-[740px] items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-bg px-3.5 py-2.5 text-sm text-danger"
      role="alert"
    >
      <span>{message}</span>
      <button
        type="button"
        className="border-0 bg-transparent font-medium whitespace-nowrap text-inherit underline"
        onClick={onDismiss}
      >
        Dismiss
      </button>
    </div>
  );
}
