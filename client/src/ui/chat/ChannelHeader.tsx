import { useEffect, useId, useState } from "react";
import { clock } from "../format";
import { Signal } from "../shell/CallDock";
import { DmSecurityLabel } from "../security/DmSecurity";
import { useCall, useChat, useIdentity } from "../../core/context";
import { copy } from "../copy";
import { Icon, IconButton } from "../kit";
import { useNav } from "../shell/nav";
import { usePhone, useSheet } from "../tokens/motion";

export function ChannelHeader() {
  const chat = useChat();
  const call = useCall();
  const identity = useIdentity();
  // A two-person direct conversation gets a Call button until you are in its call.
  const peer = chat.current?.kind === "dm" ? chat.people.find(person => person.id === chat.current?.peerId) : undefined;
  const calling = call.phase !== "idle" && call.conversationId === chat.current?.id;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!calling || !call.joinedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [calling, call.joinedAt]);
  const nav = useNav();
  const inside = chat.current ? call.rooms[chat.current.id]?.length ?? 0 : 0;
  const phone = usePhone();
  const sheet = useSheet();
  // One button opens the sidebar: a sheet on narrow screens, the right column on wide ones.
  const open = sheet ? nav.sheet : nav.sideOpen;
  const unreadId = useId();
  // While the stage owns the center, chat lives in the sidebar: the button carries its unread count until Chat is showing.
  const unread = calling && !(open && nav.side.tab === "chat") ? chat.current?.mentions ?? 0 : 0;
  // On a phone the other conversations live in the drawer, so the menu button says when one of them wants you.
  const elsewhere = chat.conversations.filter(conversation => conversation.id !== chat.current?.id).reduce((sum, conversation) => sum + conversation.mentions, 0);
  return (
    <header className={calling ? "hc-header is-calling" : "hc-header"}>
      {phone && (
        <span className="hc-header__menu">
          <IconButton icon="menu" label={copy.header.menu} data-menu-button="" onClick={() => nav.set({ screen: "list" })} />
          {elsewhere > 0 && <span className="hc-dot" role="img" aria-label={copy.channels.mentions(elsewhere)} />}
        </span>
      )}
      <div className="hc-header__title">
        {(chat.current?.kind === "channel" || chat.current?.kind === "voice") && <span className="hc-header__glyph"><Icon name={chat.current.kind === "voice" ? "speaker" : "hash"} /></span>}
        <h1>{chat.current?.name}</h1>
        {chat.current?.kind === "channel" && <small>{copy.header.in(identity.serverName)}</small>}
        {!calling && chat.current?.kind === "voice" && <small>{inside > 0 ? copy.channels.inside(inside) : copy.header.in(identity.serverName)}</small>}
        {calling && <small className="hc-header__meta" role="status">{call.reconnecting ? copy.call.reconnecting : call.phase === "connecting" ? copy.call.connecting : call.phase === "failed" ? copy.call.failed : copy.voice.inside(call.participants.length)}{call.phase === "live" && call.joinedAt && <time data-testid="call-duration"> · {clock(Math.max(0, (now - call.joinedAt) / 1000))}</time>}</small>}
        <DmSecurityLabel />
        {peer?.bio && <small className="hc-header__bio">{peer.bio}</small>}
      </div>
      {call.available && peer && !calling && <IconButton icon="phone" label={copy.call.callPerson(peer.name)} onClick={() => void call.callPerson(peer.id)} />}
      {phone && calling && <Signal />}
      <span className="hc-header__side">
        <IconButton icon="sidebar" label={copy.header.sidebar} data-side-button="" aria-expanded={open} aria-controls="hc-side" aria-describedby={unread ? unreadId : undefined} active={open && !sheet}
          onClick={() => nav.set(sheet ? { sheet: !nav.sheet } : { sideOpen: !nav.sideOpen })} />
        {unread > 0 && <span className="hc-count" aria-hidden="true">{unread}</span>}
        {unread > 0 && <span className="hc-sr" id={unreadId}>{copy.header.sidebarUnread(unread)}</span>}
      </span>
    </header>
  );
}