# herdr-app config

My setup for the Herdr desktop app (`herdr-app` + `herdr-core`), plus a Claude Code integration.
This folder is the live `~/.config/herdr-app`: Herdr redraws itself from it while it runs.
`.gitignore` is an allowlist. Herdr rewrites its shipped layouts and mods, its type files and
its state on every start, so only my files are tracked.

![The main-tasks layout with a demo project](docs/screenshots/overview.png)

A tour of every mod, with screenshots: [docs/mods.md](docs/mods.md).

## Install

```sh
git clone https://github.com/hupeyy/herdr-app-config ~/.config/herdr-app   # before Herdr's first start
```

On an existing install, clone elsewhere and copy the tracked files in. Then pick the
`main-tasks` layout (`ctrl-shift-l`, or Settings).

`settings.json` plays `sounds/windows-notify.mp3` for agent alerts. That file is Microsoft's
Windows 8 notification sound, so it is not in this repo: download it into `sounds/` from
https://www.myinstants.com/en/instant/windows-8-8-1-notify-system-generic-9559/ or remove the
`done` / `blocked` keys to use Herdr's own sounds.

## Layouts

| Layout | What it is |
|---|---|
| `main-tasks` | The daily layout: a root-workspace strip, dev workspace cards, the Tasks rail, a usage status bar |
| `main-vimnav` | `main` with `ctrl-h/j/k/l` moving between panes, Neovim style (`vim-nav`) |

## Mods

Screenshots of each one: [docs/mods.md](docs/mods.md).

| Mod | What it does |
|---|---|
| `space-tabs` | Top strip of root workspaces (a folder each); a click goes to the root's last dev workspace |
| `space-panel` | Sidebar cards, one per dev workspace (a Herdr space): tabs, panes and sub-agents, drag a tab to another card, Jira and GitHub buttons |
| `space-new` | New root or dev workspace dialog: folder, name, color, icon, shell or agent with a first message |
| `menu-spaces` | Right-click menu for cards: edit, lock, close |
| `tasks` | Jira and GitHub board and rail: my tickets, my PRs, review requests, detail views, **Start workspace** |
| `tabs-tasks` | Tab bar with a Tasks button next to Files and Changes, and window buttons |
| `pane-dev` | Pane header that shows a file tab's file |
| `files-dev`, `file-view` | File tree that opens files as tabs; editor tab that follows the disk and shows the git diff |
| `file-icons` | VS Code style icons (Material Icon Theme). `gen_icons.py` copies `icons.js` and `data.js` into each mod that draws them, because a mod cannot import from another mod's folder |
| `status-usage` | Status bar with Claude plan usage |
| `agents-space` | Agents list limited to the active space |
| `vim-nav` | `ctrl-h/j/k/l` pane moves for `main-vimnav` |

The `tasks` mod reads Jira credentials from `~/.config/jiratui/config.yaml` and GitHub through
the `gh` CLI. `status-usage` reads Claude Code's sign-in token from `~/.claude/.credentials.json`
and keeps it in memory. No credential is stored in this repo.

## Claude Code integration

`claude/herdr-resume.ps1` (Windows PowerShell) does two things.

**Resume after a reboot.** Herdr's core brings a lost terminal (reboot, logout, core crash)
back as an empty shell with the same address and labels, and it does not re-run the program.
The script stores each Claude session on its terminal as `hc` labels (`claude.session`,
`claude.mode`, `claude.cwd`), and the recovered shell resumes it.

```jsonc
// ~/.claude/settings.json
"SessionStart": [{ "hooks": [{ "type": "command",
  "command": "powershell -NoProfile -ExecutionPolicy Bypass -File \"<home>/.config/herdr-app/claude/herdr-resume.ps1\" start" }] }],
"SessionEnd":   [{ "hooks": [{ "type": "command",
  "command": "powershell -NoProfile -ExecutionPolicy Bypass -File \"<home>/.config/herdr-app/claude/herdr-resume.ps1\" end" }] }]
```

