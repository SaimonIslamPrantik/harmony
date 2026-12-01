import { useEffect, useState } from 'react';
import { Disc3 } from 'lucide-react';

interface AlbumArtProps {
  src?: string | null;
  alt: string;
  sizeClass?: string;
}

export function AlbumArt({ src, alt, sizeClass = 'w-10 h-10' }: AlbumArtProps) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  if (!src || failed) {
    return (
      <div
        aria-hidden="true"
        className={`${sizeClass} rounded-md bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0`}
      >
        <Disc3 className="w-1/2 h-1/2 text-zinc-600" />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`${sizeClass} rounded-md bg-zinc-900 border border-zinc-800/80 object-cover shrink-0`}
    />
  );
}
