import { useEffect, useRef, useState, type FormEvent } from "react";
import type { LibraryItem } from "../../../core/chords";
import { useCall, useChords } from "../../../core/context";
import { copy } from "../../copy";
import { Button, Field, Icon, IconButton, NavRow, cx } from "../../kit";
import { Poster } from "../Poster";
import { Transport } from "../SessionControls";

const text = copy.apps.gimme;

function Film({ player }: { player: string }) {
  const chords = useChords();
  const call = useCall();
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => (element.current ? chords.bindWatch(element.current) : undefined), [player]);
  return <video ref={element} className="hc-film" playsInline muted={call.deafened} data-testid="plex-media" aria-label={copy.chords.film} />;
}

const meta = (item: LibraryItem) => [item.year, item.durationMs ? text.minutes(Math.max(1, Math.round(item.durationMs / 60000))) : undefined, text.kinds[item.kind]].filter(Boolean).join(" · ");

/** Ask for a movie or show that is not in the library. Local to the person asking; the request itself is posted to the chat. */
export function RequestForm({ autoFocus = false }: { autoFocus?: boolean }) {
  const chords = useChords();
  const [title, setTitle] = useState("");
  const [tv, setTv] = useState(false);
  const [sent, setSent] = useState("");
  const request = (event: FormEvent) => {
    event.preventDefault();
    const wanted = title.trim();
    if (wanted) void chords.request(wanted, tv ? "tv" : "movie").then(ok => { if (ok) { setSent(wanted); setTitle(""); } });
  };
  return (
    <form className="hc-ga__request" onSubmit={request} data-testid="gimme-request">
      <Field label={copy.chords.title} value={title} onChange={event => { setTitle(event.target.value); setSent(""); }} required autoFocus={autoFocus} />
      <label className="hc-check"><input type="checkbox" checked={tv} onChange={event => setTv(event.target.checked)} /><span>{copy.chords.tv}</span></label>
      <Button kind="primary" type="submit" busy={chords.busy}>{copy.chords.request}</Button>
      {sent && <p className="hc-note" role="status"><Icon name="check" />{text.sent}: {sent}</p>}
      {chords.gimme.requests.length > 0 && (
        <ul className="hc-ga__requests" aria-label={copy.chords.requests}>
          {chords.gimme.requests.map(item => <li key={item.id}><strong>{item.title}</strong><small>{item.status}</small></li>)}
        </ul>
      )}
    </form>
  );
}

/**
 * Gimme in the call: one library browser everyone shares. Whoever turns the page turns it for the whole
 * call, and anyone can press Play. The film plays here; while someone browses on, it keeps playing small.
 */
