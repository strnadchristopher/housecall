import { createContext, useContext } from "react";

/** Presentation state only: which view, which side panel, which phone screen. */
export type SettingsSection = "housecall" | "security" | "qr" | "account" | "appearance" | "devices" | "notifications" | "call" | "report" | "server" | "invites" | "access" | "invite-people" | "channels" | "roles" | "reports" | "integrations" | "about";
export type SideTab = "chat" | "people" | "pins" | "search";
export type Side = { kind: "tabs"; tab: SideTab };

/** The call stage owns the center while you are in (or joining) a call and are looking at that call's conversation. */
export function isStaged(call: { phase: string; conversationId?: string }, currentId: string | undefined, main: "chat" | "settings"): boolean {
  return main === "chat" && (call.phase === "live" || call.phase === "connecting" || call.phase === "failed") && !!currentId && call.conversationId === currentId;
}

/** Tabs shown in the right column. Chat is a tab only while you are in a call and its stage owns the center. */
export function sideTabs(inCall: boolean): SideTab[] {
  return [...(inCall ? ["chat" as const] : []), "people", "pins", "search"];
}

/** Whether the wide-screen right column is shown. Not a secret: kept in localStorage under this key. */
export const SIDE_OPEN_KEY = "hc-side-open";
export function readSideOpen(stored: string | null): boolean {
  return stored !== "0";
}

export interface Nav {
  /** A stream preview requests focus after the real roster and media arrive. */
  watchStream?: { conversationId: string; personId: string };
  /** Bumped when the app picker wants the stage to bring the running app to the front. */
  appFocus?: number;
  left: "channels" | "dm";
  main: "chat" | "settings";
  /** null = the settings root: on a phone the list of sections, on wide screens the first section. */
  section: SettingsSection | null;
  side: Side;
  /** Wide screens only: the right column is shown. The header's one button toggles it. */
  sideOpen: boolean;
  /** Phone only: which screen of the stack is on top, and whether the side sheet is up. */
  screen: "list" | "main";
  sheet: boolean;
}

export interface NavApi extends Nav {
  set(next: Partial<Nav>): void;
}

export const NavContext = createContext<NavApi | undefined>(undefined);

export function useNav(): NavApi {
  const nav = useContext(NavContext);
  if (!nav) throw new Error("Nav is provided by AppShell");
  return nav;
}