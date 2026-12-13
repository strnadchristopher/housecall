import { useEffect, useMemo, useRef, useState } from "react";
import type { SharedSession } from "../../core/chords";
import { useChords } from "../../core/context";
import { copy } from "../copy";
import { clock } from "../format";
import { IconButton, cx } from "../kit";

/** Where the shared film or song is now: the session's anchor, advanced by this device's clock while it plays. */
export function usePosition(session: SharedSession | undefined): number {
  const anchor = useMemo(() => ({ position: session?.positionMs ?? 0, at: performance.now() }), [session?.positionMs, session?.playing, session?.mediaId]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!session?.playing) return;
    const timer = setInterval(() => tick(count => count + 1), 500);
    return () => clearInterval(timer);
  }, [session?.playing]);
  const now = anchor.position + (session?.playing ? performance.now() - anchor.at : 0);
  return Math.max(0, Math.min(session?.durationMs ?? Infinity, now));
}

/** Play or pause, position and subtitles for the shared film. Anyone in the call may use them. */
export function Transport({ compact = false }: { compact?: boolean }) {
  const chords = useChords();
  const session = chords.session;
  const position = usePosition(session);
  // While someone drags, the thumb follows the hand; the seek is sent once the hand rests.
  const [drag, setDrag] = useState<number>();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  if (!session) return null;
  const move = (value: number) => {
    setDrag(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { void chords.seek(value).finally(() => setDrag(undefined)); }, 160);
  };
  const shown = drag ?? position;
  return (
    <div className={cx("hc-transport", compact && "is-compact")} role="group" aria-label={copy.chords.film}>
      <IconButton icon={session.playing ? "pause" : "play"} label={session.playing ? copy.chords.pause : copy.chords.play}
        disabled={!session.hasMedia} onClick={() => void (session.playing ? chords.pause() : chords.play())} />
      {!compact && session.durationMs && (
        <>
          <input type="range" className="hc-transport__seek" aria-label={copy.chords.seek} min={0} max={session.durationMs} step={1000} value={Math.round(shown)}
            style={{ ["--hc-fill" as string]: `${(shown / session.durationMs) * 100}%` }}
            onChange={event => move(Number(event.target.value))} />
          <small className="hc-transport__time">{clock(shown / 1000)} / {clock(session.durationMs / 1000)}</small>
        </>
      )}
      {!compact && chords.gimme.player && (
        <button type="button" className="hc-transport__subs" aria-pressed={chords.gimme.subtitles} onClick={chords.toggleSubtitles}>{copy.chords.subtitles}</button>
      )}
    </div>
  );
}
