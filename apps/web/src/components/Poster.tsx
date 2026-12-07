// Posters and covers, with a calm fallback when there is no image or it fails to load.
import { useState } from 'react';
import { posterUrl, streamArtUrl } from '../lib/media';
import { Guardian } from './ui';

export function Poster({
  path,
  title,
  size = 'w342',
  className = '',
}: {
  path: string | null;
  title: string;
  size?: 'w185' | 'w342' | 'w500';
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = posterUrl(path, size);
  return (
    <div className={`relative aspect-[2/3] overflow-hidden rounded-xl bg-surface-2 ${className}`}>
      {src && !failed ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      ) : (
        <div className="flex size-full flex-col items-center justify-center gap-2 bg-gradient-to-b from-surface-2 to-border p-3 text-center">
          <Guardian size={32} className="opacity-60" />
          <span className="line-clamp-3 text-xs font-medium text-muted">{title}</span>
        </div>
      )}
    </div>
  );
}

/**
 * The small cover beside a stream: the show's poster for an episode, the
 * album for a track. Without one, a quiet tile says what kind of thing plays.
 */
export function StreamCover({
  url,
  mediaType,
  className = '',
}: {
  url: string | null | undefined;
  mediaType: 'movie' | 'episode' | 'track' | 'live' | 'other';
  className?: string;
}) {
  const src = streamArtUrl(url);
  const [failed, setFailed] = useState<string | null>(null);
  const shape = mediaType === 'track' ? 'aspect-square' : 'aspect-[2/3]';
  return (
    <div
      aria-hidden
      className={`${shape} shrink-0 overflow-hidden rounded-md bg-surface-2 ring-1 ring-border ring-inset ${className}`}
    >
      {src && failed !== src ? (
        <img
          src={src}
          alt=""
          decoding="async"
          onError={() => setFailed(src)}
          className="size-full object-cover"
        />
      ) : (
        <div className="flex size-full items-center justify-center text-muted">
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={1.5}>
            <path d={KIND_ICON[mediaType]} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      )}
    </div>
  );
}

const KIND_ICON: Record<'movie' | 'episode' | 'track' | 'live' | 'other', string> = {
  // A film frame.
  movie: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4',
  // A screen on a stand.
  episode: 'M3 6h18v11H3zM9 21h6M12 17v4',
  // A note.
  track: 'M9 18V6l10-2v12M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM19 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  // A broadcast mast.
  live: 'M12 12v9M8 21h8M8.5 8.5a5 5 0 0 1 7 0M5.5 5.5a9 9 0 0 1 13 0M12 12a1 1 0 1 0 0-.01',
  other: 'M8 5v14l11-7z',
};
