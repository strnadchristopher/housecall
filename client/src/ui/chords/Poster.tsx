import { useEffect, useRef, useState } from "react";
import { useChat } from "../../core/context";
import { copy } from "../copy";

/** At most four posters load at once, so a full library page never floods the server. */
const waiting: (() => void)[] = [];
let running = 0;
function slot<T>(work: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const start = () => {
      running++;
      work().then(resolve, reject).finally(() => { running--; waiting.shift()?.(); });
    };
    if (running < 4) start(); else waiting.push(start);
  });
}

/**
 * A film poster. The title is always drawn on the plate, so the tile reads before (or without) its picture;
 * the picture is fetched with the session only when the tile nears the screen.
 */
export function Poster({ path, title }: { path?: string; title: string }) {
  const chat = useChat();
  const frame = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(typeof IntersectionObserver === "undefined");
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const node = frame.current;
    if (!node || near) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: "200px" });
    observer.observe(node);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    setUrl(undefined);
    if (!path || !near) return;
    let live = true;
    let made: string | undefined;
    void slot(() => chat.fetchMedia(path)).then(blob => {
      if (!live) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    }, () => {});
    return () => { live = false; if (made) URL.revokeObjectURL(made); };
  }, [path, near, chat.me.id]);
  return (
    <span ref={frame} className="hc-poster" data-has-image={url ? "" : undefined}>
      <span className="hc-poster__title" aria-hidden="true">{title}</span>
      {url && <img src={url} alt={copy.apps.gimme.poster(title)} />}
    </span>
  );
}
