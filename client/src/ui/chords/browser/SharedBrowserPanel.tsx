import { useEffect, useRef } from "react";
import { useCall, useChords } from "../../../core/context";
import { copy } from "../../copy";
import { Button } from "../../kit";
import { useCoarsePointer } from "../../tokens/motion";
import { buttonName, keyName, pointerAt } from "./browserInput";

const text = copy.apps.browser;

/**
 * The shared browser in the call: its picture fills the tile. One person drives at a time; their pointer,
 * clicks and keys go to the browser. Everyone else watches and can ask for the wheel.
 */
export function VmApp() {
  const chords = useChords();
  const call = useCall();
  const coarse = useCoarsePointer();
  const session = chords.session;
  const browser = chords.browser;
  const stream = browser?.streams[0];
  const video = useRef<HTMLVideoElement>(null);
  const keys = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const over = useRef(false);
  const frame = useRef(0);
  const driving = !!session?.isController && !!browser?.canDrive;
  const latest = useRef(chords);
  latest.current = chords;

  useEffect(() => {
    const node = video.current;
    if (!node || !stream) return;
    node.srcObject = stream;
    void node.play().catch(() => {});
    return () => { node.srcObject = null; };
  }, [stream]);
  // The lease lasts 30 seconds: keep it while the driver is actually at the wheel, and give it back on leaving.
  useEffect(() => {
    if (!driving) return;
    const release = () => { over.current = false; cancelAnimationFrame(frame.current); void latest.current.releaseControl(); };
    const timer = setInterval(() => { if (over.current || root.current?.contains(document.activeElement)) void latest.current.renewControl(); }, 10_000);
    window.addEventListener("blur", release);
    return () => { clearInterval(timer); window.removeEventListener("blur", release); release(); };
  }, [driving]);

  if (session?.kind !== "browser") return null;
  const touch = () => { over.current = true; };
  const place = (clientX: number, clientY: number) => {
    const node = video.current;
    return node ? pointerAt(node.getBoundingClientRect(), node.videoWidth, node.videoHeight, clientX, clientY) : undefined;
  };
  const move = (clientX: number, clientY: number) => {
    touch();
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => { const at = place(clientX, clientY); if (at) chords.browserInput({ type: "pointer", ...at }); });
  };
  const press = (clientX: number, clientY: number, button: number) => {
    touch();
    const at = place(clientX, clientY), name = buttonName(button);
    if (!at || !name) return;
    cancelAnimationFrame(frame.current);
    chords.browserInput({ type: "pointer", ...at });
    chords.browserInput({ type: "click", button: name });
  };
  const type = (key: string) => { touch(); const name = keyName(key); if (name) chords.browserInput({ type: "key", key: name }); return !!name; };
  const phase = browser?.phase ?? "connecting";
  const status = !browser?.canDrive ? text.viewOnly : session.isController ? text.youDrive : session.controllerName ? text.driving(session.controllerName) : text.nobody;

  return (
    <div ref={root} className="hc-vm" data-testid="screen-browser" data-phase={phase} data-driving={driving ? "" : undefined}
      onPointerEnter={touch} onPointerLeave={() => { over.current = false; if (driving && !root.current?.contains(document.activeElement)) void chords.releaseControl(); }}
      onBlur={event => { if (driving && !event.currentTarget.contains(event.relatedTarget)) { cancelAnimationFrame(frame.current); void chords.releaseControl(); } }}>
      <div className="hc-vm__screen" tabIndex={driving ? 0 : undefined} role={driving ? "application" : undefined} aria-label={copy.chords.screen}
        onPointerMove={driving ? event => move(event.clientX, event.clientY) : undefined}
        onPointerDown={driving ? event => { event.currentTarget.focus({ preventScroll: true }); press(event.clientX, event.clientY, event.button); } : undefined}
        onContextMenu={driving ? event => event.preventDefault() : undefined}
        onWheel={driving ? event => { touch(); chords.browserInput({ type: "click", button: event.deltaY < 0 ? "wheel-up" : "wheel-down" }); } : undefined}
        onKeyDown={driving ? event => { if (event.key !== "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey && type(event.key)) event.preventDefault(); } : undefined}>
        {stream ? <video ref={video} className="hc-vm__video" autoPlay playsInline muted={call.deafened} data-testid="vm-media" aria-label={copy.chords.screen} />
          : (
            <div className="hc-vm__wait" role="status">
              {phase === "unavailable" ? <p>{text.unavailable}</p>
                : phase === "idle" ? (browser?.canStart
                  ? <Button kind="primary" busy={chords.busy} onClick={() => void chords.startBrowser()}>{text.start}</Button>
                  : <p>{text.waitingHost(session.hostName)}</p>)
                : <p aria-busy="true">{text.connecting}</p>}
            </div>
          )}
      </div>
      <footer className="hc-vm__bar">
        <p className="hc-vm__status" role="status" data-testid="vm-status">
          <strong>{status}</strong>
          {session.isController && session.controlRequests.length > 0 && <small>{text.waiting(session.controlRequests.map(person => person.name).join(", "))}</small>}
          {browser?.resetOutcome && <small>{copy.chords.resetOutcome}: {copy.chords.resetOutcomes[browser.resetOutcome]}</small>}
        </p>
        {driving && coarse && (
          <>
            <Button className="hc-btn--compact" onClick={() => keys.current?.focus()}>{text.keyboard}</Button>
            <input ref={keys} className="hc-sr" aria-label={text.keyboardField} autoCapitalize="none" autoCorrect="off" autoComplete="off" spellCheck={false} value=""
              onKeyDown={event => { if (event.key !== "Tab" && event.key.length > 1 && !event.metaKey && !event.ctrlKey && !event.altKey && type(event.key)) event.preventDefault(); }}
              onChange={event => { for (const letter of event.target.value) type(letter); }} />
          </>
        )}
        {session.isController && session.controlRequests.map(person => <Button key={person.id} className="hc-btn--compact" onClick={() => void chords.handoffControl(person.id)}>{text.handoff(person.name)}</Button>)}
        {browser?.canDrive && stream && (
          session.isController ? <Button className="hc-btn--compact" onClick={() => void chords.releaseControl()}>{text.release}</Button>
            : session.controllerName ? <Button className="hc-btn--compact" disabled={session.askedControl} onClick={() => void chords.requestControl()}>{session.askedControl ? text.asked : text.ask}</Button>
            : <Button kind="primary" className="hc-btn--compact" busy={chords.busy} onClick={() => void chords.requestControl()}>{text.take}</Button>
        )}
        {browser?.canReset && <Button kind="text" className="hc-btn--compact" onClick={() => void chords.checkBrowserReset()}>{copy.chords.checkReset}</Button>}
        {browser?.canStop && <Button kind="text" className="hc-btn--compact" onClick={() => void chords.stopBrowser()}>{copy.chords.stopBrowser}</Button>}
      </footer>
    </div>
  );
}
