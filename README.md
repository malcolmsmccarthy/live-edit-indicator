# Live edit indicator

A small VS Code extension for a home lab workspace. It shows, at a glance, what Claude is
doing in the git-tracked projects:

| icon | colour | meaning |
|---|---|---|
| 💬 (blinks) | orange | Claude is typing in this file right now |
| ⏳ | orange | started, not being typed this second |
| 👀 | blue | done, waiting for your OK |
| 🗑️ | red | deleted, waiting for your OK |
| none | plain | confirmed (committed) |

Folders show the most active state inside them. While a file is being typed, the status bar spins
"Claude is typing: <file>" (click it to open the file), and in the open file the lines being typed are highlighted with
a "💬 Claude is typing…" tag on the newest line. Saves you make in the editor never count as typing.

In a 👀 file, the lines that differ from its last approved version are tinted blue. Above each changed block, VS Code
draws a line reading `=== 👀 BEGIN · N lines waiting for your OK ===` with ✅ Approve, 📝 Ask Claude, ↩️ Discard and
🔍 Compare for that block alone, and below it a line reading `=== END ===`. Where text was taken out, the line reads
`=== 🗑️ N lines removed here ===`, with ↩️ Restore in place of Discard. The scroll bar marks the same places, so a long
file can be skimmed. All of it goes away when you approve.

States come from git (the built-in git extension): an unstaged or untracked change is "started", a staged change is
"waiting for your OK", and a commit confirms it. Claude stages a file when its change is done and commits only after you
say OK. Settings: `liveEdit.typingSeconds` (4), `liveEdit.blink` (true), `liveEdit.follow` (true),
`liveEdit.reviewTint` (true), `liveEdit.inboxPath`, and since 0.6.0 `liveEdit.typeInEditor` (true),
`liveEdit.typingSpeed` (40) and `liveEdit.typingQueuePath`.

## Typing in the editor (0.6.0)

When Claude changes a file that an editor shows, the change is typed into that editor one character at a time and
then saved, so you see each character arrive instead of whole lines. The speedometer at the top right of the editor,
first in the row beside the file tabs, opens the dial **Claude's typing speed** in the bottom panel (since 0.9.0):

| to | do this |
|---|---|
| set any speed | drag the needle, or press anywhere on the dial |
| step by 1 | scroll over the dial, one wheel step at a time; or click the dial and press ↑ or ↓ (→ and ← too) |
| step by 10 | the same with Shift held, or Page Up and Page Down; or the −10 and +10 buttons |
| type it | click the number under the dial, type 1 to 200 and press Enter; ↑ and ↓ there step by 1 |
| go to either end | Home (1) or End (200), with the dial clicked |
| skip the typing effect | Instant; press it again to go back to the speed before |

A new speed applies at once, even in the middle of a change. The small triangle outside the band marks the default, 40.
VS Code has no dial control of its own, and neither has VSCode Elements 2.5.1, the community's VS Code-styled controls,
so the dial is drawn by the extension (`speed-gauge.js` and `media/`).

- A file that no editor shows is typed on disk, as before.
- Claude never types into a file with unsaved changes. If the file changes while Claude types (because you typed in it,
  say), the typing stops, the file is not saved, and a message says so.
- How it works: the typing helper (`tools/livetype.py`) leaves the change in the queue folder,
  `/srv/work/.claude-typing`. A VS Code window that shows the file takes it, types it, saves the file and
  reports back, and the helper checks that the saved file is exactly the intended text. When no window takes the change
  within a second, the helper types it on disk. The code is in `typing.js`, and `test/typing-test.js` tests it, also
  together with the real helper.

## Right-click menu

Right-click (two-finger click on the trackpad) a file or folder in the Explorer, or an editor tab:

| entry | shows on | what it does |
|---|---|---|
| ✅ Approve ALL changes… | 👀 files, and folders holding them | warns first that this approves every change in them, whether or not you reviewed each line, then commits them under your name, so they go back to plain |
| 📝 Ask Claude to change this… | anything with a change | saves your note; Claude reads it with your next chat message, and the status bar counts notes not yet read |
| ↩️ Discard Claude's change | 👀 files, and folders holding them | puts them back to the last approved version; the discarded version is kept in git's stash, so it can come back |
| 🔍 Show what changed | changed files | the last approved version and now, side by side |

On a folder, Approve and Discard act on every 👀 file inside it and leave files Claude is still working on alone.

## Some blocks of a file

Use the buttons on a block's BEGIN line, or select lines in the editor (drag, or Option+click several lines) and
right-click:

