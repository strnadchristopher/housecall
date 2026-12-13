import { useHosted } from "../../hosted/HostedAccount";
import { Discover } from "../../hosted/HostedViews";
import { useEffect, useRef, useState } from "react";
import { useCall, useChat } from "../../core/context";
import { useCallSounds } from "../call/useCallSounds";
import { useCallShortcuts } from "../call/useCallShortcuts";
import { ChannelHeader } from "../chat/ChannelHeader";
import { MessageList } from "../chat/MessageList";
import { CallBar } from "../chat/CallBar";
import { Composer } from "../chat/Composer";
import { CallStage } from "../call/CallStage";
import { PersonCards } from "../people/PersonCard";
import { IncomingCall } from "../call/IncomingCall";
import { DmView } from "../dm/DmView";
import { RightPanel } from "../side/RightPanel";
import { SettingsView } from "../settings/SettingsView";
import { copy } from "../copy";
import { ErrorLine, Presence, cx } from "../kit";
import { usePhone, useSheet } from "../tokens/motion";
import { ServerPicker } from "./ServerPicker";
import { ChannelList } from "./ChannelList";
import { CallDock, CallStrip } from "./CallDock";
import { ConfirmJoin } from "./ConfirmJoin";
import { UserBar } from "./UserBar";
import { useDrawerDrag } from "./drawer";
import { NavContext, SIDE_OPEN_KEY, isStaged, readSideOpen, type Nav } from "./nav";

/**
 * Three columns on desktop. On a phone the conversation owns the screen and the left column is a drawer
 * that slides out from the menu button; the right column is a sheet.
 */
