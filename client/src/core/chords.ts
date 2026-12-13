/**
 * ChordRegistry: the Apps ("Chords" in code) the server reports as configured, and the shared
 * session (watch, music, browser) of the current conversation. An App that
 * is not configured never appears in `chords`.
 */
import type { RequestCard } from "./chat";

export type ChordId = "gimme" | "steve" | "browser";

export interface ChordEntry {
  id: ChordId;
  /** True while this Chord has a session running in the current conversation. */
  active: boolean;
}

export interface QueueItem {
  id: string;
  title: string;
  requestedBy: string;
  current: boolean;
}

/** The page of the Gimme library everyone in the call is looking at. */
export type SharedView = { type: "home" } | { type: "library"; id: string } | { type: "item"; id: string };

export interface SharedSession {
  kind: "watch" | "music" | "browser";
  /** Which App this session belongs to. */
  chord: ChordId;
  playing: boolean;
  positionMs: number;
  durationMs?: number;
  hasMedia: boolean;
  /** The selected film or track. */
  mediaId?: string;
  hostId: string;
  hostName: string;
  isHost: boolean;
  queue: QueueItem[];
  votedSkip: boolean;
  /** Gimme: shared navigation. Everyone sees this page. */
  view: SharedView;
  /** Shared browser: who is driving, and who asked to. */
  controllerName?: string;
  isController: boolean;
  askedControl: boolean;
  controlRequests: { id: string; name: string }[];
}

export interface Library {
  id: string;
  title: string;
}

export interface LibraryItem {
  id: string;
  title: string;
  kind: string;
  durationMs: number;
  year?: number;
  /** Authenticated path of the poster, when the item has one. */
  poster?: string;
}

export interface Song {
  index: number;
  title: string;
  seconds: number;
}

export interface BrowserState {
  phase: "unavailable" | "idle" | "armed" | "connecting" | "live";
  canStop: boolean;
  /** The host can start the browser's picture. */
  canStart: boolean;
  /** The server supports the offline reset check. */
  canReset: boolean;
  /** The server accepts pointer and key input for the browser. */
  canDrive: boolean;
  streams: MediaStream[];
  /** Outcome of the last reset the server remembers, if any. */
  resetOutcome?: "pending" | "reset" | "rolled_back" | "unknown";
}

/** One pointer or key event for the shared browser. Pointer coordinates are 0..32767 on each axis. */
export type BrowserInput = { type: "key"; key: string } | { type: "pointer"; x: number; y: number } | { type: "click"; button: "left" | "middle" | "right" | "wheel-up" | "wheel-down" };

export interface ChordState {
  chords: ChordEntry[];
  /** Shared playback is heard and seen only by people in the call. */
  inCall: boolean;
  session?: SharedSession;
  error: string;
  /** A request to the server is in flight (start, page turn, play). */
  busy: boolean;
  gimme: {
    canRequest: boolean; canWatch: boolean; requests: RequestCard[]; libraries: Library[]; items: LibraryItem[];
    /** The item of an item page, or the film that is selected. */
    item?: LibraryItem;
    /** The film that is selected for the call, whatever page is showing. */
    film?: LibraryItem;
    /** The page's content is being fetched. */
    loading: boolean;
    /** More items exist past the ones loaded. */
    more: boolean;
    /** Play was pressed and the film is being prepared. */
    starting: boolean;
    subtitles: boolean; player?: string;
  };
  steve: { results: Song[]; searching: boolean; player?: string; generation?: number };
  browser?: BrowserState;
}

export interface ChordRegistry extends ChordState {
  clearError(): void;
  refresh(): void;
  /** Starts the App's shared session in this call. Resolves true when it started. */
  start(id: ChordId): Promise<boolean>;
  request(title: string, media: "movie" | "tv"): Promise<boolean>;
  /** Turns the shared page: everyone in the call follows. */
  navigate(view: SharedView): Promise<void>;
  /** Back from where the shared page is. */
  back(): Promise<void>;
  loadMore(): Promise<void>;
  /** Selects the film for everyone and starts it once it is ready. */
  playItem(itemId: string): Promise<void>;
  /** Asks again for the selected film after it failed to load. */
  retryFilm(): void;
  toggleSubtitles(): void;
  /** Binds the shared film to a player element; returns a disposer. */
  bindWatch(element: HTMLVideoElement): () => void;
  searchSongs(query: string): Promise<void>;
  queueSong(index: number): Promise<boolean>;
  voteSkip(): Promise<void>;
  bindMusic(element: HTMLAudioElement, needsGesture?: (required: boolean) => void): () => void;
  play(): Promise<void>;
  pause(): Promise<void>;
  seek(positionMs: number): Promise<void>;
  stop(): Promise<boolean>;
  startBrowser(): Promise<void>;
  stopBrowser(): Promise<void>;
  checkBrowserReset(): Promise<void>;
  requestControl(): Promise<void>;
  renewControl(): Promise<void>;
  releaseControl(): Promise<void>;
  handoffControl(personId: string): Promise<void>;
  /** Sends one input event. Dropped (never resent) when the session moved on. */
  browserInput(event: BrowserInput): void;
}
