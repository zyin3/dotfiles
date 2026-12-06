// Cmd-click (ctrl-click off macOS) on a file path or file:// link in a terminal
// opens it in a pane beside that terminal: Markdown rendered, any other text file
// in a read-only code view (at the clicked :line, if any). Binary files, folders
// and text over 1 MiB pass to the system opener.

import { isText, openViewer } from "./open.js";

export async function handleLink({ link, source }) {
  // path is null for remote or unresolved files: let the next handler (or the
  // system opener) have those.
  if (link.kind !== "file" || !link.path || source.machine) return "pass";
  if (!(await isText(link.path))) return "pass";
  // A pane without a tab (a window or overlay terminal) still gets a split of the
  // focused pane.
  openViewer(link.path, { pane: source.pane ?? undefined, tab: source.tab ?? undefined, line: link.line });
  return "handled";
}
