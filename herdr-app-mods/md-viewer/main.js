// File viewer for the Herdr app. One mod, two faces:
//   props.file        a pane showing that file: Markdown rendered (following links
//                     to other text files), any other text file in a read-only
//                     code view, scrolled to props.line when given. It reloads
//                     when the file changes.
//   (no file)         the browser dialog (mod.open:md-viewer, cmd-shift-m): markdown
//                     files under the focused terminal's folder, filter as you type,
//                     ↑/↓ to preview, Enter or click to open beside the terminal.
// Ctrl/Cmd-clicks on text file paths in terminals arrive through link.js.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextView, ScrollHandle, Editor, EditorState } from "gpui-base";
import { exec, watchFolder, focused, panes, props, run, closeOverlay, theme, settings, home, checking } from "herdr";
import { MOD, MD, readText, isText, openViewer } from "./open.js";
const MAX_FILES = 3000; // listing cap, so a huge folder (or ~) stays quick
const MAX_ROWS = 400; // rows drawn at once; filtering narrows the rest
// Herdr's UI font ships only a regular face, so Markdown bold, italic and headings
// render flat in it. The system font has every weight and style.
const PROSE_FONT = ".SystemUIFont";
// Code view: the editor's language from the file extension, as the shipped files
// mod names them; an unknown language shows plain text. Languages the editor has
// no grammar for borrow the closest one (checked by eye in the viewer): Thrift and
// Protobuf read well as C (struct/enum keywords, field ids, comments), Nix and
// shell dotfiles as sh (# comments, strings).
const LANG = {
  ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", cjs: "js",
  toml: "yaml", yml: "yaml", jsonc: "json", svelte: "html", vue: "html", htm: "html",
  thrift: "c", proto: "c",
  nix: "sh", zshrc: "sh", bashrc: "sh", zprofile: "sh", profile: "sh",
};
const MAX_CODE = 400000; // characters; the editor gets slow past this
const language = (p) => {
  const m = /\.([^./]+)$/.exec(p);
  const ext = m ? m[1].toLowerCase() : "txt";
  return LANG[ext] ?? ext;
};

// Markdown files under the current folder, relative paths. ripgrep respects
// .gitignore and skips hidden folders; find is the fallback without it.
const LIST = `
if command -v rg >/dev/null 2>&1; then
  rg --files --max-depth 8 --iglob '*.{md,markdown,mdx}'
else
  find . -maxdepth 8 \\( -name '.*' -o -name node_modules \\) -prune -o -type f \\( -iname '*.md' -o -iname '*.markdown' -o -iname '*.mdx' \\) -print | sed 's#^\\./##'
fi 2>/dev/null | head -n ${MAX_FILES}`;