export function AppShell() {
  const hosted = useHosted();
  const chat = useChat();
  const call = useCall();
  const phone = usePhone();
  useCallSounds();
  useCallShortcuts();
  const sheet = useSheet();
  const [nav, setNav] = useState<Nav>(() => ({ left: "channels", main: "chat", section: null, side: { kind: "tabs", tab: "people" }, sideOpen: readSideOpen(localStorage.getItem(SIDE_OPEN_KEY)), screen: "main", sheet: false }));
  const set = (next: Partial<Nav>) => setNav(current => ({ ...current, ...next }));
  useEffect(() => { localStorage.setItem(SIDE_OPEN_KEY, nav.sideOpen ? "1" : "0"); }, [nav.sideOpen]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && (event.target.closest('.hc-apptile__body') || event.target.closest('[role="dialog"]') && !event.target.closest('.hc-right'))) return;
      setNav(current => current.screen === "list" && phone ? { ...current, screen: "main" }
        : current.sheet ? { ...current, sheet: false } : current.main === "settings" ? { ...current, main: "chat" } : current);
    };
    // Ctrl/Cmd+K opens the sidebar on Search from anywhere in the chat.
    const onFind = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || nav.main !== "chat" || hosted?.view === "discover") return;
      if (event.target instanceof Element && event.target.closest('.hc-apptile__body, [role="dialog"]:not(.hc-right)')) return;
      if (event.key.toLowerCase() !== "k" || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      event.preventDefault();
      if (nav.side.tab === "search" && (sheet ? nav.sheet : nav.sideOpen)) {
        right.current?.querySelector<HTMLInputElement>('input')?.select();
        return;
      }
      setNav(current => ({ ...current, side: { kind: "tabs", tab: "search" }, sideOpen: sheet ? current.sideOpen : true, sheet, screen: "main" }));
    };
    window.addEventListener("keydown", onFind);
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("keydown", onFind); };
  }, [phone, sheet, nav.main, nav.side.tab, nav.sheet, nav.sideOpen, hosted?.view]);

  // The call stage owns the center while you look at the call's conversation: Chat moves to the right column.
  const staged = isStaged(call, chat.current?.id, nav.main);
  const inCall = call.phase === "live" || call.phase === "connecting";
  useEffect(() => {
    if (staged) setNav(current => ({ ...current, side: { kind: "tabs", tab: "chat" } }));
    else if (!inCall) setNav(current => current.side.kind === "tabs" && current.side.tab === "chat" ? { ...current, side: { kind: "tabs", tab: "people" } } : current);
  }, [staged, inCall, call.conversationId]);

  // Drawer focus: opening it puts focus on where you are; closing it hands focus back to the menu button.
  const shell = useRef<HTMLDivElement>(null);
  const left = useRef<HTMLElement>(null);
  const right = useRef<HTMLElement>(null);
  const sidebarSheet = sheet && nav.sheet && nav.main === "chat";
  useEffect(() => {
    if (!sidebarSheet) return;
    const panel = right.current;
    const opener = shell.current?.querySelector<HTMLElement>("[data-side-button]");
    panel?.querySelector<HTMLElement>('input, [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    const trap = (event: KeyboardEvent) => {
      if (event.key !== "Tab" || !panel) return;
      const nodes = [...panel.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input, textarea, a[href]')].filter(node => node.getClientRects().length > 0);
      const first = nodes[0], last = nodes.at(-1);
      if (!first) return;
      if (!panel.contains(document.activeElement) || (!event.shiftKey && document.activeElement === last)) { event.preventDefault(); first.focus(); }
      else if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    };
    document.addEventListener("keydown", trap);
    return () => { document.removeEventListener("keydown", trap); opener?.focus({ preventScroll: true }); };
  }, [sidebarSheet]);
  // Switching to the phone layout lands on the conversation, never on a drawer left "open" by the wide layout.
  useEffect(() => { if (phone) setNav(current => current.screen === "list" ? { ...current, screen: "main" } : current); }, [phone]);
  const drawerOpen = phone && nav.screen === "list";
  const wasOpen = useRef(drawerOpen);
  useEffect(() => {
    if (wasOpen.current === drawerOpen) return;
    wasOpen.current = drawerOpen;
    if (!phone) return;
    if (drawerOpen) {
      const here = left.current?.querySelector<HTMLElement>("[aria-current='page']") ?? left.current?.querySelector<HTMLElement>("button");
      here?.focus({ preventScroll: true });
    } else if (!shell.current?.querySelector(".hc-center")?.contains(document.activeElement)) {
      // Closed from the drawer, the scrim or Escape: focus returns to the button that opened it.
      shell.current?.querySelector<HTMLElement>("[data-menu-button]")?.focus({ preventScroll: true });
    }
  }, [drawerOpen]);
  const drag = useDrawerDrag(shell, drawerOpen, () => set({ screen: "main" }));

  return (
    <NavContext.Provider value={{ ...nav, set }}>
      <PersonCards>
      <IncomingCall />
      <ConfirmJoin />
      <div ref={shell} className={cx("hc-shell", phone && "is-phone")} data-screen={nav.screen} data-sheet={nav.sheet ? "" : undefined} data-side={nav.sideOpen ? "open" : "closed"}>
        <nav ref={left} className="hc-left" aria-label={copy.app.name} inert={phone && !drawerOpen || sidebarSheet} {...(phone ? drag : {})}>
          <ServerPicker />
          {nav.left === "dm" ? <DmView /> : <ChannelList />}
          <CallDock />
          <UserBar />
        </nav>
        {phone && (
          <Presence show={drawerOpen}>
            <button type="button" className="hc-drawer-scrim hc-anim-fade" aria-label={copy.shell.closeMenu} onClick={() => set({ screen: "main" })} />
          </Presence>
        )}
        <main className="hc-center" inert={drawerOpen || sidebarSheet}>
          <Presence show={nav.main === "settings"}>
            <div className="hc-settings-layer hc-anim-slide-right"><CallStage away /><SettingsView />{phone && <CallStrip />}</div>
          </Presence>
          {hosted?.view === "discover" ? <div className="hc-hosted-stage"><Discover /></div> : nav.main === "settings" ? null : staged ? (
            <>
              <ChannelHeader />
              <CallStage full />
              <ErrorLine text={chat.error} onDismiss={chat.clearError} dismissLabel={copy.common.dismiss} />
            </>
          ) : (
            <>
              <ChannelHeader />
              {phone && <CallStrip />}
              {!chat.online && <p className="hc-offline" role="status">{copy.state.reconnecting}</p>}
              <CallStage />
              <MessageList />
              <ErrorLine text={chat.error} onDismiss={chat.clearError} dismissLabel={copy.common.dismiss} />
              {call.available && chat.current?.kind !== "channel" && <CallBar />}
              <Composer />
            </>
          )}
        </main>
        {nav.main === "chat" && (
          <>
            <Presence show={sheet && nav.sheet}>
              <button type="button" className="hc-scrim hc-anim-fade" aria-label={copy.common.close} onClick={() => set({ sheet: false })} />
            </Presence>
            <aside ref={right} className="hc-right" id="hc-side" role={sidebarSheet ? "dialog" : undefined} aria-modal={sidebarSheet || undefined} aria-label={copy.side.label} inert={sheet ? !nav.sheet : !nav.sideOpen}>
              <div className="hc-right__in"><RightPanel /></div>
            </aside>
          </>
        )}
      </div>
      </PersonCards>
    </NavContext.Provider>
  );
}
