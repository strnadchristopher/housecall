import { copy } from "../../ui/copy";
import { useEffect, useMemo, useRef, useState } from "react";
import type { BrowserInput, BrowserState, ChordEntry, ChordId, ChordRegistry, LibraryItem, SharedSession, SharedView } from "../../core/chords";
import type { RequestCard } from "../../core/chat";
import type { ActivitySnapshot } from "../../data/activities";
import { ApiError } from "../../transport/api";
import type { PlexPlayer } from "../../transport/plex";
import { DjPlayer } from "../../transport/dj";
import type { VoiceStatus } from "../../transport/voice";
import { userName } from "../../data/people";
import type { Housecall } from "./chat";
import { BrowserInputQueue } from "./browserInputQueue";

interface PlexItem { id: string; title: string; kind: string; duration_ms: number; thumb?: boolean; year?: number | null }
interface Track { title: string; source: string; duration_ms: number }

const PAGE = 100;
const KIND = { gimme: "plex", steve: "dj", browser: "vm" } as const;
const CHORD = { plex: "gimme", dj: "steve", vm: "browser" } as const;
const sameView = (a: SharedView, b: SharedView) => a.type === b.type && ("id" in a ? a.id : "") === ("id" in b ? b.id : "");

/** ChordRegistry over the current activity, Plex, DJ, Gimme and VM routes. */
export function useLegacyChords(c: Housecall, voice: { status: VoiceStatus; live: boolean }, requests: RequestCard[], encryptedDm = false): ChordRegistry {
  const disabled = encryptedDm;
  const cap = c.capabilities;
  const me = c.auth?.user.id ?? "";
  const activity = c.activities[c.channel];
  const [error, setError] = useState("");
  const [pending, setPending] = useState(0);
  const [libraries, setLibraries] = useState<{ id: string; title: string }[]>([]);
  const [items, setItems] = useState<PlexItem[]>([]);
  const [more, setMore] = useState(false);
  const [pageItem, setPageItem] = useState<PlexItem>();
  const [film, setFilm] = useState<PlexItem>();
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [pageAttempt, setPageAttempt] = useState(0);
  const [subtitles, setSubtitles] = useState(false);
  const [manifest, setManifest] = useState<string>();
  const [tracks, setTracks] = useState<Track[]>([]);
  const [searching, setSearching] = useState(false);
  const [djAudio, setDjAudio] = useState<{ url: string; generation: number }>();
  const [djAttempt, setDjAttempt] = useState(0);
  const [vm, setVm] = useState<{ armed: boolean; phase: string; peer_id?: number }>();
  const [resetOutcome, setResetOutcome] = useState<NonNullable<BrowserState["resetOutcome"]>>();
  const pendingGimme = useRef<{ intent: string; key: string } | undefined>(undefined);
  const watchers = useRef(new Set<PlexPlayer>());
  const listeners = useRef(new Set<DjPlayer>());
  const latest = useRef({ activity, subtitles, live: voice.live, items, pageItem });
  latest.current = { activity, subtitles, live: voice.live, items, pageItem };
  // The revision the next command is checked against. A command's own reply can be ahead of the
  // snapshot in state; that lead counts only until the state moves (a new session restarts at 0).
  const ahead = useRef<{ from?: ActivitySnapshot; revision: number } | undefined>(undefined);
  const revision = { get current() { const lead = ahead.current; return lead && lead.from === latest.current.activity ? Math.max(lead.revision, lead.from?.revision ?? 0) : latest.current.activity?.revision ?? 0; } };
  const autoplay = useRef<string | undefined>(undefined);
  const lastLibrary = useRef<string | undefined>(undefined);
  const inputHandlers = useRef({ send: async (_event: BrowserInput) => {}, failed: async (_reason: unknown) => {} });
  const [inputs] = useState(() => new BrowserInputQueue(event => inputHandlers.current.send(event), reason => inputHandlers.current.failed(reason)));
  const configured = cap.plex === true || cap.dj === true || cap.vm_media === true;

  useEffect(() => {
    setError(""); setLibraries([]); setItems([]); setMore(false); setPageItem(undefined); setFilm(undefined); setTracks([]); setStarting(false);
    pendingGimme.current = undefined; autoplay.current = undefined; lastLibrary.current = undefined; inputs.clear();
  }, [c.channel, me]);
  useEffect(() => {
    if (me && c.channel && configured && !disabled) void c.loadActivity().catch(() => {});
  }, [c.channel, me, configured, voice.live, disabled]);
  useEffect(() => {
    for (const player of watchers.current) { if (activity) player.update(activity); player.subtitles(subtitles); }
    for (const player of listeners.current) if (activity) player.update(activity);
  }, [activity, subtitles]);

  const appName = (id: ChordId) => copy.chords[id];
  const explain = (reason: unknown, id: ChordId) => {
    if (reason instanceof ApiError) {
      if (reason.status === 502 || reason.status === 503) return copy.apps.unavailable(appName(id));
      if (reason.status === 429) return copy.apps.busy;
      if (reason.status === 403 && !latest.current.live) return copy.apps.joinFirst;
    }
    return reason instanceof Error ? reason.message : String(reason);
  };
  const stale = (reason: unknown) => reason instanceof ApiError && reason.status === 409;
  /** Runs one request. A stale revision refreshes the snapshot and drops the request; it is never resent. */
  const run = async (id: ChordId, work: () => Promise<void>): Promise<boolean> => {
    setError("");
    setPending(count => count + 1);
    try {
      if (disabled) throw new Error(copy.e2e.off.apps);
      await work();
      return true;
    } catch (reason) {
      if (stale(reason)) { await c.loadActivity().catch(() => {}); setError(copy.apps.changed); }
      else setError(explain(reason, id));
      return false;
    } finally { setPending(count => count - 1); }
  };
  const post = async (body: Record<string, unknown>) => {
    const result = await c.api.post<ActivitySnapshot>(`/api/channels/${c.channel}/activity/commands`, { expected_revision: revision.current, command: body });
    if (typeof result?.revision === "number") ahead.current = { from: latest.current.activity, revision: result.revision };
    await c.loadActivity();
  };
  const current = (): ChordId => (activity ? CHORD[activity.kind] : "gimme");
  const command = (body: Record<string, unknown>) => (latest.current.activity ? run(current(), () => post(body)) : Promise.resolve(false));

  const plexLive = activity?.kind === "plex" && voice.live && cap.plex === true && !disabled;
  const view: SharedView = (activity?.kind === "plex" && activity.view) || { type: "home" };
  const viewKey = `${view.type}:${"id" in view ? view.id : ""}`;
  if (view.type === "library") lastLibrary.current = view.id;

  // Shared navigation: every device loads the page the snapshot names.
  useEffect(() => {
    if (!plexLive) { setLoading(false); return; }
    let cancelled = false;
    const base = `/api/channels/${c.channel}/plex`;
    setLoading(true);
    if (view.type === "library") { setItems([]); setMore(false); }
    const load = async () => {
      if (view.type === "library") {
        const page = (await c.api.get<{ items: PlexItem[] }>(`${base}/items?section=${encodeURIComponent(view.id)}&start=0`)).items;
        if (!cancelled) { setItems(page); setMore(page.length >= PAGE); }
      } else if (view.type === "item") {
        const known = latest.current.items.find(candidate => candidate.id === view.id);
        if (!cancelled && known) setPageItem(known);
        const item = await c.api.get<PlexItem>(`${base}/metadata/${encodeURIComponent(view.id)}`);
        if (!cancelled) setPageItem(item);
      }
      if (view.type !== "item" || !libraries.length) {
        const list = (await c.api.get<{ libraries: { id: string; title: string }[] }>(`${base}/sections`)).libraries;
        if (!cancelled) setLibraries(list);
      }
    };
    void load().catch(reason => { if (!cancelled) setError(explain(reason, "gimme")); }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [plexLive, viewKey, c.channel, c.api, pageAttempt]);
  useEffect(() => { if (view.type !== "item") setPageItem(undefined); if (view.type !== "library") { setItems(prev => (view.type === "item" ? prev : [])); } }, [viewKey]);

  const plexMedia = activity?.kind === "plex" ? activity.playback.media_id : null;
  useEffect(() => {
    let cancelled = false;
    setManifest(undefined);
    setStarting(!!plexMedia && plexLive);
    if (plexMedia && plexLive)
      void c.api.post<{ manifest_url: string }>(`/api/channels/${c.channel}/plex/playback`, { rating_key: plexMedia })
        .then(async result => {
          if (cancelled) return;
          setManifest(result.manifest_url);
          // The person who pressed Play starts the film once it is ready, so it begins at the beginning.
          if (autoplay.current === plexMedia) { autoplay.current = undefined; await post({ type: "play" }).catch(reason => { if (stale(reason)) return c.loadActivity(); setError(explain(reason, "gimme")); }); }
        })
        .catch(reason => { if (!cancelled) setError(explain(reason, "gimme")); })
        .finally(() => { if (!cancelled) setStarting(false); });
    return () => { cancelled = true; };
  }, [plexMedia, plexLive, c.channel, c.api, attempt]);
  // The selected film's title, for people who were on another page when it was chosen.
  useEffect(() => {
    let cancelled = false;
    if (!plexMedia || !plexLive) { setFilm(undefined); return; }
    const known = latest.current.pageItem?.id === plexMedia ? latest.current.pageItem : latest.current.items.find(candidate => candidate.id === plexMedia);
    setFilm(known);
    if (!known) void c.api.get<PlexItem>(`/api/channels/${c.channel}/plex/metadata/${encodeURIComponent(plexMedia)}`).then(item => { if (!cancelled) setFilm(item); }).catch(() => {});
    return () => { cancelled = true; };
  }, [plexMedia, plexLive, c.channel, c.api]);

  const djTrack = activity?.kind === "dj" ? activity.playback.media_id : null;
  useEffect(() => {
    let cancelled = false;
    setDjAudio(undefined);
    if (djTrack && voice.live && cap.dj === true && !disabled)
      void c.api.get<{ track: { id: string; audio_url: string } | null }>(`/api/channels/${c.channel}/dj/playback`)
        .then(result => { if (!cancelled && result.track?.id === djTrack) setDjAudio({ url: result.track.audio_url, generation: djAttempt }); })
        .catch(reason => { if (!cancelled) setError(explain(reason, "steve")); });
    return () => { cancelled = true; };
  }, [djTrack, voice.live, c.channel, c.api, cap.dj, disabled, djAttempt]);

  const vmLive = activity?.kind === "vm" && cap.vm_media === true && !!me && voice.live && !disabled;
  // VoiceTransport exposes one stream per received track. The app needs one stable picture
  // containing the publisher's video and audio, regardless of which track arrives first.
  const browserStreams = useMemo(() => {
    if (!vmLive || vm?.peer_id === undefined) return [];
    const tracks = voice.status.streams.filter(stream => voice.status.sourcePeers?.[stream.id] === String(vm.peer_id)).flatMap(stream => stream.getTracks());
    return tracks.some(track => track.kind === "video") ? [new MediaStream(tracks)] : [];
  }, [vmLive, vm?.peer_id, voice.status.streams, voice.status.sourcePeers]);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setVm(undefined);
    if (!vmLive) return;
    const poll = async () => {
      try {
        const result = await c.api.get<NonNullable<typeof vm>>(`/api/channels/${c.channel}/vm/media`);
        if (!stopped) setVm(result);
      } catch { if (!stopped) setVm({ armed: false, phase: "unavailable" }); }
      if (!stopped) timer = setTimeout(() => void poll(), 1000);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [vmLive, c.channel, c.api]);
  const checkReset = async () => {
    const status = await c.api.get<{ operation?: string; outcome: string }>(`/api/channels/${c.channel}/vm/reset`);
    const known = ["pending", "reset", "rolled_back", "unknown"] as const;
    setResetOutcome(status.operation ? known.find(outcome => outcome === status.outcome) : undefined);
  };
  useEffect(() => {
    setResetOutcome(undefined);
    if (vmLive && cap.vm_reset === true) void checkReset().catch(() => {});
  }, [c.channel, vmLive, cap.vm_reset]);

  const nameOf = (id: string) => { const member = c.members.find(candidate => candidate.id === id); return member ? userName(member) : id; };
  const toItem = (item: PlexItem): LibraryItem => ({
    id: item.id, title: item.title, kind: item.kind, durationMs: item.duration_ms, year: item.year ?? undefined,
    poster: item.thumb ? `/api/channels/${c.channel}/plex/thumb/${encodeURIComponent(item.id)}` : undefined,
  });
  const session = (snapshot: ActivitySnapshot): SharedSession => {
    const controller = snapshot.controller && snapshot.controller.expires_at_ms > snapshot.server_time_ms ? snapshot.controller.user_id : undefined;
    return {
      kind: snapshot.kind === "plex" ? "watch" : snapshot.kind === "dj" ? "music" : "browser",
      chord: CHORD[snapshot.kind],
      playing: snapshot.playback.playing,
      positionMs: Math.max(0, Math.min(snapshot.playback.duration_ms ?? Infinity,
        snapshot.playback.position_ms + (snapshot.playback.playing ? Date.now() - snapshot.playback.anchored_at_ms : 0))),
      durationMs: snapshot.playback.duration_ms || undefined,
      hasMedia: !!snapshot.playback.media_id,
      mediaId: snapshot.playback.media_id ?? undefined,
      hostId: snapshot.host, hostName: nameOf(snapshot.host), isHost: snapshot.host === me,
      queue: snapshot.queue.map(track => ({ id: track.id, title: track.title, requestedBy: nameOf(track.requested_by), current: track.id === snapshot.playback.media_id })),
      votedSkip: snapshot.skip_votes.includes(me),
      view,
      controllerName: controller ? nameOf(controller) : undefined,
      isController: controller === me,
      askedControl: snapshot.control_requests.includes(me),
      controlRequests: snapshot.control_requests.map(id => ({ id, name: nameOf(id) })),
    };
  };

  const chords: ChordEntry[] = [
    ...(cap.gimme_dry_run === false || cap.plex === true ? [{ id: "gimme" as const, active: activity?.kind === "plex" }] : []),
    ...(cap.dj === true ? [{ id: "steve" as const, active: activity?.kind === "dj" }] : []),
    ...(cap.vm_media === true ? [{ id: "browser" as const, active: activity?.kind === "vm" }] : []),
  ];

  const navigate = async (next: SharedView) => { if (!sameView(next, view)) await command({ type: "navigate", view: next }); };
  inputHandlers.current = {
    send: async event => {
      if (disabled || !voice.live || latest.current.activity?.kind !== "vm" || latest.current.activity.controller?.user_id !== me) { inputs.clear(); return; }
      await c.api.post(`/api/channels/${c.channel}/vm/input`, { expected_revision: revision.current, event });
    },
    failed: async reason => {
      if (reason instanceof ApiError && (reason.status === 403 || reason.status === 409)) await c.loadActivity().catch(() => {});
      else if (!(reason instanceof ApiError && reason.status === 429)) setError(explain(reason, "browser"));
    },
  };
  useEffect(() => { inputs.clear(); return () => inputs.clear(); }, [c.channel, me, disabled, voice.live, activity?.controller?.user_id]);

  return {
    chords: disabled ? [] : chords, inCall: voice.live, error, busy: pending > 0,
    session: activity && !disabled ? session(activity) : undefined,
    gimme: {
      canRequest: cap.gimme_dry_run === false, canWatch: cap.plex === true, requests,
      libraries, items: items.map(toItem), item: pageItem && view.type === "item" && pageItem.id === view.id ? toItem(pageItem) : undefined,
      film: film ? toItem(film) : undefined,
      loading, more, starting, subtitles,
      player: activity?.kind === "plex" ? manifest : undefined,
    },
    steve: {
      results: tracks.map((track, index) => ({ index, title: track.title, seconds: Math.round(track.duration_ms / 1000) })),
      searching,
      player: activity?.kind === "dj" ? djAudio?.url : undefined,
      generation: djAudio?.generation,
    },
    browser: activity?.kind === "vm" && vm ? {
      phase: (["idle", "armed", "connecting", "live"] as const).find(phase => phase === vm.phase) ?? "unavailable",
      canStop: activity.host === me && vm.armed, canStart: activity.host === me && !vm.armed && vm.phase === "idle",
      canReset: cap.vm_reset === true, canDrive: cap.vm_input === true, resetOutcome,
      streams: browserStreams,
    } : undefined,

    clearError: () => setError(""),
    refresh: () => { if (disabled) return; setError(""); setPageAttempt(count => count + 1); setAttempt(count => count + 1); setDjAttempt(count => count + 1); void c.loadActivity().catch(reason => setError(explain(reason, current()))); },
    start: id => run(id, async () => { await c.api.post(`/api/channels/${c.channel}/activity`, { kind: KIND[id] }); await c.loadActivity(); }),
    request: (title, media) => run("gimme", async () => {
      const request = { media, query: title };
      const fingerprint = JSON.stringify([c.channel, request]);
      if (pendingGimme.current?.intent !== fingerprint) pendingGimme.current = { intent: fingerprint, key: crypto.randomUUID() };
      await c.api.post(`/api/channels/${c.channel}/gimme/requests`, { request, idempotency_key: pendingGimme.current.key });
      await c.refresh();
      pendingGimme.current = undefined;
    }),
    navigate,
    back: () => navigate(view.type === "item" && lastLibrary.current ? { type: "library", id: lastLibrary.current } : { type: "home" }),
    loadMore: async () => {
      if (view.type !== "library") return;
      const section = view.id;
      await run("gimme", async () => {
        const page = (await c.api.get<{ items: PlexItem[] }>(`/api/channels/${c.channel}/plex/items?section=${encodeURIComponent(section)}&start=${items.length}`)).items;
        const currentView = latest.current.activity?.view;
        if (currentView?.type !== "library" || currentView.id !== section) return;
        setItems(previous => [...previous, ...page.filter(item => !previous.some(known => known.id === item.id))]);
        setMore(page.length >= PAGE);
      });
    },
    playItem: async itemId => {
      const item = pageItem?.id === itemId ? pageItem : items.find(candidate => candidate.id === itemId);
      if (!item || !item.duration_ms) return;
      if (plexMedia === itemId) { await command({ type: "play" }); return; }
      autoplay.current = itemId;
      setStarting(true);
      if (!(await command({ type: "select", media_id: item.id, duration_ms: item.duration_ms }))) { autoplay.current = undefined; setStarting(false); }
    },
    retryFilm: () => { setError(""); setAttempt(count => count + 1); },
    toggleSubtitles: () => setSubtitles(value => !value),
    bindWatch: element => {
      let cancelled = false;
      let player: PlexPlayer | undefined;
      const path = manifest;
      if (!path || !plexLive) return () => {};
      void import("../../transport/plex").then(({ PlexPlayer }) => {
        if (cancelled) return;
        player = new PlexPlayer(element, c.api, setError);
        watchers.current.add(player);
        player.load(path);
        if (latest.current.activity) player.update(latest.current.activity);
        player.subtitles(latest.current.subtitles);
      }).catch(reason => setError(reason instanceof Error ? reason.message : String(reason)));
      return () => { cancelled = true; if (player) { watchers.current.delete(player); player.destroy(); } };
    },
    searchSongs: async query => {
      setSearching(true);
      await run("steve", async () => {
        setTracks((await c.api.post<{ results: Track[] }>(`/api/channels/${c.channel}/dj/search`, { query })).results);
      });
      setSearching(false);
    },
    queueSong: async index => {
      return run("steve", async () => {
        const track = tracks[index];
        if (track) await c.api.post(`/api/channels/${c.channel}/dj/queue`, { query: track.source });
        await c.loadActivity();
      });
    },
    voteSkip: async () => { await command({ type: "vote_skip" }); },
    bindMusic: (element, needsGesture) => {
      if (!djAudio || disabled || !voice.live || activity?.kind !== "dj") return () => {};
      const player = new DjPlayer(element, c.api, setError, needsGesture);
      listeners.current.add(player);
      void player.load(djAudio.url, c.channel);
      if (latest.current.activity) player.update(latest.current.activity);
      return () => { listeners.current.delete(player); player.destroy(); };
    },
    play: async () => { await command({ type: "play" }); },
    pause: async () => { await command({ type: "pause" }); },
    seek: async positionMs => { await command({ type: "seek", position_ms: Math.round(positionMs) }); },
    stop: () => run(current(), async () => { await c.api.delete(`/api/channels/${c.channel}/activity`); await c.loadActivity(); }),
    startBrowser: async () => { await run("browser", async () => { await c.api.post(`/api/channels/${c.channel}/vm/media`, { expected_revision: revision.current }); }); },
    stopBrowser: async () => { await run("browser", async () => { await c.api.delete(`/api/channels/${c.channel}/vm/media`); }); },
    checkBrowserReset: async () => { await run("browser", checkReset); },
    requestControl: async () => { await command({ type: "request_control" }); },
    renewControl: async () => { if (!disabled && latest.current.activity?.controller?.user_id === me) await post({ type: "renew_control" }).catch(() => c.loadActivity().catch(() => {})); },
    releaseControl: async () => { if (!disabled && latest.current.activity?.controller?.user_id === me) { inputs.clear(); await post({ type: "release_control" }).catch(() => c.loadActivity().catch(() => {})); } },
    handoffControl: async user_id => { inputs.clear(); await command({ type: "handoff", user_id }); },
    browserInput: event => {
      if (disabled || !voice.live || latest.current.activity?.kind !== "vm" || latest.current.activity.controller?.user_id !== me) return;
      inputs.push(event);
    },
  };
}
