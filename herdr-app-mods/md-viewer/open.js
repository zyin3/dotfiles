// Shared by main.js (the browser and the viewer) and link.js (clicks): decide what
// the viewer can show, and show a file in a viewer pane beside a terminal, keeping
// at most one viewer per tab.

import { panes, readTextFile, run } from "herdr";

export const MOD = "md-viewer";

export const MD = /\.(md|markdown|mdx)$/i;

// What the viewer shows for a file: { text } or { error }. readTextFile takes
// UTF-8 up to 1 MiB and is null for a missing file; a NUL byte means binary.
export async function readText(path) {
  let text;
  try {
    text = await readTextFile(path);
  } catch {
    return { error: "Can't show this file: it's binary, unreadable or over 1 MiB." };
  }
  if (text === null) return { error: "This file is missing." };
  if (text.includes("\0")) return { error: "Can't show this file: it's binary." };
  return { text };
}

// Whether a local file is text the viewer can show (Markdown or anything else).
export async function isText(path) {
  return (await readText(path)).text !== undefined;
}

export function openViewer(file, { pane, tab, line } = {}) {
  // Mod panes don't expose their props, so we can't tell which file an existing
  // viewer shows. Replace it instead of stacking a new split per click.
  for (const p of panes()) {
    if (p.mod === MOD && (!tab || p.tab === tab)) run("pane.close", { pane: p.pane });
  }
  const props = { file };
  if (line) props.line = line;
  const args = { direction: "right", mod: MOD, props };
  if (pane) args.pane = pane;
  run("pane.split", args);
}
