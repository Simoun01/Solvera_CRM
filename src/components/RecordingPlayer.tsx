import type { SyntheticEvent } from 'react';

/**
 * Browser recordings (WebM) are saved without a length, so players show 0:00
 * and cannot seek. Jumping far ahead once makes the browser work out the real
 * length; then playback starts from the beginning.
 */
function fixMissingDuration(e: SyntheticEvent<HTMLAudioElement>) {
  const audio = e.currentTarget;
  if (Number.isFinite(audio.duration)) return;
  const reset = () => {
    audio.removeEventListener('timeupdate', reset);
    audio.currentTime = 0;
  };
  audio.addEventListener('timeupdate', reset);
  audio.currentTime = 1e101;
}

export function RecordingPlayer({ src }: { src: string }) {
  return (
    <audio controls preload="metadata" src={src} onLoadedMetadata={fixMissingDuration} className="w-full h-10" />
  );
}
