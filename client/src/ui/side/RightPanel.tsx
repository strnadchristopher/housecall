import { useId, type CSSProperties, type KeyboardEvent } from "react";
import { useCall, useChat } from "../../core/context";
import { ChatTab } from "./ChatTab";
import { copy } from "../copy";
import { IconButton, cx } from "../kit";
import { isStaged, sideTabs, useNav } from "../shell/nav";
import { useSheet } from "../tokens/motion";
import { PeopleTab } from "./PeopleTab";
import { SearchPanel } from "./SearchPanel";

/** Right column: People, Pinned and Search, with Chat first while the call stage owns the center. */
export function RightPanel() {
  const nav = useNav();
  const sheet = useSheet();
  const call = useCall();
  const chat = useChat();
  const unreadId = useId();
  const staged = isStaged(call, chat.current?.id, nav.main);
  const available = sideTabs(staged);
  const current = available.find(tab => tab === nav.side.tab) ?? "people";
  const shown = sheet ? nav.sheet : nav.sideOpen;
  const unread = staged && current !== "chat" ? chat.current?.mentions ?? 0 : 0;
  const move = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : event.key === "Home" ? -available.length : event.key === "End" ? available.length : 0;
    if (!step) return;
    event.preventDefault();
    const index = Math.abs(step) >= available.length ? (step > 0 ? available.length - 1 : 0) : (available.indexOf(current) + step + available.length) % available.length;
    nav.set({ side: { kind: "tabs", tab: available[index] } });
    requestAnimationFrame(() => (available[index] === "search" ? document.querySelector<HTMLElement>('#hc-tabpanel input') : document.getElementById(`hc-tab-${available[index]}`))?.focus());
  };
  return (
    <>
      <div className="hc-sidehead">
        <div className="hc-tabs" role="tablist" aria-label={copy.side.label} style={{ "--hc-tab-n": available.length, "--hc-tab-i": available.indexOf(current) } as CSSProperties}>
          <span className="hc-tabs__thumb" aria-hidden="true" />
          {available.map(tab => (
            <button key={tab} type="button" role="tab" id={`hc-tab-${tab}`} aria-selected={current === tab} aria-controls="hc-tabpanel" tabIndex={current === tab ? 0 : -1}
              aria-describedby={tab === "chat" && unread ? unreadId : undefined}
              className={cx("hc-tab", current === tab && "is-current")} onClick={() => nav.set({ side: { kind: "tabs", tab } })} onKeyDown={move}>
              {copy.side[tab]}
              {tab === "chat" && unread > 0 && <span className="hc-count" aria-hidden="true">{unread}</span>}
            </button>
          ))}
        </div>
        {unread > 0 && <span className="hc-sr" id={unreadId}>{copy.side.unread(unread)}</span>}
        {sheet && <IconButton icon="close" label={copy.common.close} onClick={() => nav.set({ sheet: false })} />}
      </div>
      <div className={cx("hc-side__body", current === "chat" && "hc-side__body--chat")} id="hc-tabpanel" role="tabpanel" aria-labelledby={`hc-tab-${current}`}>
        {current === "chat" ? <ChatTab /> : current === "people" ? <PeopleTab />
          : <SearchPanel key={`${current}:${chat.current?.id}`} pins={current === "pins"} shown={shown} />}
      </div>
    </>
  );
}
