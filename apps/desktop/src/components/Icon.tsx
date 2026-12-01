/** Inline SVG icons, so the toolbar looks the same on Windows and macOS regardless of fonts. */
const PATHS: Record<string, string> = {
  group: "M3 5h18M3 12h18M3 19h18",
  subgroup: "M3 5h18M7 12h14M11 19h10M3 5v0M5 8v4h2M9 15v4h2",
  plus: "M12 5v14M5 12h14",
  info: "M12 8h.01M11 12h1v5h1M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18z",
  exec: "M5 6h14M5 10h14M5 14h10M5 18h7",
  para: "M14 4v16M18 4v16M18 4h-7a4 4 0 0 0 0 8h7",
  undo: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  redo: "M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3",
  trash: "M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3",
  renumber: "M4 6h2v6M4 12h4M4 16h3a1 1 0 0 1 0 2H5a1 1 0 0 0 0 2h3M12 6h8M12 12h8M12 18h8",
  gear: "M12 9a3 3 0 1 0 0 6a3 3 0 0 0 0-6zM12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1",
  check: "M5 12l4 4L19 6",
  firstline: "M4 4h16M12 20V9M8 13l4-4 4 4",
  clear: "M6 6l12 12M4 20h8M9 4h9M13 4l-4 16",
};

export function Icon({ name, size = 16 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name] ?? ""} />
    </svg>
  );
}
