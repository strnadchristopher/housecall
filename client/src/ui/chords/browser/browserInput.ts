/** Pure mapping from this device's pointer and keys to the shared browser's input events. */

const NAMED: Record<string, string> = {
  " ": "spc", Enter: "ret", Backspace: "backspace", Tab: "tab", Escape: "esc",
  ArrowUp: "up", ArrowDown: "down", ArrowLeft: "left", ArrowRight: "right",
  Home: "home", End: "end", PageUp: "pgup", PageDown: "pgdn", Delete: "delete",
  "/": "slash", ".": "dot", "-": "minus", "=": "equal",
};

/** The server's key name for a KeyboardEvent.key, or undefined when the shared browser has no such key. */
export function keyName(key: string): string | undefined {
  if (NAMED[key]) return NAMED[key];
  if (key.length === 1 && /[a-z0-9]/i.test(key)) return key.toLowerCase();
  return undefined;
}

/** The largest axis value the server accepts: positions are absolute, 0..32767 across the guest screen. */
export const AXIS_MAX = 32767;

/**
 * Where a pointer is on the guest screen. The picture is letterboxed (object-fit: contain) inside `box`,
 * so the bars around it are outside the screen: undefined there.
 */
export function pointerAt(box: { left: number; top: number; width: number; height: number }, videoWidth: number, videoHeight: number, clientX: number, clientY: number): { x: number; y: number } | undefined {
  if (!videoWidth || !videoHeight || !box.width || !box.height) return undefined;
  const scale = Math.min(box.width / videoWidth, box.height / videoHeight);
  const width = videoWidth * scale, height = videoHeight * scale;
  const x = (clientX - box.left - (box.width - width) / 2) / width;
  const y = (clientY - box.top - (box.height - height) / 2) / height;
  if (x < 0 || x > 1 || y < 0 || y > 1) return undefined;
  return { x: Math.round(x * AXIS_MAX), y: Math.round(y * AXIS_MAX) };
}

export function buttonName(button: number): "left" | "middle" | "right" | undefined {
  return button === 0 ? "left" : button === 1 ? "middle" : button === 2 ? "right" : undefined;
}
