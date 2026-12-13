import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useCall, useChat, useChords, useIdentity } from "../../core/context";
import { copy } from "../copy";
import { Avatar, Door, ErrorLine } from "../kit";
import { useNav } from "../shell/nav";
import { APP_KEY, AppTile } from "./AppTile";
import { CallControls, FailedCallActions } from "./CallControls";
import { splitStageMedia } from "./stageMedia";
import { stageGrid } from "./stageGrid";
import { Sink, Tile } from "./Tile";

/** A tile the person focused themselves is left alone for this long when an app starts. */
const OWN_PIN_MS = 10_000;

/** The stage owns pictures; when away it keeps the same remote audio playing. */
export function CallStage({ full }: { full?: boolean; away?: boolean }) {
  const call = useCall(), chat = useChat(), identity = useIdentity(), nav = useNav(), chords = useChords();
  const [dismissed, setDismissed] = useState("");
  useEffect(() => { if (call.phase === "idle" || call.phase === "connecting" && !call.reconnecting) setDismissed(""); }, [call.phase, call.reconnecting]);
  const [pinned, setPinned] = useState<string>();
  const root = useRef<HTMLElement>(null);
  const pendingFocus = useRef<{ key: string; spot?: string } | undefined>(undefined);
  const ownPin = useRef(-Infinity);
  const focusTile = (key: string) => {
    const next = pinned === key ? undefined : key;
    pendingFocus.current = { key, spot: next };
    ownPin.current = next ? performance.now() : -Infinity;
    setPinned(next);
  };
  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!full || !pending || pending.spot !== pinned) return;
    const button = root.current?.querySelector<HTMLElement>(`[data-tile-key="${CSS.escape(pending.key)}"] :is(.hc-tile__pin, .hc-apptile__expand)`);
    if (button) { button.focus({ preventScroll: true }); pendingFocus.current = undefined; }
  }, [pinned, full, nav.watchStream]);
  const roster = call.rooms[call.conversationId ?? ""] ?? [];
  const items = call.participants.flatMap(participant => {
    const member = roster.find(member => member.personId === participant.personId);
    const media = call.media.filter(media => media.participantId === participant.id);
    const sharing = participant.me ? call.sharing : !!member?.sharing;
    const split = splitStageMedia(media, sharing);
    const person = { key: participant.id, participant, stream: false, sharing, member, media: split.person };
    return sharing ? [person, { ...person, key: `stream:${participant.id}`, stream: true, media: split.stream }] : [person];
  });
  // The running app is one more participant: a tile everyone in the call shares.
  const secure = !!chat.dmSecurity && chat.dmSecurity.peer.state !== "NONE";
  const appKey = full && chords.session && chords.inCall && !secure && call.phase !== "failed" ? APP_KEY[chords.session.chord] : undefined;
  const spotApp = !!appKey && pinned === appKey;
  const spot = items.find(item => item.key === pinned);
  const spotted = spotApp || !!spot;
  const count = items.length + (appKey ? 1 : 0);
  useEffect(() => { if (pinned && !spot && !spotApp) setPinned(undefined); }, [pinned, !!spot, spotApp]);
  // An app takes the spotlight when it starts, unless the person just focused something themselves.
  useEffect(() => {
    if (appKey && performance.now() - ownPin.current > OWN_PIN_MS) setPinned(appKey);
  }, [appKey]);
  useEffect(() => { if (appKey && nav.appFocus) setPinned(appKey); }, [nav.appFocus]);
  // The app keeps one DOM home that moves between the grid, the spotlight and the strip, so a film
  // or a browser picture is not torn down when the layout changes.
  const [appHost] = useState(() => { const node = document.createElement("div"); node.className = "hc-apphost"; return node; });
  const appSlot = useCallback((node: HTMLDivElement | null) => { if (node && appHost.parentNode !== node) node.appendChild(appHost); }, [appHost]);
  const grid = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = grid.current;
    if (!node) return;
    const measure = () => setSize({ width: node.clientWidth, height: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure); observer.observe(node);
    return () => observer.disconnect();
  }, [full, call.phase, count, spotted]);
  const layout = stageGrid(count || 2, size.width, size.height);
  useLayoutEffect(() => {
    if (!nav.watchStream || nav.watchStream.conversationId !== call.conversationId || !full) return;
    const stream = items.find(item => item.stream && item.participant.personId === nav.watchStream?.personId);
    if (stream) { pendingFocus.current = { key: stream.key, spot: stream.key }; ownPin.current = performance.now(); setPinned(stream.key); nav.set({ watchStream: undefined }); }
  }, [nav.watchStream, full, items.map(item => item.key).join()]);
  useEffect(() => {
    if (!pinned || !spotted || !full) return;
    const key = (event: KeyboardEvent) => {
      // Escape inside a dialog or inside the app belongs to them, not to the spotlight.
      if (event.key === "Escape" && !event.defaultPrevented && !(event.target instanceof Element && event.target.closest('[role="dialog"], .hc-apptile__body'))) { event.preventDefault(); pendingFocus.current = { key: pinned }; ownPin.current = -Infinity; setPinned(undefined); }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [pinned, spotted, full]);
  const callee = chat.current?.peerId ? chat.people.find(person => person.id === chat.current?.peerId) : undefined;
  if (call.phase === "idle") return null;
  const common = { "data-testid": "call-stage", "aria-label": copy.call.stage, "data-phase": call.phase, "data-received-bytes": call.stats.receivedBytes, "data-decoded-frames": call.stats.decodedFrames } as const;
  if (!full) return <section className="hc-stage is-away" {...common}>{call.media.map(media => <Sink key={media.id} media={media} personId={call.participants.find(person => person.id === media.participantId)?.personId} deafened={call.deafened} />)}</section>;
  const known = new Set(call.participants.map(participant => participant.id));
  const orphans = call.media.filter(media => !media.participantId || !known.has(media.participantId));
  const tile = (item: typeof items[number]) => <Tile key={item.key} tileKey={item.key} participant={item.participant} media={item.media}
    streamTile={item.stream} localVideo={item.participant.me && (item.stream === call.sharing) ? call.localVideo : undefined}
    speaking={!item.stream && call.speaking.includes(item.participant.id)}
    muted={item.participant.me ? call.muted : !!item.member?.muted} deafened={item.participant.me ? call.deafened : !!item.member?.deafened}
    outputDeafened={call.deafened} sharing={item.sharing} pinned={pinned === item.key}
    onPin={() => focusTile(item.key)} />;
  const app = appKey && <div key="app" ref={appSlot} className="hc-appslot" />;
  return <section ref={root} className="hc-stage is-full" {...common} data-app={appKey ? "" : undefined}>
    {chat.current?.kind === "dm" && <p className="hc-lockline" title={copy.e2e.relayedTip}>{copy.e2e.relayed}</p>}
    {call.outgoing && <p className="hc-stage__ring" role="status" data-state={call.outgoing}>
      {callee && <Avatar name={callee.name} src={callee.avatarUrl} size="sm" />}
      <span data-testid="call-ringing" data-state={call.outgoing}>{call.outgoing === "declined" ? copy.call.declined : copy.call.ringing(callee?.name ?? call.conversationName ?? "")}</span>
    </p>}
    {call.phase === "failed" ? <div className="hc-empty" role="status"><Door /><strong>{copy.voice.couldntJoin(call.conversationName ?? "")}</strong><p>{call.error || copy.voice.couldntJoinBody}</p><div className="hc-callctl"><FailedCallActions /></div></div>
      : spotted ? <><div className={spotApp ? "hc-stage__spot is-app hc-anim-fade" : "hc-stage__spot hc-anim-fade"}>{spotApp ? app : tile(spot!)}</div><div className="hc-stage__strip hc-anim-fade">{!spotApp && app}{items.filter(item => item !== spot).map(tile)}</div></>
      : <div ref={grid} className="hc-stage__grid" data-count={count || 2} style={size.width ? { "--hc-cols": layout.cols, "--hc-tile-w": `${layout.tile}px` } as CSSProperties : undefined}>
        {count ? <>{app}{items.map(tile)}</> : <><div className="hc-tile hc-skel" aria-busy="true" /><div className="hc-tile hc-skel" aria-busy="true" /></>}
      </div>}
    {(call.phase === "live" || call.reconnecting) && count === 1 && <p className="hc-stage__note"><strong>{copy.voice.aloneTitle}</strong>{copy.voice.aloneBody(identity.serverName)}</p>}
    {call.phase !== "failed" && <><ErrorLine text={call.error} /><ErrorLine text={call.warning === dismissed ? "" : call.warning} onDismiss={() => setDismissed(call.warning)} dismissLabel={copy.common.dismiss} /><CallControls stage /></>}
    {appKey && createPortal(<AppTile pinned={spotApp} onPin={() => focusTile(appKey)} />, appHost)}
    {orphans.map(media => <Sink key={media.id} media={media} personId={call.participants.find(person => person.id === media.participantId)?.personId} deafened={call.deafened} />)}
  </section>;
}