| entry | shows when | what it does |
|---|---|---|
| ✅ Approve the selected lines… | the file has blocks waiting | names the lines first, for example "Approve lines 1-5, 9-10, 14, 19 in extension.js?", then commits every block the selection touches; the file's other blocks stay waiting |
| 📝 Ask Claude about the selected lines… | any file | saves your note with the file and the line numbers |
| ↩️ Discard the selected changes | the file has blocks waiting | after you confirm, puts those blocks back to the last approved version; the file as it was is kept in git's stash |

A whole block is the smallest part that can be approved or discarded: a selection that touches part of a block acts on all
of it. Approving some blocks commits them through a temporary copy of git's staging list, so nothing else moves.

Since 0.7.0 every Approve says what it takes. Each block's ✅ button names its lines, as in `✅ Approve lines 12-30`.
The editor menu cannot, because VS Code gives a menu entry fixed words, so Approve the selected lines… asks first,
naming every line it will approve, and says so when that is more than you selected. Approve ALL changes… on a file or
folder warns that it takes every change, whether or not you reviewed each line.

Since 0.8.0, VS Code's 💡 menu at a selection (click the 💡, or press ⌘.) names the lines too, for example
`✅ Approve lines 22, 26-27`, with Discard and Ask Claude beside it. Its Approve commits at once, since its words already
named the lines; Discard still asks first. VS Code lets an extension write those words each time the menu opens, which
it does not allow for the right-click menu
([microsoft/vscode#110218](https://github.com/microsoft/vscode/issues/110218)).

### Who is named on a commit

| | name |
|---|---|
| committer (who approved it) | you, from `liveEdit.approverName` and `liveEdit.approverEmail` in the workspace settings |
| author, when the file is exactly what Claude last wrote | Claude (Home Network session) |
| author, when you changed the file after Claude wrote it | you, with a `Co-authored-by: Claude` line |
| author, for anything Claude did not write | you |

Claude's typing helper (`tools/livetype.py`) adds a line to `/srv/work/.claude-writes.jsonl` for every file it
writes, with a checksum of what it wrote; Approve compares each file with that record. Discard runs under your name too,
because git's stash is a commit.

The workspace turns off git's own Explorer marks (`git.decorations.enabled: false`): VS Code shows only a faint dot on a
folder whose files git has marked, which would hide these icons.

## Reading it at a glance

- Look for the blinking 💬. Only one file has it at a time: the one Claude is typing in at this moment. Its folders
  carry it too, all the way up to the project name, so you can follow it down from the top of the Explorer.
- ⏳ files are part of the same piece of work, touched a moment ago. Claude may come back to them.
- 👀 files are finished and waiting for you. Open one and the lines waiting for you are tinted, each block between
  a BEGIN line with its own buttons and an END line. Right-click the file to approve all of it at once.
- The bottom bar says the same thing in words: "Claude is typing: <file>" while it spins, otherwise how many files are
  started and how many are waiting.

## Approving from a phone

`tools/approve_page.py` puts the same decisions on a phone. It is a small web server on the machine that holds the
projects, listening only on 127.0.0.1; Tailscale Serve publishes it to your tailnet
(`tailscale serve --bg --https=8820 http://127.0.0.1:8820`), and it serves only the one Tailscale login it was started
for (it reads the `Tailscale-User-Login` header that Tailscale's proxy adds and refuses every other request). It lists
each project with changes waiting for your OK and shows each waiting file's change as a diff coloured line by line.
For each file it offers the menu's three decisions: ✅ Approve, ↩️ Discard (kept in git's stash) and 📝 Ask Claude (a
note to the inbox). Each asks for confirmation first, and Approve makes the same commits as the menu, marked
"(from the phone)". Approving single blocks of a file is the editor's alone (see "Some blocks of a file").

    APPROVE_PAGE_ROOT=/srv/work APPROVE_PAGE_LOGIN=you@example.com python3 tools/approve_page.py 8820

## How it was made

Claude (Anthropic's coding agent, through Claude Code and the Claude Science app) wrote all of the code: every commit
in the private original names Claude as author. My part was the brief, including the approval flow it implements
(Claude's changes are typed where I can watch them, wait for my OK, and are committed only when I approve them, with me
as committer), and the review and approval of each change. It is the tool I use to direct AI agents on my own projects.

## This public copy

This repository is a cleaned copy of a private one, without its history. Changed: server and account names in
comments, and the default paths, now under `/srv/work` (set `liveEdit.inboxPath`, `liveEdit.writesPath` and
`liveEdit.typingQueuePath`, and `livetype.py`'s flags, to your own). Nothing else differs, and the five test files pass
on both copies. `tools/approve_page.py` was added in a second commit with the same changes: its machine and tailnet
address became placeholders, its default paths moved under `/srv/work`, and two app names left a comment.

## License

[MIT](LICENSE). © 2026 Malcolm McCarthy.
