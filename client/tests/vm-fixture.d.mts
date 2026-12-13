export interface QmpEvent { type: string; data: { down?: boolean; axis?: string; value?: number; button?: string; key?: { type: string; data: string } } }
export function vmBridge(directory: string, action: string, body?: unknown): Promise<any>;
export function vmEvents(directory: string): Promise<QmpEvent[]>;
export function startVmFixture(directory: string): Promise<{ env: Record<string, string>; stop(): Promise<void> }>;
