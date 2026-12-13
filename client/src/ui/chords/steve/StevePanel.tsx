import { useEffect, useRef, useState, type FormEvent } from "react";
import { useCall, useChords } from "../../../core/context";
import { copy } from "../../copy";
import { clock } from "../../format";
import { Button, Field, IconButton } from "../../kit";
import { usePosition } from "../SessionControls";

const text = copy.apps.steve;

/** The song itself. No visible player: the progress line below is drawn from the shared session. */
function Music({ player }: { player: string }) {
  const chords = useChords();
  const call = useCall();
  const element = useRef<HTMLAudioElement>(null);
  const [needsGesture, setNeedsGesture] = useState(false);
  useEffect(() => (element.current ? chords.bindMusic(element.current, setNeedsGesture) : undefined), [player]);
  const enableSound = () => {
    // Keep play() in this click's call stack, before any asynchronous work.
    void element.current?.play().catch(() => setNeedsGesture(true));
  };
  return <>
    <audio ref={element} muted={call.deafened} data-testid="dj-media" aria-label={copy.chords.music} />
    {needsGesture && <Button className="hc-steve__enable" onClick={enableSound}>{text.enableSound}</Button>}
  </>;
}

/** Steve, the call's DJ: what is playing, what is next, and a search that adds to the queue. */
export function SteveApp() {
  const chords = useChords();
  const [query, setQuery] = useState("");
  const [added, setAdded] = useState<number>();
  const [searched, setSearched] = useState(false);
  const { steve, session } = chords;
  const position = usePosition(session);
  if (session?.kind !== "music") return null;
  const now = session.queue.find(item => item.current);
  const next = session.queue.filter(item => !item.current);
  const search = (event: FormEvent) => { event.preventDefault(); setAdded(undefined); if (query.trim()) { setSearched(true); void chords.searchSongs(query.trim()); } };
  const queue = (index: number) => void chords.queueSong(index).then(ok => { if (ok) setAdded(index); });
  return (
    <div className="hc-steve" data-testid="screen-dj">
      <section className="hc-steve__now" aria-live="polite">
        {now ? (
          <>
            <h3>{now.title}</h3>
            <p className="hc-muted">{text.by(now.requestedBy)}</p>
            {session.durationMs && (
              <div className="hc-steve__progress">
                <progress max={session.durationMs} value={position} aria-label={copy.chords.seek} />
                <small>{clock(position / 1000)}</small><small>{clock(session.durationMs / 1000)}</small>
              </div>
            )}
            <div className="hc-steve__actions">
              {steve.player && <Music key={`${steve.player}:${steve.generation}`} player={steve.player} />}
              {session.isHost
                ? <IconButton icon={session.playing ? "pause" : "play"} label={session.playing ? copy.chords.pause : copy.chords.play} onClick={() => void (session.playing ? chords.pause() : chords.play())} />
                : <small className="hc-muted">{text.hostOnly(session.hostName)}</small>}
              <Button onClick={() => void chords.voteSkip()} disabled={session.votedSkip}>{session.votedSkip ? copy.chords.voted : copy.chords.voteSkip}</Button>
            </div>
          </>
        ) : (
          <>
            <h3>{text.idle}</h3>
            <p className="hc-muted">{text.idleHint}</p>
          </>
        )}
      </section>
      <section className="hc-steve__side">
        <form onSubmit={search} role="search">
          <Field label={copy.chords.songSearch} hideLabel placeholder={copy.chords.songSearch} value={query} onChange={event => setQuery(event.target.value)} enterKeyHint="search" required />
        </form>
        {steve.searching && <p className="hc-muted" role="status" aria-busy="true">{text.searching}</p>}
        {searched && !steve.searching && !steve.results.length && !chords.error && <p className="hc-muted" role="status">{text.noSongs}</p>}
        {steve.results.length > 0 && (
          <ul className="hc-steve__list" data-testid="dj-results">
            {steve.results.map(song => (
              <li key={song.index}>
                <span><strong>{song.title}</strong><small>{clock(song.seconds)}</small></span>
                <Button className="hc-btn--compact" busy={chords.busy} onClick={() => queue(song.index)}>{added === song.index ? text.added : copy.chords.queueSong}</Button>
              </li>
            ))}
          </ul>
        )}
        {next.length > 0 && (
          <>
            <h4>{text.upNext}</h4>
            <ol className="hc-steve__list" data-testid="dj-queue">
              {next.map(item => <li key={item.id}><span><strong>{item.title}</strong><small>{item.requestedBy}</small></span></li>)}
            </ol>
          </>
        )}
      </section>
    </div>
  );
}
