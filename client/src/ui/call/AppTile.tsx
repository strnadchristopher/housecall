import { useState } from "react";
import type { ChordId } from "../../core/chords";
import { useChords } from "../../core/context";
import { SharedBrowserApp, GimmeApp, SteveApp } from "../chords/apps";
import { copy } from "../copy";
import { Button, ErrorLine, Icon, IconButton, cx, type IconName } from "../kit";
import { Sheet } from "../Sheet";

export const APP_ICON: Record<ChordId, IconName> = { gimme: "film", steve: "music", browser: "browser" };
/** The stage key of the running app: its activity kind, so `app:plex` is Gimme. */
export const APP_KEY: Record<ChordId, string> = { gimme: "app:plex", steve: "app:dj", browser: "app:vm" };

/**
 * The running app as a participant on the stage: a tile like a person's, but a window you work in.
 * The body is never wrapped in the pin button, so every press inside goes to the app.
 */
export function AppTile({ pinned, onPin }: { pinned: boolean; onPin: () => void }) {
  const chords = useChords();
  const [closing, setClosing] = useState(false);
  const session = chords.session;
  if (!session) return null;
  const id = session.chord;
  const name = copy.chords[id];
  const close = () => void chords.stop().then(ok => { if (ok) setClosing(false); });
  return (
    <section className={cx("hc-apptile is-entering", pinned && "is-pinned")} data-testid="app-tile" data-tile-key={APP_KEY[id]} data-app={id} aria-label={copy.apps.tile(name)}>
      <header className="hc-apptile__head">
        <span className="hc-apptile__glyph"><Icon name={APP_ICON[id]} /></span>
        <strong>{name}</strong>
        <small>{session.isHost ? copy.apps.withYou : copy.apps.with(session.hostName)}</small>
        <span className="hc-apptile__end">
          <IconButton icon="expand" className="hc-apptile__expand" aria-pressed={pinned} label={pinned ? copy.apps.shrink(name) : copy.apps.expand(name)} onClick={onPin} />
          {session.isHost && <IconButton icon="close" label={copy.apps.close(name)} onClick={() => setClosing(true)} />}
        </span>
      </header>
      <div className="hc-apptile__body">
        <ErrorLine text={chords.error} onDismiss={chords.clearError} dismissLabel={copy.common.dismiss} />
        {chords.error && <Button kind="primary" onClick={chords.refresh}>{copy.apps.retry}</Button>}
        {id === "gimme" ? <GimmeApp /> : id === "steve" ? <SteveApp /> : <SharedBrowserApp />}
      </div>
      <Sheet open={closing} onClose={() => setClosing(false)} title={copy.apps.closeTitle(name)} testId="app-close"
        actions={<><Button kind="danger" busy={chords.busy} onClick={close}>{copy.apps.closeConfirm}</Button><Button kind="text" onClick={() => setClosing(false)}>{copy.common.cancel}</Button></>}>
        <p className="hc-muted">{copy.apps.closeBody}</p>
      </Sheet>
    </section>
  );
}