```powershell
# $PROFILE
if ($env:HC_TERMINAL_ID) { & "$env:USERPROFILE\.config\herdr-app\claude\herdr-resume.ps1" shell }
```

- Quitting Claude yourself (`/exit`, Ctrl+C) clears the record, so that pane stays a shell.
- Only the interactive session that owns the pane is recorded. Background jobs inherit
  `HC_TERMINAL_ID`, and they are skipped.
- Only the terminal's root shell resumes. A nested `powershell` does not.

**Claude in a shell pane.** Claude started from a shell reports itself to Herdr only while it
works, so an idle one showed the shell icon. `space-panel`, `pane-dev` and `tabs-tasks` treat a
shell pane with a `claude.session` label as Claude. `space-panel` also reads each session's
transcript (`space-panel/scan-work.mjs`) for the tickets it created or was handed and the PRs it
opened or reviewed. The card's Jira and GitHub buttons open all of them.

## hx: herdr for agents

`hx/hx.mjs` lets an agent (or you) drive herdr-app by name: list, make, rename, move and close
workspaces, dev workspaces and tabs, and talk to the agents in them (`send`, `ask`, `read`,
`wait`). It wraps `herdr-app do` and `hc`. Workspaces live in mod shared state, which only a mod
can write, so those changes go through a small bridge in `space-tabs` (request and answer files in
`data/hx`). `hx help` lists every command. New spaces open in the background, and closing refuses
a locked space, the caller's own space and working agents unless `--force`.

Put it on PATH (Git Bash and cmd/PowerShell):

```sh
printf '#!/bin/sh\nexec node "$HOME/.config/herdr-app/hx/hx.mjs" "$@"\n' > ~/.local/bin/hx && chmod +x ~/.local/bin/hx
printf '@node "%%USERPROFILE%%\\.config\\herdr-app\\hx\\hx.mjs" %%*\r\n' > ~/.local/bin/hx.cmd
```

### hx decide: decisions for Alex

Agents do not send decision tables. They add each decision once, Alex answers it once in the
**Decisions** panel (tab bar button with the open count; ⤢ opens it as a wide tab), and the answer
goes to the agent that acts on it.

```sh
hx decide add --ticket RIPPLE-4710 --decision "Rebase or merge dev in?" \
  --context "Plain words: what is going on, what each option means for Alex or the users." \
  --suggestion Merge --reason "keeps the review threads" --option Rebase --option Merge
                                   # prints D-n. --owner manager: the manager acts on the answer.
                                   # --command "<cmd>": an exact command Alex must run (Copy button).
                                   # --asker <target>: add it for another agent (the manager's seed).
hx decide list --open [--ticket K] [--json]      hx decide show D-3
hx decide answer D-3 "Merge"       # what the panel runs; saves, then sends to the owner
hx decide answer D-3 "explain the cost"   # asks for more: D-3 stays open as a question
hx decide reopen D-3               # an answer that was a question after all: open again
hx decide deliver D-3              # send again after a failed delivery (the panel's Retry)
hx decide withdraw D-3 --reason "PR merged"      hx decide link D-3 D-5
hx decide edit D-3 --context "..."               # context only
```

- **Store:** `~/.claude/decisions/decisions.jsonl`, append-only, one event per line (`add`,
  `answer`, `withdraw`, `link`, `edit`, `delivery`). The state is the fold of the events
  (`mods/decisions/store.js`, shared by hx and the mod). Writers take `decisions.jsonl.lock`, so
  ids (`D-n`) are never reused. `--store <file>` or `HX_DECISIONS` points at another store.
- **Delivery:** the owner gets `Decision D-n (<ticket>): <decision> -> Alex: <answer>`. The owner is
  the asker's pane, or the manager (`--owner manager`). When the asker's pane is gone or runs no
  agent, the answer goes to the manager: the first agent in the `managers` dev workspace
  (`HX_DECIDE_MANAGER` names another target). A failed send (a blocked agent) is recorded; the
  row stays in the Open view with Retry. The answer itself is saved before any send.
