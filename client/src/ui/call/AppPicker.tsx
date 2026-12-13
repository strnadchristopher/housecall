import { useEffect, useRef, useState } from "react";
import type { ChordId } from "../../core/chords";
import { useCall, useChat, useChords } from "../../core/context";
import { RequestForm } from "../chords/apps";
import { copy } from "../copy";
import { Button, ErrorLine, Icon, IconButton, Presence, cx } from "../kit";
import { Sheet } from "../Sheet";
import { useNav } from "../shell/nav";
import { usePhone } from "../tokens/motion";
import { APP_ICON } from "./AppTile";

type Step = { kind: "list" } | { kind: "switch"; to: ChordId } | { kind: "request" };

/**
 * The sparkle in the call toolbar: pick an app and it joins the call as a tile everyone shares.
 * A popover above the toolbar on wide screens, a sheet on a phone.
 */
export function AppPicker() {
  const chords = useChords();
  const chat = useChat();
  const call = useCall();
  const nav = useNav();
  const phone = usePhone();
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<Step>({ kind: "list" });
  const [launching, setLaunching] = useState<ChordId>();
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = (refocus = true) => { setOpen(false); setStep({ kind: "list" }); if (refocus) button.current?.focus({ preventScroll: true }); };
  useEffect(() => {
    if (!open || phone) return;
    // A click has completed native focus movement before focus returns to the opener.
    const outside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !button.current?.contains(target)) close();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); }
    };
    document.addEventListener("click", outside, true);
    document.addEventListener("keydown", escape, true);
    return () => { document.removeEventListener("click", outside, true); document.removeEventListener("keydown", escape, true); };
  }, [open, phone]);
  useEffect(() => {
    if (open && !phone) panel.current?.querySelector<HTMLElement>("button, input")?.focus({ preventScroll: true });
  }, [open, phone, step.kind]);

  // Apps are off in end-to-end encrypted DMs, and exist only while you are in the call.
  const secure = !!chat.dmSecurity && chat.dmSecurity.peer.state !== "NONE";
  if (call.phase !== "live" || chords.chords.length === 0 || secure) return null;
  const session = chords.session;
  const focus = () => nav.set({ appFocus: (nav.appFocus ?? 0) + 1 });
  const launch = async (id: ChordId) => {
    setLaunching(id);
    const started = await chords.start(id);
    setLaunching(undefined);
    if (started) { focus(); close(); }
  };
  const choose = (id: ChordId) => {
    if (launching) return;
    chords.clearError();
    if (id === "gimme" && !chords.gimme.canWatch) return setStep({ kind: "request" });
    if (session?.chord === id) { focus(); return close(); }
    if (session) return setStep({ kind: "switch", to: id });
    void launch(id);
  };
  const swap = async (id: ChordId) => { if (await chords.stop()) await launch(id); };

  const title = step.kind === "switch" ? copy.apps.switchTitle(copy.chords[step.to]) : step.kind === "request" ? copy.apps.gimme.request : copy.apps.title;
  const body = (
    <>
      <ErrorLine text={chords.error} onDismiss={chords.clearError} dismissLabel={copy.common.dismiss} />
      {step.kind === "list" && (
        <ul className="hc-apps" data-testid="app-list">
          {chords.chords.map(chord => {
            const busy = launching === chord.id;
            return (
              <li key={chord.id}>
                <button type="button" className={cx("hc-approw", chord.active && "is-live")} aria-busy={busy || undefined} disabled={!!launching} onClick={() => choose(chord.id)}>
                  <Icon name={APP_ICON[chord.id]} />
                  <span className="hc-approw__text">
                    <strong>{copy.chords[chord.id]}</strong>
                    <small>{busy ? copy.apps.starting(copy.chords[chord.id]) : chord.id === "gimme" && !chords.gimme.canWatch ? copy.apps.about.gimmeRequest : copy.apps.about[chord.id]}</small>
                  </span>
                  {chord.active && <em className="hc-approw__live">{copy.apps.live}</em>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {step.kind === "switch" && session && (
        <div className="hc-apps__confirm">
          <p className="hc-muted">{session.isHost ? copy.apps.switchBody(copy.chords[session.chord]) : copy.apps.switchDenied(copy.chords[session.chord], session.hostName)}</p>
          <div className="hc-apps__actions">
            {session.isHost && <Button kind="primary" busy={!!launching || chords.busy} onClick={() => void swap(step.to)}>{copy.apps.switchTo(copy.chords[step.to])}</Button>}
            <Button kind="text" onClick={() => setStep({ kind: "list" })}>{session.isHost ? copy.common.cancel : copy.common.back}</Button>
          </div>
        </div>
      )}
      {step.kind === "request" && <RequestForm autoFocus />}
    </>
  );
  return (
    <span className="hc-apppick" data-open={open ? "" : undefined}>
      <IconButton ref={button} icon="chords" label={copy.apps.open} aria-haspopup="dialog" aria-expanded={open} className={session ? "is-lit" : undefined} data-testid="app-picker-button"
        onClick={() => (open ? close() : setOpen(true))} />
      {phone ? <Sheet open={open} onClose={() => close(false)} title={title} testId="app-picker">{body}</Sheet> : (
        <Presence show={open} ms={110}>
          <div ref={panel} className="hc-popover hc-apppick__pop hc-anim-pop" role="dialog" aria-label={title} data-testid="app-picker">
            <h2>{title}</h2>
            {body}
          </div>
        </Presence>
      )}
    </span>
  );
}