export function GimmeApp() {
  const chords = useChords();
  const { gimme, session } = chords;
  const [asking, setAsking] = useState(false);
  // The film's controls rest two seconds after the last movement, and never while they are in use.
  const [awake, setAwake] = useState(true);
  const held = useRef(false);
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const wake = () => {
    setAwake(true);
    clearTimeout(rest.current);
    rest.current = setTimeout(() => { if (!held.current) setAwake(false); }, 2000);
  };
  const hold = (on: boolean) => { held.current = on; if (on) { clearTimeout(rest.current); setAwake(true); } else wake(); };
  useEffect(() => () => clearTimeout(rest.current), []);
  useEffect(() => { if (session?.playing) wake(); }, [session?.playing, gimme.player]);
  if (session?.kind !== "watch") return null;
  const view = session.view;
  const watching = session.hasMedia && view.type === "item" && view.id === session.mediaId;
  const film = gimme.film;
  const library = view.type === "library" ? gimme.libraries.find(candidate => candidate.id === view.id) : undefined;
  const item = gimme.item;
  const heading = view.type === "home" ? text.home : view.type === "library" ? library?.title ?? "" : item?.title ?? "";
  const quiet = watching && session.playing && !awake && !!gimme.player;

  return (
    <div className="hc-ga" data-testid="screen-gimme" data-view={view.type} data-mode={watching ? "player" : "browse"}>
      {session.hasMedia && (
        <div className={cx("hc-ga__screen", quiet && "is-quiet")} onPointerMove={wake} onPointerDown={wake} onKeyDown={wake}>
          <div className="hc-ga__picture">
            {gimme.player ? <Film key={gimme.player} player={gimme.player} /> : film?.poster && watching && <Poster path={film.poster} title={film.title} />}
          </div>
          {watching ? (
            <>
              <div className="hc-ga__top">
                <IconButton icon="back" label={text.back} onClick={() => void chords.back()} />
                <strong data-testid="gimme-heading">{film?.title ?? heading}</strong>
              </div>
              {!gimme.player && (
                <div className="hc-ga__wait" role="status">
                  {gimme.starting ? <p aria-busy="true">{text.starting}</p> : <Button kind="primary" onClick={chords.retryFilm}>{copy.apps.retry}</Button>}
                </div>
              )}
              {gimme.player && (
                <div className="hc-ga__controls" onPointerEnter={() => hold(true)} onPointerLeave={() => hold(false)} onFocus={() => hold(true)} onBlur={() => hold(false)}>
                  <Transport />
                </div>
              )}
            </>
          ) : (
            <div className="hc-ga__mini">
              <button type="button" className="hc-ga__miniopen" aria-label={text.openPlayer(film?.title ?? text.playing)} onClick={() => session.mediaId && void chords.navigate({ type: "item", id: session.mediaId })}>
                <small>{text.playing}</small>
                <strong>{film?.title}</strong>
              </button>
              <Transport compact />
            </div>
          )}
        </div>
      )}
      {!watching && (
        <div className="hc-ga__browse">
          <div className="hc-ga__bar">
            {view.type !== "home" && <IconButton icon="back" label={text.back} onClick={() => void chords.back()} />}
            <h3 data-testid="gimme-heading">{heading}</h3>
            {view.type === "home" && gimme.canRequest && (
              <Button kind="text" className="hc-btn--compact" aria-expanded={asking} onClick={() => setAsking(value => !value)}>{text.request}</Button>
            )}
          </div>
          {view.type === "home" && asking && gimme.canRequest && <RequestForm autoFocus />}
          {view.type === "home" && (
            gimme.libraries.length ? (
              <div className="hc-ga__libs" role="list">
                {gimme.libraries.map(entry => (
                  <div role="listitem" key={entry.id}>
                    <NavRow label={entry.title} lead={<Icon name="film" />} onClick={() => void chords.navigate({ type: "library", id: entry.id })} />
                  </div>
                ))}
              </div>
            ) : gimme.loading ? <div className="hc-ga__libs" aria-busy="true"><span className="hc-skel hc-ga__skelrow" /><span className="hc-skel hc-ga__skelrow" /></div>
              : !chords.error && <p className="hc-ga__empty">{text.noLibraries}</p>
          )}
          {view.type === "library" && (
            gimme.items.length ? (
              <>
                <ul className="hc-ga__grid">
                  {gimme.items.map(entry => (
                    <li key={entry.id}>
                      <button type="button" className="hc-ga__item" onClick={() => void chords.navigate({ type: "item", id: entry.id })}>
                        <Poster path={entry.poster} title={entry.title} />
                        <strong>{entry.title}</strong>
                        {entry.year && <small>{entry.year}</small>}
                      </button>
                    </li>
                  ))}
                </ul>
                {gimme.more && <Button className="hc-ga__more" busy={chords.busy} onClick={() => void chords.loadMore()}>{text.more}</Button>}
              </>
            ) : gimme.loading ? <ul className="hc-ga__grid" aria-busy="true" aria-label={text.loading}>{[0, 1, 2, 3, 4, 5].map(index => <li key={index}><span className="hc-skel hc-poster" /></li>)}</ul>
              : !chords.error && <p className="hc-ga__empty">{text.empty}</p>
          )}
          {view.type === "item" && (
            item ? (
              <div className="hc-ga__detail">
                <Poster path={item.poster} title={item.title} />
                <div className="hc-ga__about">
                  <h4>{item.title}</h4>
                  {meta(item) && <p className="hc-muted">{meta(item)}</p>}
                  {item.durationMs > 0
                    ? <Button kind="primary" className="hc-ga__play" busy={gimme.starting || chords.busy} onClick={() => void chords.playItem(item.id)}><Icon name="play" />{text.play}</Button>
                    : <p className="hc-note">{text.notPlayable}</p>}
                </div>
              </div>
            ) : gimme.loading ? <div className="hc-ga__detail" aria-busy="true" aria-label={text.loading}><span className="hc-skel hc-poster" /></div> : null
          )}
        </div>
      )}
    </div>
  );
}