- **Jira context:** a group whose ticket holds a Jira key (`RIPPLE-4710`) shows the ticket's summary
  and status, and the key (Jira or Linear) opens the ticket's tab in the Tasks board (a herdr
  browser tab when the tasks mod is missing). The panel reads Jira with the
  jiratui credentials, at most once per key in 10 minutes, and shows the bare key when Jira fails.
- **Questions:** an answer that asks for more ("explain ...", "what/why/how ...", ends with `?`,
  the panel's Need more context button, or `--more`) does not close the decision. It gets status
  `question`, goes to the asker and to the manager, and stays in the Open view. The next answer
  decides (`--final` when the decision itself reads like a question). `show` lists every question.
- **Views only:** grouping by ticket, links and filters never merge records. Each keeps its id
  and answer. A decision is answered once: a second answer is refused (exit 2).

## Pokémon

Each dev workspace card shows a Poké Ball and its own Pokémon, after
[mathieucroset/herdr-pokemon-agents](https://github.com/mathieucroset/herdr-pokemon-agents) (MIT).
A new dev workspace gets a random one; the Edit dialog picks another (all 1,025, searchable).
The art is downloaded on first use into `data/pokemon-icons/` and is not in this repo:
animated sprites made the way [herdr-pokemon-agents](https://github.com/mathieucroset/herdr-pokemon-agents)
makes them (`mods/space-panel/pokemon-sprites.js`, a port of its `sprites.js`): the idle animation
from [PMDCollab/SpriteCollab](https://github.com/PMDCollab/SpriteCollab) (Pokémon Mystery Dungeon
pixel art by the SpriteCollab contributors, [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/);
each sprite's artists are listed in that repo's `tracker.json` and `credit_names.txt`), facing
down-right, 2× nearest neighbour, cut into a GIF with [ImageMagick](https://imagemagick.org)
(`winget install ImageMagick.ImageMagick`). An Idle without a Walk counts, and 4 Pokémon use a
form's sprite. The 37 SpriteCollab has no sprite for take
[Pokémon Showdown's gen5ani](https://play.pokemonshowdown.com/sprites/gen5ani/) GIF, and the 17 of
those that gen5ani lacks too a Black/White-style GIF made from the 2D still by
`mods/space-panel/tools/gen5-style/gen5gen.py` (Python with Pillow and numpy). A Pokémon with no
Idle, or a one-frame Idle (Arcanine, Rillaboom, Iron Thorns), uses its SpriteCollab Walk, so all
988 Pokémon SpriteCollab has show SpriteCollab art. A Pokémon falls back only when SpriteCollab
answers 404; a network failure is retried. The Edit dialog's Pokémon picker shows SpriteCollab's
Normal portraits (`mods/space-new/portraits.mjs` fetches all 1025 once, about 3 MB, into
`data/pokemon-portraits`), and its Update sprites button rebuilds every card's sprite,
fetches the portraits that changed, and logs what SpriteCollab added since the update before
(`mods/space-panel/sprite-update.mjs`, kept in `data/sprite-log.json`). Until a sprite is
built, a still menu icon from [PokeAPI/sprites](https://github.com/PokeAPI/sprites) shows. Names
from [PokeAPI](https://pokeapi.co). Pokémon and all related names are trademarks of Nintendo,
Creatures and GAME FREAK. This is an unofficial fan mod.

The Poké Ball is the classic 12-pixel sprite (seen from a little above), drawn from maps in
`mods/space-panel/pokeball-anim.ps1`: still when idle, popping open (closed, half open, open) on repeat when
an agent needs input, rocking one way, the other way, then bouncing while an agent works, and
turning flat about its centre with circling streaks while an agent's shell runs. Earlier
looks (a flat front view, the three-quarter PokeAPI sprite) are kept in `mods/space-panel/archive`.