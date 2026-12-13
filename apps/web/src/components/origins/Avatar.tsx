// A person's face: the profile picture of their media server account, served
// by Wardarr, or their initials when there is none. The initials are drawn
// first and the picture over them once it has loaded, so nothing flashes
// broken; a person without a picture is asked for once per page load.
import { useState } from 'react';
import { avatarUrl } from '../../lib/media';

const missing = new Set<number>();

export function initials(name: string): string {
  const words = name
    .replace(/[._-]+/g, ' ')
    .trim()
    .split(/\s+/u)
    .filter(Boolean);
  const first = [...(words[0] ?? '?')][0] ?? '?';
  const second = words.length > 1 ? ([...words[words.length - 1]!][0] ?? '') : '';
  return (first + second).toUpperCase();
}

export function Avatar({
  id,
  name,
  size,
  className = '',
}: {
  id: number | null;
  name: string;
  /** Diameter in px. */
  size: number;
  className?: string;
}) {
  const src = id === null || missing.has(id) ? null : avatarUrl(id);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <span
      aria-hidden
      className={`relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-surface-2 font-semibold text-muted select-none ${className}`}
      style={{ width: size, height: size, fontSize: Math.max(9, Math.round(size * 0.38)) }}
    >
      {id === null ? (
        <svg viewBox="0 0 24 24" className="size-3/5" aria-hidden>
          <circle cx="12" cy="8.5" r="4" fill="currentColor" />
          <path d="M4 21c.8-4.4 4-6.6 8-6.6s7.2 2.2 8 6.6z" fill="currentColor" />
        </svg>
      ) : (
        <span className="leading-none">{initials(name)}</span>
      )}
      {src && !failed ? (
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          loading="lazy"
          onLoad={() => setLoaded(true)}
          onError={() => {
            if (id !== null) missing.add(id);
            setFailed(true);
          }}
          className={`absolute inset-0 size-full object-cover ${loaded ? '' : 'invisible'}`}
        />
      ) : null}
    </span>
  );
}
