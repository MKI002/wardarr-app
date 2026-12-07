// A line to copy: an address or a command, in a box that scrolls sideways instead of wrapping, with a Copy button.
// Where the clipboard is not available (a plain http address) the text is selected, so Ctrl+C finishes the job.
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, StableLabel } from './ui';

/** `wrap` breaks a long line instead of scrolling it, so the end of a command is always in sight. */
export function CodeLine({ text, label, wrap }: { text: string; label: string; wrap?: boolean }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const select = () => {
    const el = code.current;
    if (!el) return;
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2500);
    } catch {
      select();
    }
  };

  return (
    <div className="flex items-stretch gap-2">
      <code
        ref={code}
        tabIndex={0}
        role="group"
        aria-label={label}
        onFocus={select}
        className={`min-w-0 flex-1 overflow-x-auto rounded-lg border border-border bg-bg px-3 py-2 font-mono text-xs ${wrap ? 'break-all whitespace-pre-wrap' : 'whitespace-pre'} focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none`}
      >
        {text}
      </code>
      <Button aria-label={`${t('apiKeys.code.copy')}: ${label}`} onClick={() => void copy()}>
        <StableLabel
          shown={copied ? t('apiKeys.code.copied') : t('apiKeys.code.copy')}
          labels={[t('apiKeys.code.copied'), t('apiKeys.code.copy')]}
        />
      </Button>
      <span className="sr-only" aria-live="polite">
        {copied ? t('apiKeys.code.copiedLive', { what: label }) : ''}
      </span>
    </div>
  );
}
