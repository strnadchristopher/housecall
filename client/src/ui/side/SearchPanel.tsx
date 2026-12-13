import { useEffect, useRef, useState, type FormEvent } from "react";
import type { ChatMessage } from "../../core/chat";
import { useChat } from "../../core/context";
import { copy } from "../copy";
import { time } from "../format";
import { Field } from "../kit";

/** Search results or pinned messages for the current conversation. `shown` is false while the column or sheet is closed. */
export function SearchPanel({ pins, shown = true }: { pins: boolean; shown?: boolean }) {
  const chat = useChat();
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const request = useRef(0);
  const [asked, setAsked] = useState("");
  const [results, setResults] = useState<ChatMessage[]>();
  useEffect(() => {
    setResults(undefined);
    setAsked("");
    const ticket = ++request.current;
    if (pins && shown) void chat.pins().then(found => { if (ticket === request.current) setResults(found); });
    return () => { request.current++; };
  }, [pins, shown, chat.current?.id]);
  // Search is for typing: the field takes focus when the tab is chosen and again each time the panel opens.
  useEffect(() => {
    if (!pins && shown) root.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [pins, shown]);
  const search = (event: FormEvent) => {
    event.preventDefault();
    const text = query.trim();
    if (!text) return;
    const ticket = ++request.current;
    void chat.search(text).then(found => {
      if (ticket === request.current) { setAsked(text); setResults(found); }
    });
  };
  return (
    <div ref={root} className="hc-find" data-testid={pins ? "screen-pins" : "screen-search"}>
      {!pins && (
        <form onSubmit={search} role="search">
          <Field className="hc-find__field" label={copy.side.searchLabel} hideLabel placeholder={copy.side.searchLabel} value={query} onChange={event => { request.current++; setQuery(event.target.value); setResults(undefined); }} inputMode="search" enterKeyHint="search" />
        </form>
      )}
      {!pins && chat.dmSecurity && <p className="hc-note">{copy.e2e.notSearched}</p>}
      {results && results.length === 0 && (
        <p className="hc-find__empty" role="status">
          <strong>{pins ? copy.side.noPins : copy.side.noResults}</strong>
          <span>{pins ? copy.side.noPinsHint : copy.side.noResultsHint(asked)}</span>
        </p>
      )}
      {!pins && !results && !chat.dmSecurity && <p className="hc-find__hint">{copy.side.searchHint(chat.current?.name ?? "")}</p>}
      {!!results?.length && (
        <ul className="hc-find__list">
          {results.map(message => (
            <li key={message.id}>
              <small><strong>{message.authorName}</strong><time>{time(message.createdAt)}</time></small>
              <span>{message.body}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
