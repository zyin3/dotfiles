#!/bin/sh
# Herdr markdown viewer. One script, four entrypoints (see herdr-plugin.toml):
#   action-browse     open the browser popup at the focused pane's cwd
#   action-open-link  open the viewer popup for a ctrl+clicked file:// link
#   pane-browse       glow's file browser in the current directory
#   pane-view         glow reader for $MD_VIEWER_FILE
set -eu

# The Herdr server may not inherit a login shell's PATH; glow and jq come from
# home-manager (home.nix).
PATH="/etc/profiles/per-user/${USER:-$(id -un)}/bin:$HOME/.nix-profile/bin:/run/current-system/sw/bin:/opt/homebrew/bin:$PATH"
export PATH

HERDR="${HERDR_BIN_PATH:-herdr}"
PLUGIN="${HERDR_PLUGIN_ID:-local.md-viewer}"
STYLE="${MD_VIEWER_STYLE:-dark}"

need_glow() {
  command -v glow >/dev/null 2>&1 && return 0
  echo "md-viewer: glow not found. Add it to home.packages and run ./rebuild.sh." >&2
  # Keep the popup open long enough to read the message.
  printf 'Press Enter to close.' >&2
  read -r _ || true
  exit 1
}

# Percent-decode a URL path (file:// links encode spaces and non-ASCII).
url_decode() {
  printf '%b' "$(printf '%s' "$1" | sed 's/+/%2B/g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g')"
}

case "${1:-}" in
  action-browse)
    dir=""
    if [ -n "${HERDR_PANE_ID:-}" ]; then
      dir=$("$HERDR" pane get "$HERDR_PANE_ID" 2>/dev/null |
        jq -r '.result.pane.foreground_cwd // .result.pane.cwd // empty' 2>/dev/null || true)
    fi
    [ -d "$dir" ] || dir="$HOME"
    # Pass the directory by env, not --cwd: pane commands are relative to the
    # plugin root, so changing their cwd would break `sh md-viewer.sh`.
    exec "$HERDR" plugin pane open --plugin "$PLUGIN" --entrypoint browser \
      --env "MD_VIEWER_DIR=$dir"
    ;;

  action-open-link)
    url="${HERDR_PLUGIN_CLICKED_URL:-}"
    # file:///abs/path or file://host/abs/path -> /abs/path
    path=$(printf '%s' "$url" | sed -E 's#^[Ff][Ii][Ll][Ee]://[^/]*##')
    path=$(url_decode "$path")
    if [ ! -f "$path" ]; then
      echo "md-viewer: not a file: $path" >&2
      exit 1
    fi
    exec "$HERDR" plugin pane open --plugin "$PLUGIN" --entrypoint viewer \
      --env "MD_VIEWER_FILE=$path"
    ;;

  pane-browse)
    need_glow
    cd "${MD_VIEWER_DIR:-$HOME}"
    exec glow --tui --style "$STYLE" .
    ;;

  pane-view)
    need_glow
    file="${MD_VIEWER_FILE:?MD_VIEWER_FILE not set}"
    cd "$(dirname "$file")"
    exec glow --tui --style "$STYLE" "$file"
    ;;

  *)
    echo "usage: md-viewer.sh action-browse|action-open-link|pane-browse|pane-view" >&2
    exit 2
    ;;
esac
