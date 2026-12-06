{ config, pkgs, lib, ... }:

let
  dotfiles = "${config.home.homeDirectory}/.dotfiles";

  # OpenMono (by Anomaly, the OpenCode team), Nerd Font patched. Not in nixpkgs
  # or Homebrew yet. Installs as family "OpenMono Nerd".
  openmono-nerd = pkgs.stdenvNoCC.mkDerivation rec {
    pname = "openmono-nerd";
    version = "1.001";
    src = pkgs.fetchzip {
      url = "https://github.com/anomalyco/openmono/releases/download/v${version}/OpenMonoNerd-${version}.zip";
      hash = "sha256-amkYYg7UxD2c70KpXrFATAtILtQ1RGYH+9dMOd/3x9w=";
    };
    installPhase = ''
      install -Dm644 -t $out/share/fonts/truetype ttf/*.ttf
    '';
  };
in

{
  home.username = "bytedance";
  home.homeDirectory = "/Users/bytedance";
  home.stateVersion = "24.11";
  home.packages = with pkgs; [
    # cli i use constantly
    ripgrep   # fast search
    fd        # fast find
    fzf       # fuzzy finder
    jq        # json on the command line
    yazi      # terminal file manager
    glow      # markdown renderer (herdr md-viewer plugin)
    lazygit
    neovim
    emacs-macport  # macOS-native Emacs (Yamamoto mac port): smooth scroll, native fullscreen
    # language toolchains
    go_1_25   # go compiler + tooling (pinned to 1.25)
    python3   # python interpreter
    python3Packages.ipython  # enhanced python repl
    # fonts: Hack for wezterm, OpenMono for the Herdr app
    nerd-fonts.hack
    openmono-nerd
  ];
  fonts.fontconfig.enable = true;
  home.sessionVariables.EDITOR = "nvim";

  programs.zsh = {
    enable = true;
    enableCompletion = true;           # tab completion (compinit)
    autosuggestion.enable = true;      # ghost text from history
    syntaxHighlighting.enable = true;  # commands turn green when valid
    initContent = ''
      bindkey '^f' autosuggest-accept
    '';
    shellAliases = {
      ".." = "cd ..";
      add = "git add .";
      push = "git push";
      pull = "git pull";
      m = "git switch main";
      cc = "claude --dangerously-skip-permissions";
      co = "codex --full-auto";
    };
  };

  programs.git.settings.user = {
    name = "Zhiyuan Yin";
    email = "zhiyuan.yin@bytedance.com";
  };

  # programs.starship = {
  #   enable = true;
  #   settings = {
  #     add_newline = false;
  #     format = "$directory$git_branch$git_status$cmd_duration$line_break$character";
  #     character = {
  #       success_symbol = "[❯](purple)";
  #       error_symbol = "[❯](red)";
  #     };
  #     cmd_duration.format = "[$duration]($style) ";
  #   };
  # };

  # Edit-in-place: the real file stays in my repo, ~/.config just points at it.
  home.file.".config/wezterm".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/wezterm";
  home.file.".config/nvim".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/nvim";
  home.file.".config/herdr".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.config/herdr";
  # Herdr desktop app mods. Only our own mod folders are linked: the rest of
  # ~/.config/herdr-app is written by the app. force: the link may already
  # exist from before this entry.
  home.file.".config/herdr-app/mods/md-viewer" = {
    source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/herdr-app-mods/md-viewer";
    force = true;
  };
  home.file.".claude/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.claude/settings.json";

  # Keep Pi's credential and runtime state local by linking only authored files and directories.
  home.file.".pi/agent/themes".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/themes";
  home.file.".pi/agent/extensions".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/extensions";
  home.file.".pi/agent/models.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/models.json";
  home.file.".pi/agent/settings.json".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.pi/agent/settings.json";

  home.file.".claude/CLAUDE.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".codex/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".config/opencode/AGENTS.md".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/AGENTS.md";
  home.file.".local/bin/dotfiles-sync-fork.sh".source =
    config.lib.file.mkOutOfStoreSymlink "${dotfiles}/home/.local/bin/dotfiles-sync-fork.sh";

  # Spotlight refuses to index apps that are symlinks into /nix/store, so the
  # symlink home-manager drops in "~/Applications/Home Manager Apps" is invisible
  # to Spotlight and the Dock. Create a real macOS alias in ~/Applications (an
  # indexed location) instead: Spotlight then finds Emacs, and launching it via
  # Spotlight/Dock goes through LaunchServices so the app activates and takes
  # keyboard focus (a bare `emacs` from the terminal does not).
  home.activation.aliasEmacsForSpotlight =
    lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      app="${pkgs.emacs-macport}/Applications/Emacs.app"
      dest="$HOME/Applications/Emacs.app"
      if [ -e "$app" ]; then
        run rm -rf "$dest"
        run ${pkgs.mkalias}/bin/mkalias "$app" "$dest"
      fi
    '';

  # Herdr desktop app settings we pin. The app owns the rest of
  # ~/.config/herdr-app/settings.json (zoom, theme, sizes...), so merge only these:
  # - font: OpenMono (see openmono-nerd above)
  # - option_as_alt: Option is Meta in the terminal (like wezterm), including
  #   Option+E/U/I/N/` that would otherwise start a dead-key accent
  home.activation.herdrAppSettings =
    lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      f="$HOME/.config/herdr-app/settings.json"
      run mkdir -p "$(dirname "$f")"
      [ -f "$f" ] || echo '{}' > "$f"
      tmp="$(mktemp)"
      ${pkgs.jq}/bin/jq '.font = "OpenMono Nerd" | .option_as_alt = "on"' "$f" > "$tmp" \
        && run cp "$tmp" "$f"
      rm -f "$tmp"
    '';

  # Register local Herdr plugins. Herdr keeps its plugin registry in
  # ~/.config/herdr/plugins.json (runtime state, gitignored), so link on every
  # switch; `herdr plugin link` is idempotent and works with no server running.
  home.activation.linkHerdrPlugins =
    lib.hm.dag.entryAfter [ "writeBoundary" ] ''
      herdr=/opt/homebrew/bin/herdr
      if [ -x "$herdr" ]; then
        for dir in "${dotfiles}"/herdr-plugins/*/; do
          [ -f "$dir/herdr-plugin.toml" ] || continue
          run "$herdr" plugin link "$dir" >/dev/null
        done
      fi
    '';

  # Weekly: rebase local main onto origin/main and push to the fork.
  # Aborts + notifies on conflict instead of force-pushing a broken tree.
  launchd.agents.dotfiles-sync-fork = {
    enable = true;
    config = {
      ProgramArguments = [
        "/bin/bash"
        "${config.home.homeDirectory}/.local/bin/dotfiles-sync-fork.sh"
      ];
      StartCalendarInterval = [
        { Weekday = 0; Hour = 16; Minute = 0; }  # Sunday 16:00 local
      ];
      StandardOutPath = "${config.home.homeDirectory}/Library/Logs/dotfiles-sync-fork.log";
      StandardErrorPath = "${config.home.homeDirectory}/Library/Logs/dotfiles-sync-fork.log";
    };
  };
}