const dirname = (p) => p.replace(/\/[^/]*$/, "") || "/";
const basename = (p) => p.replace(/^.*\//, "");

// POSIX join + normalize ("a/./b/../c").
function resolve(base, rel) {
  const out = [];
  for (const s of (rel.startsWith("/") ? rel : `${base}/${rel}`).split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") out.pop();
    else out.push(s);
  }
  return "/" + out.join("/");
}

function tilde(p) {
  const h = home();
  return p === h ? "~" : p.startsWith(h + "/") ? "~" + p.slice(h.length) : p;
}

// Notes written for Obsidian-style tools use a few things plain Markdown doesn't
// have. Turn them into what the renderer understands:
//   --- yaml ---        front matter -> a yaml code block (not a setext heading)
//   > [!note] Title     callout marker -> "**Note: Title**"
//   [[name|label]]      wikilink -> a file:// link when name.md is in the repo
// Code blocks are left alone.
function prepare(text, index) {
  let front = "";
  const fm = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/.exec(text);
  if (fm) {
    front = "```yaml\n" + fm[1] + "\n```\n\n";
    text = text.slice(fm[0].length);
  }
  const parts = text.split(/(^```[\s\S]*?^```[ \t]*$)/m);
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i]
      .replace(/^([ \t]*>[ \t]*)\[!(\w+)\][+-]?[ \t]*(.*)$/gm, (_m, q, kind, title) => {
        const label = kind[0].toUpperCase() + kind.slice(1).toLowerCase();
        // An empty quote line after it keeps the title its own paragraph.
        return `${q}**${label}${title ? `: ${title}` : ""}**\n${q.trimEnd()}`;
      })
      .replace(/(!?)\[\[([^\]|#\n]+)(#[^\]|\n]*)?(?:\|([^\]\n]+))?\]\]/g, (all, embed, name, _anchor, label) => {
        if (embed) return all;
        const target = index?.[name.trim().toLowerCase()];
        const shown = (label ?? name).trim();
        return target ? `[${shown}](<file://${encodeURI(target)}>)` : shown;
      });
  }
  return front + parts.join("");
}

// Markdown files in the repo (or folder) holding `dir`, by lowercased name
// without extension, for resolving wikilinks.
const INDEX = `
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
cd "$root" || exit 1
echo "$root"
if command -v rg >/dev/null 2>&1; then
  rg --files --iglob '*.{md,markdown,mdx}'
else
  find . \\( -name '.*' -o -name node_modules \\) -prune -o -type f -iname '*.md' -print | sed 's#^\\./##'
fi 2>/dev/null | head -n 20000`;

async function wikiIndex(dir) {
  const r = await exec("sh", ["-c", INDEX], { cwd: dir, timeout: 15000 }).catch(() => null);
  const [root, ...files] = (r?.stdout ?? "").split("\n").filter(Boolean);
  const index = {};
  if (!root) return index;
  for (const f of files) {
    const key = basename(f).replace(MD, "").toLowerCase();
    if (!(key in index)) index[key] = `${root}/${f}`;
  }
  return index;
}

function openExternally(target) {
  exec("open", [target]).catch(() => exec("xdg-open", [target]).catch(() => {}));
}

// UTF-16 offset where 1-based `line` starts (the end of the text past the last line).
function lineOffset(text, line) {
  let at = 0;
  for (let n = 1; n < line; n++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return text.length;
    at = nl + 1;
  }
  return at;
}

export default class MarkdownViewer extends View {
  init(_props, cx) {
    // props() from "herdr" is the source of truth (the init argument isn't a
    // pane's props), as in the shipped mods.
    const p = props() ?? {};
    this.mode = p.file ? "view" : "browse";
    if (this.mode === "view") this.initView(p.file, cx);
    else this.initBrowse(cx);
  }

  async close() {
    this.watch?.cancel();
    this.code?.release();
  }

  // ---------- viewer pane ----------

  initView(file, cx) {
    this.history = [];
    this.pane = null;
    this.show(file, cx, props()?.line);
    // Find our own pane so its title can follow the file instead of saying
    // "md-viewer". Mod panes can't see their own id, but every viewer names its
    // pane, so a new one is the only unnamed md-viewer pane (focus breaks a tie
    // when two open at once). The pane may not be listed yet, so retry briefly.
    if (checking()) return;
    this.findPane(cx, 0);
  }

  findPane(cx, tries) {
    cx.timer.after(150, (cx) => {
      let mine = panes().filter((p) => p.mod === MOD && !p.name);
      if (mine.length > 1) mine = mine.filter((p) => p.focused);
      if (mine.length !== 1) {
        if (tries < 20) this.findPane(cx, tries + 1);
        return;
      }
      this.pane = mine[0].pane;
      this.rename();
      cx.notify();
    });
  }

  rename() {
    if (this.pane && !checking()) run("pane.rename", { pane: this.pane, name: basename(this.file) });
  }

  // `line` (1-based) scrolls the code view there on first load.
  show(file, cx, line) {
    this.file = file;
    this.doc = null;
    this.code?.release();
    this.code = null;
    this.line = line;
    this.rename();
    this.load(cx);
    this.follow(cx);
  }

  load(cx) {
    const file = this.file;
    cx.spawn(async (cx) => {
      const doc = await readText(file);
      if (this.file !== file) return;
      // Keep showing the last good text if a save is caught half-written.
      if (doc.error && this.doc?.text !== undefined) return;
      if (doc.text !== undefined) {
        if (MD.test(file)) {
          if (doc.text.includes("[[") && !checking()) this.index ??= await wikiIndex(dirname(file));
          if (this.file !== file) return;
          doc.text = prepare(doc.text, this.index);
        } else {
          this.showCode(doc.text);
        }
      }
      this.doc = doc;
      cx.notify();
    });
  }

  showCode(text) {
    if (text.length > MAX_CODE) text = text.slice(0, MAX_CODE) + "\n… (file truncated)";
    if (this.code) {
      // A reload: keep the editor (and where you are in it) when the text changed.
      if (this.code.value() !== text) this.code.set_value(text);
      return;
    }
    const t = theme();
    this.code = EditorState.new({
      language: language(this.file),
      value: text,
      readonly: true,
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
    if (this.line) {
      const at = lineOffset(text, this.line);
      this.code.set_selected_range({ start: at, end: at });
    }
  }

  // Reload whenever the file changes on disk (agents rewrite docs while you read).
  follow(cx) {
    this.watch?.cancel();
    if (checking()) return;
    const file = this.file;
    const dir = dirname(file);
    cx.spawn(async (cx) => {
      for (;;) {
        const watch = watchFolder(dir);
        this.watch = watch;
        let changed;
        try {
          changed = await watch;
        } catch {
          return; // folder gone or not watchable: the view just stops updating
        }
        if (this.file !== file || !changed.length) return; // switched file, or cancelled
        if (changed.some((c) => c === file || c === dir)) this.load(cx);
      }
    });
  }

  // A link inside the rendered document: text files open here, the rest go to
  // the system (browser, default app).
  followLink(url, cx) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^file:/i.test(url)) return openExternally(url);
    let path = url.replace(/^file:\/\/[^/]*/i, "").replace(/[?#].*$/, "");
    try {
      path = decodeURIComponent(path);
    } catch {}
    if (!path) return; // an in-page anchor
    path = resolve(dirname(this.file), path);
    cx.spawn(async (cx) => {
      if (!(await isText(path))) return openExternally(path);
      this.history.push(this.file);
      this.show(path, cx);
      cx.notify();
    });
  }

  back(cx) {
    const prev = this.history.pop();
    if (prev) this.show(prev, cx);
    cx.notify();
  }

  renderView(t) {
    const header = h_flex()
      .h(30)
      .flex_none()
      .px(12)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.chrome)
      .text_size(12)
      .when(this.history.length > 0, (el) =>
        el.child(
          div()
            .id("mdv-back")
            .px(6)
            .rounded(5)
            .text_color(t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => this.back(cx))
            .child("‹ Back"),
        ),
      )
      // The pane title shows the file name once renamed; say it here only if it can't.
      .when(!this.pane, (el) => el.child(div().flex_none().font_semibold().text_color(t.foreground).child(basename(this.file))))
      .child(div().flex_1().truncate().text_color(t.dim).child(tilde(dirname(this.file))));

    let body;
    if (!this.doc) body = div().p(16).text_color(t.dim).child("Loading…");
    else if (this.doc.error) body = div().p(16).text_color(t.muted).child(this.doc.error);
    else if (this.code) {
      const font = settings();
      body = Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).size_full();
    } else
      body = TextView.markdown(`mdv-${this.file}`, this.doc.text)
        .selectable(true)
        .scrollable(true)
        .on_link_click((url, cx) => this.followLink(url, cx))
        .size_full()
        .px(24)
        .py(16)
        .font_family(PROSE_FONT)
        .text_size(14)
        .text_color(t.foreground);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.background)
      .child(header)
      .child(div().flex_1().min_h(0).child(body));
  }

  // ---------- browser dialog ----------

  initBrowse(cx) {
    this.dir = focused()?.cwd ?? home();
    this.files = null; // relative paths, null while listing
    this.filter = "";
    this.at = 0;
    this.previews = {}; // abs path -> { text } | { error }
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Filter markdown files…" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      this.preview(cx);
      cx.notify();
    });
    this.input.on("submit", (_e, _cx) => this.open(this.matches()[this.at]));
    this.input.focus();
    if (checking()) return;
    cx.timer.after(600, () => this.input.focus());
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", LIST], { cwd: this.dir, timeout: 15000 }).catch(() => null);
      const depth = (f) => f.split("/").length;
      this.files = (r?.stdout ?? "")
        .split("\n")
        .filter((f) => f && MD.test(f))
        .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
      this.preview(cx);
      cx.notify();
    });
  }

  matches() {
    const terms = this.filter.toLowerCase().split(/\s+/).filter(Boolean);
    const all = this.files ?? [];
    return terms.length ? all.filter((f) => terms.every((w) => f.toLowerCase().includes(w))) : all;
  }

  preview(cx) {
    const rel = this.matches()[this.at];
    if (!rel) return;
    const abs = resolve(this.dir, rel);
    if (this.previews[abs]) return;
    this.previews[abs] = { loading: true };
    cx.spawn(async (cx) => {
      const doc = await readText(abs);
      if (doc.text !== undefined) doc.text = prepare(doc.text, null); // wikilinks as plain labels
      this.previews[abs] = doc;
      cx.notify();
    });
  }

  select(i, cx) {
    this.at = i;
    this.scroll.scroll_to_item(i);
    this.preview(cx);
    cx.notify();
  }

  open(rel) {
    if (!rel) return;
    closeOverlay(props().overlay);
    openViewer(resolve(this.dir, rel), { tab: focused()?.tab ?? undefined });
  }

  renderBrowse(t) {
    const all = this.matches();
    const rows = all.slice(0, MAX_ROWS);
    this.at = Math.min(this.at, Math.max(0, rows.length - 1));
    const selected = rows[this.at];
    const shown = selected ? this.previews[resolve(this.dir, selected)] : null;

    const list = v_flex()
      .id("mdv-list")
      .w(340)
      .flex_none()
      .min_h(0)
      .overflow_y_scrollbar()
      .track_scroll(this.scroll)
      .children(
        rows.map((rel, i) =>
          v_flex()
            .id(`mdv-row-${i}`)
            .px(10)
            .py(5)
            .rounded(7)
            .cursor_pointer()
            .when(i === this.at, (el) => el.bg(t.hover))
            .hover((s) => s.bg(t.hover))
            .on_hover((hovered, cx) => hovered && i !== this.at && this.select(i, cx))
            .on_click(() => this.open(rel))
            .child(div().truncate().text_size(13).text_color(t.foreground).child(basename(rel)))
            .when(rel.includes("/"), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(dirname(rel)))),
        ),
      );

    let note = null;
    if (this.files === null) note = "Looking for markdown files…";
    else if (!this.files.length) note = `No markdown files under ${tilde(this.dir)}`;
    else if (!all.length) note = "Nothing matches.";

    const pane = !shown || shown.loading
      ? div().p(16).text_color(t.dim).child(selected ? "Loading…" : "")
      : shown.error
        ? div().p(16).text_color(t.muted).child(shown.error)
        : TextView.markdown(`mdv-preview-${selected}`, shown.text)
            .scrollable(true)
            .size_full()
            .px(20)
            .py(14)
            .font_family(PROSE_FONT)
            .text_size(13)
            .text_color(t.foreground);

    const count = this.files === null ? "" : all.length > rows.length ? `${rows.length} of ${all.length}` : `${all.length}`;

    return v_flex()
      .id("mdv-browser")
      .track_focus(this.handle)
      .size_full()
      .min_h(0)
      .p(18)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .on_key_down((e, cx) => {
        const n = rows.length;
        if (e.key === "escape") return closeOverlay(props().overlay);
        if (!n) return;
        if (e.key === "down") this.select((this.at + 1) % n, cx);
        else if (e.key === "up") this.select((this.at + n - 1) % n, cx);
        else return;
        cx.stop_propagation();
      })
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(div().flex_none().text_size(15).font_semibold().text_color(t.foreground).child("Markdown"))
          .child(div().flex_1().truncate().text_size(12).text_color(t.dim).child(tilde(this.dir)))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(count))
          .child(
            div()
              .id("mdv-esc")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => closeOverlay(props().overlay))
              .child("Esc"),
          ),
      )
      .child(
        h_flex()
          .h(36)
          .flex_none()
          .px(10)
          .items_center()
          .rounded(9)
          .border_1()
          .border_color(t.accent)
          .bg(t.background)
          .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)),
      )
      .child(
        note
          ? div().flex_1().p(16).text_color(t.dim).child(note)
          : h_flex()
              .flex_1()
              .min_h(0)
              .gap(12)
              .child(list)
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .h_full()
                  .rounded(9)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.background)
                  .overflow_hidden()
                  .child(pane),
              ),
      );
  }

  render() {
    const t = theme();
    return this.mode === "view" ? this.renderView(t) : this.renderBrowse(t);
  }
}
