/**
 * @fileoverview Live edit indicator: shows in VS Code what Claude is doing in a folder of git
 * projects, and lets the operator approve or reject each change from a right-click menu.
 *
 * WHY IT EXISTS
 * The operator follows Claude's edits live in VS Code, connected to a server over Remote-SSH. Git's
 * colours alone were hard to read, and no published extension shows, per file, whether a change is
 * being typed, started, or waiting for his OK (checked 2026-10-13: File Change Follower, Agent Diff
 * Tracker and ShowMe only open or annotate changed files). So this one was written for a home lab.
 * The public copy (2026-12-10) leaves out the private parts; see README.md, "This public copy".
 *
 * WHAT YOU SEE
 *   icon       colour   meaning
 *   💬 blinks  orange   Claude is typing in this file right now
 *   ⏳         orange   started, not being typed this second
 *   👀         blue     done, waiting for your OK
 *   🗑️         red      deleted, waiting for your OK
 *   none       plain    approved (committed)
 * - Each folder, up to the project folder, shows the most active icon found inside it.
 * - The status bar spins "Claude is typing: <file>" (click it to open the file), or counts the
 *   files that are started and waiting.
 * - In an open file, the lines being typed are highlighted, and the newest one is tagged
 *   "💬 Claude is typing…".
 * - Since 0.6.0, a change to a file shown in an editor is typed into the editor itself, one
 *   character at a time, then saved (typing.js). The speedometer at the top right of the editor
 *   sets the speed: since 0.9.0 it opens a dial in the bottom panel (speed-gauge.js).
 * - In an open 👀 file, the lines that differ from its last approved version are tinted blue. A
 *   line above each changed block reads "=== 👀 BEGIN · N lines waiting for your OK ===", with
 *   ✅ Approve, 📝 Ask Claude, ↩️ Discard and 🔍 Compare for that block alone, and a line reading
 *   "=== END ===" follows the block. Where text was taken out, the line above reads
 *   "=== 🗑️ N lines removed here ===". All of it goes when you approve. Since 0.7.0 the ✅
 *   button names its lines, for example "✅ Approve lines 12-30".
 * - Select lines in an editor (drag, or Option+click several lines), then right-click to approve,
 *   discard or ask about every block the selection touches. Since 0.7.0, Approve first names the
 *   lines it will approve, for example "lines 1-5, 9-10, 14, 19", and waits for your OK.
 *   Since 0.8.0 the 💡 menu at a selection names them too, as in "✅ Approve lines 22, 26-27".
 * - Right-click a file, folder or editor tab for: Approve ALL changes (git commit; since 0.7.0 it
 *   warns first that this takes every line, reviewed or not), Ask Claude to change this (a note
 *   Claude reads with your next chat message), Discard (git stash, so it can come back) and Show
 *   what changed.
 *
 * HOW IT WORKS
 * 1. VS Code's built-in git extension reports each repository's changes. An unstaged or untracked
 *    change means "started". A staged change means "waiting for your OK", because Claude stages a
 *    file when its change is done.
 * 2. VS Code's file watcher reports every write to disk. The newest write that is a real change
 *    (inside a repository, not git-ignored, not a save you made in this editor) counts as "typing"
 *    for a few seconds (setting liveEdit.typingSeconds). A change typing.js types into an
 *    editor counts as typing from its first character until a few seconds after its save (0.6.0).
 * 3. Both are combined into one state per file, and each folder takes the most active state below
 *    it. VS Code is then told which paths changed, so it redraws only their icons.
 * 4. The menu runs git with your name as committer. Claude is named as author only of files that
 *    are exactly what Claude's typing helper (tools/livetype.py) last wrote, as its ledger records.
 * 5. For an open 👀 file, git compares the staged file with the last commit (git diff --cached
 *    -U0), and every block it reports is tinted. Git is asked again only when its state changes.
 * 6. Approving some blocks of a file commits them through a temporary copy of git's staging list
 *    (GIT_INDEX_FILE), so the file's other blocks stay waiting. Discarding some blocks puts the
 *    whole file in git's stash, so nothing is lost, then puts back the blocks you kept.
 *
 * WHAT IT NEVER DOES
 * - It never changes a file, or runs a git command that changes anything, on its own. Only the
 *   menus and the block buttons do: Approve commits, and Discard puts lines back to their last
 *   approved version. Since 0.6.0 it also types and saves the changes Claude's typing helper hands
 *   it (typing.js), and only into a file an editor shows with no unsaved changes.
 * - It never pushes, and never rewrites history.
 *
 * CHANGE LOG (newest last)
 * 0.1.0  2026-10-13  First version: Explorer icons, status bar and highlighted lines.
 * 0.2.0  2026-10-13  Right-click menu, because the operator asked to approve or deny changes from
 *                    the Explorer.
 * 0.3.0  2026-10-13  The operator became the committer, and Claude the author only of what Claude
 *                    wrote: approving one project's waiting changes would otherwise have credited
 *                    Claude with his own work.
 * 0.3.1  2026-10-13  Rewritten for readability (comments, names, layout) following
 *                    the project's code style guide. No change in behaviour: test/state-test.js passes
 *                    unchanged, and a traced test run makes the same git commands and shows the
 *                    same messages as 0.3.0.
 * 0.4.0  2026-10-14 11:32 CDT (16:32 UTC)
 *                    In a 👀 file, the lines waiting for your OK are tinted and tagged, because
 *                    the operator found VS Code's margin bar easy to miss and hard to skim (his
 *                    ask of 2026-10-13, repeated 2026-10-14).
 * 0.5.0  2026-10-14 12:27 CDT (17:27 UTC)
 *                    BEGIN and END lines around each waiting block, with Approve, Ask Claude,
 *                    Discard and Compare for that block alone, and the same for selected lines
 *                    from the editor's right-click menu. They replace 0.4.0's tags at the end
 *                    of lines, which the operator found untidy (his ask of 2026-10-14).
 * 0.6.0  2026-10-14 13:50 CDT (18:50 UTC)
 *                    Claude's changes to a file shown in an editor are typed into the editor
 *                    one character at a time (typing.js), with a list of speeds behind a
 *                    keyboard icon in the editor toolbar, because typing on disk showed whole
 *                    lines at once (his ask of 2026-10-14).
 * 0.7.0  2026-10-14 14:16 CDT (19:16 UTC)
 *                    Every Approve says what it takes: ✅ above a block names its lines,
 *                    Approve the selected lines… names them in a question first, and Approve
 *                    ALL changes… on a file or folder warns that it takes every line, reviewed
 *                    or not (his ask of 2026-10-14). VS Code gives a menu entry fixed words, so
 *                    the selection's lines are named in the question, not in the menu.
 * 0.8.0  2026-10-14 15:20 CDT (20:20 UTC)
 *                    The speed control is a speedometer dropdown, first in the editor toolbar:
 *                    Faster and Slower by 1 or 10 characters a second, set speeds, Instant and
 *                    Choose exactly…, a list from 1 to 200. And the 💡 menu at a selection names
 *                    the lines it would approve, discard or ask about, because the right-click
 *                    menu cannot (microsoft/vscode#110218). Both are his asks of 2026-10-14.
 * 0.9.0  2026-10-14 16:24 CDT (21:24 UTC)
 *                    The speedometer opens a dial in the bottom panel (speed-gauge.js), in place
 *                    of 0.8.0's dropdown: drag its needle, scroll over it, or type the number. His
 *                    ask of 2026-10-14, for a speed selector that is good to look at.
 */
'use strict';

// ---- 1. Libraries -------------------------------------------------------------------------------

const vscode = require('vscode'); // VS Code's extension API, supplied by VS Code itself
const path = require('path');
const fs = require('fs');
const os = require('os'); // the temporary folder, for patches of some blocks (0.5.0)
const crypto = require('crypto'); // MD5 checksums, to compare a file with the ledger
const childProcess = require('child_process'); // runs git for the menu entries
const typing = require('./typing.js'); // types Claude's changes into open editors (0.6.0)
const speedGauge = require('./speed-gauge.js'); // the typing-speed dial in the bottom panel (0.9.0)

// ---- 2. The four states and how each one looks --------------------------------------------------

/**
 * The states a changed file can be in, most active first. A folder shows the state with the highest
 * rank found anywhere below it, so a file being typed stands out from the top of the Explorer. The
 * colour ids are declared in package.json (contributes.colors), which also sets their colours.
 */
const STATES = {
  typing: {
    icon: '💬',
    rank: 4,
    tip: 'Claude is typing in this file right now',
    color: 'liveEdit.typingForeground',
  },
  progress: {
    icon: '⏳',
    rank: 3,
    tip: 'Started, not being typed this second',
    color: 'liveEdit.progressForeground',
  },
  deleted: {
    icon: '🗑️',
    rank: 2,
    tip: 'Deleted, waiting for your OK',
    color: 'liveEdit.deletedForeground',
  },
  review: {
    icon: '👀',
    rank: 1,
    tip: 'Done, waiting for your OK',
    color: 'liveEdit.reviewForeground',
  },
};

// ---- 3. Numbers and names this file depends on --------------------------------------------------

/**
 * Status codes that VS Code's built-in git extension gives each changed file. Only the three used
 * here are named. The values were read from that extension's code on 2026-10-13.
 */
const GIT_STATUS = {
  INDEX_DELETED: 2, // deleted, and the deletion is staged
  DELETED: 6, // deleted, not staged yet
  IGNORED: 8, // matched by a .gitignore rule
};

/** A write this soon (ms) after you saved the same file in this editor is your save, not Claude. */
const USER_SAVE_MS = 2000;

/** How long (ms) git's answer to "is this file ignored?" is trusted before git is asked again. */
const IGNORE_RECHECK_MS = 60000;

/** The 💬 icon is drawn and hidden in turn at this interval (ms), which makes it blink. */
const BLINK_MS = 500;

/**
 * Changes arrive in bursts (a few writes, then git's own refresh), so a redraw waits this long (ms)
 * and then handles the whole burst at once.
 */
const REDRAW_DELAY_MS = 60;

/** A write older than this many typing windows is forgotten, so the list of writes stays short. */
const FORGET_AFTER_WINDOWS = 10;

/** A git command still running after this long (ms) is stopped and reported as failed. */
const GIT_TIMEOUT_MS = 30000;

/** How often (ms) the note inbox is checked, so the status bar's note count stays current. */
const INBOX_POLL_MS = 2000;

/** How long (ms) a confirmation such as "✅ Approved 3 files" stays in the status bar. */
const CONFIRMATION_MS = 5000;

/** Commit messages name up to this many files, then say "and N more". */
const NAMES_SHOWN = 3;

/**
 * How git is asked for a 👀 file's blocks: the staged file against the last commit, with no
 * surrounding lines (-U0), so each block is exactly what changed. --no-optional-locks keeps this
 * read from taking git's lock while VS Code's own git is working.
 */
const REVIEW_DIFF = [
  '--no-optional-locks', 'diff', '--cached', '--no-color', '--no-ext-diff', '-U0',
];

/**
 * How a patch made of some of those blocks is applied (0.5.0). Git refuses blocks with no
 * surrounding lines unless told --unidiff-zero, and its documentation discourages them, because
 * such a block can land in the wrong place in a file that has moved on. Here a patch is only ever
 * applied to the version it was made from, the last commit, so its line numbers are exact.
 */
const APPLY_BLOCKS = ['apply', '--unidiff-zero', '--whitespace=nowarn'];

/** The words on the line drawn below each block waiting for your OK (0.5.0). */
const END_WORDS = '=== END ===';

/** Shown when a block's button is clicked after the block changed, as when Claude wrote again. */
const STALE_BLOCK =
  'That block has changed since it was drawn. Look at it again, then try once more.';

/**
 * The buttons of the two questions Approve asks since 0.7.0: before approving the lines a
 * selection touches, and before approving ALL changes in a file or folder.
 */
const APPROVE_BUTTON = 'Approve';
const APPROVE_ALL_BUTTON = 'Approve ALL changes';

/** Said when a selection covers a block only in part, since approval takes each block whole. */
const WHOLE_BLOCKS_NOTE =
  'Approval takes each block whole, so this includes lines you did not select.';

/**
 * The kind of the 💡 menu's entries at a selection (0.8.0). Under "refactor", so VS Code can also
 * list them under the right-click menu's Refactor…; it leaves only "source" actions out of the 💡
 * menu (read from its code, VS Code 1.141.2, on 2026-10-14).
 */
const SELECTION_ACTION_KIND = vscode.CodeActionKind.Refactor.append('liveEdit');

/** How Claude is named on a commit. Claude has no email address, so the part in <> is empty. */
const CLAUDE_AUTHOR = 'Claude (Home Network session) <>';

/** Where "Ask Claude to change this" saves notes, one JSON line each (liveEdit.inboxPath). */
const DEFAULT_INBOX_PATH = '/srv/work/.claude-review-inbox.jsonl';

/** The typing helper's record of what Claude wrote (setting liveEdit.writesPath). */
const DEFAULT_LEDGER_PATH = '/srv/work/.claude-writes.jsonl';

/** Shown when Approve or Discard is used before the operator's git name and email are set. */
const NO_APPROVER =
  'Set liveEdit.approverName and liveEdit.approverEmail (your git name and email) in the ' +
  'workspace settings first.';

// ---- 4. What the extension keeps track of while it runs -----------------------------------------

/**
 * Everything the extension knows at the moment. test/state-test.js reads and changes some of these
 * fields through module.exports._test.st (typingPath, view, userSave, notes, blinkTimer and now),
 * so those six names must stay as they are.
 */
const tracker = {
  gitApi: null, // the git extension's API, once that extension has started
  gitStates: new Map(), // file -> 'unstaged' | 'review' | 'deleted', as git reports it
  lastWriteAt: new Map(), // file -> time (ms) of its last write on disk that was not your save
  userSave: new Map(), // file -> time (ms) you last saved it in this editor
  ignoreAnswers: new Map(), // file -> { yes, at }: git's answer to "is it ignored?", and when
  view: new Map(), // file or folder -> the state its icon shows now
  shownFiles: new Set(), // the entries in `view` that are files (the rest are folders)
  typingPath: null, // the one file being typed right now, or null
  editorTypingPath: null, // the file typing.js is typing into an editor, or null (0.6.0)
  blinkOn: true, // the blink phase: true means the 💬 is drawn, false means it is hidden
  blinkTimer: null, // runs blinkTick while something is being typed
  recomputeTimer: null, // a recompute that is already scheduled, if any
  notes: 0, // notes in the inbox that Claude has not dealt with yet
  gitGeneration: 0, // counts git's refreshes, so 👀 tints are redrawn only after one (0.4.0)
  now: () => Date.now(), // the clock; the tests replace it to control time
};

/** Fired with the paths whose icon changed, so VS Code redraws just those. */
const decorationsChanged = new vscode.EventEmitter();

// Created in activate(): the status bar item, and the five looks used inside open files.
let statusBar = null;
let typedLineLook = null; // the background highlight on each typed line
let typingTagLook = null; // the "💬 Claude is typing…" text after the newest typed line
let reviewLineLook = null; // the tint on each line of a 👀 file that waits for your OK
let endTagLook = null; // "=== END ===" after a block that runs to the end of a file (0.5.0)
let removedMarkLook = null; // the scroll-bar mark where lines were taken out

/**
 * Typed lines in each open file: document address -> { lines, last, timer }. `lines` holds the line
 * numbers to highlight, `last` the newest one (it gets the tag), and `timer` clears them after the
 * typing window. The tests read this map as module.exports._test.marks.
 */
const marks = new Map();

/**
 * What each visible editor's 👀 tint was last drawn for: editor -> "<file>@<git refresh count>", or
 * "clear". An editor whose entry still matches is skipped, so git is not asked again (0.4.0).
 */
const reviewPainted = new WeakMap();

/**
 * The blocks of each open 👀 file, from git's last answer: file -> { header, hunks } (see
 * parseHunks). The BEGIN and END lines and their buttons are drawn from this (0.5.0).
 */
const reviewBlocks = new Map();

/** Fired when reviewBlocks changes, so VS Code asks again for the BEGIN and END lines (0.5.0). */
const lensesChanged = new vscode.EventEmitter();

/** The menu lists last sent to VS Code (see updateContext), so they are sent only on change. */
let lastContext = '';

/** Whether the active editor's file had blocks waiting, as last sent to VS Code (0.5.0). */
let lastEditorContext = null;

// ---- 5. Small helpers ---------------------------------------------------------------------------

/**
 * Reads one of this extension's settings (liveEdit.<key>), or `fallback` when it is not set.
 * @param {string} key
 * @param {*} fallback
 * @returns {*}
 */
function setting(key, fallback) {
  return vscode.workspace.getConfiguration('liveEdit').get(key, fallback);
}

/** @returns {number} how long (ms) a write keeps a file "being typed" (liveEdit.typingSeconds). */
function typingWindowMs() {
  return 1000 * setting('typingSeconds', 4);
}

/** @returns {string} the note inbox file. */
function inboxPath() {
  return setting('inboxPath', DEFAULT_INBOX_PATH);
}

/** @returns {string} the typing helper's ledger file. */
function ledgerPath() {
  return setting('writesPath', DEFAULT_LEDGER_PATH);
}

/**
 * Tells whether a path is inside a .git folder. Git rewrites its own files all the time, and none
 * of those writes is a change Claude made.
 * @param {string} filePath
 * @returns {boolean}
 */
function isInsideGitFolder(filePath) {
  return filePath.split(path.sep).includes('.git');
}

/**
 * Tells whether `filePath` is `folder` itself or somewhere inside it.
 * @param {string} filePath
 * @param {string} folder
 * @returns {boolean}
 */
function isSameOrInside(filePath, folder) {
  return filePath === folder || filePath.startsWith(folder + path.sep);
}

/**
 * Finds the git repository a path belongs to. When repositories are nested, the innermost one wins,
 * because that is the one whose git tracks the file.
 * @param {string} filePath
 * @returns {object|null} the git extension's Repository object, or null when there is none
 */
function findRepository(filePath) {
  const repositories = tracker.gitApi ? tracker.gitApi.repositories : [];
  let best = null;
  for (const repository of repositories) {
    const root = repository.rootUri.fsPath;
    const contains = isSameOrInside(filePath, root);
    const isDeeper = !best || root.length > best.rootUri.fsPath.length;
    if (contains && isDeeper) {
      best = repository;
    }
  }
  return best;
}

/**
 * Lists the folders between a file and its repository's root folder, nearest first, root included.
 * For /r/sub/b.js in the repository /r, that is ['/r/sub', '/r'].
 * @param {string} filePath a file inside `root`
 * @param {string} root the repository's root folder
 * @returns {string[]}
 */
function foldersUpToRoot(filePath, root) {
  const folders = [];
  let folder = path.dirname(filePath);
  while (folder.length >= root.length) {
    folders.push(folder);
    const reachedTop = folder === root || path.dirname(folder) === folder;
    if (reachedTop) {
      break;
    }
    folder = path.dirname(folder);
  }
  return folders;
}

// ---- 6. What git says about each file -----------------------------------------------------------

/**
 * Rebuilds tracker.gitStates from every repository's lists of changes.
 * In plain English: a file with an unstaged or untracked change is 'unstaged' (or 'deleted', if it
 * was deleted). A file whose change is staged, with nothing unstaged on top, is 'review', which
 * means it waits for your OK (or 'deleted'). When a file has both, unstaged wins, because a change
 * on top of a staged one means Claude is still working on it.
 */
function readGitState() {
  tracker.gitStates.clear();
  const repositories = tracker.gitApi ? tracker.gitApi.repositories : [];
  for (const repository of repositories) {
    const changes = repository.state;
    const unstagedFiles = new Set();

    // Step 1: unstaged and untracked changes.
    const unstaged = [...(changes.workingTreeChanges || []), ...(changes.untrackedChanges || [])];
    for (const change of unstaged) {
      if (change.status === GIT_STATUS.IGNORED) {
        continue;
      }
      // For a renamed file, renameUri holds the new name, which is the one the Explorer shows.
      const filePath = (change.renameUri || change.uri).fsPath;
      unstagedFiles.add(filePath);
      const isDeleted = change.status === GIT_STATUS.DELETED;
      tracker.gitStates.set(filePath, isDeleted ? 'deleted' : 'unstaged');
    }

    // Step 2: staged changes, except for files that step 1 already found unstaged.
    for (const change of changes.indexChanges || []) {
      const filePath = (change.renameUri || change.uri).fsPath;
      if (unstagedFiles.has(filePath)) {
        continue;
      }
      const isDeleted = change.status === GIT_STATUS.INDEX_DELETED;
      tracker.gitStates.set(filePath, isDeleted ? 'deleted' : 'review');
    }
  }
}

/**
 * Asks git, in the background, whether a file is git-ignored, and remembers the answer for
 * IGNORE_RECHECK_MS. Until the answer arrives the file counts as ignored, so a build output never
 * flashes 💬 for a moment. When the answer arrives, the icons are worked out again.
 * @param {string} filePath
 */
function checkIfIgnored(filePath) {
  // Step 1: only a file inside a repository can be ignored, and the git extension must offer the
  // check.
  const repository = findRepository(filePath);
  if (!repository || typeof repository.checkIgnore !== 'function') {
    return;
  }

  // Step 2: a recent answer is reused.
  const previous = tracker.ignoreAnswers.get(filePath);
  if (previous && tracker.now() - previous.at < IGNORE_RECHECK_MS) {
    return;
  }

  // Step 3: ask git. If git fails to answer, the file stays "ignored" until the next check.
  tracker.ignoreAnswers.set(filePath, { yes: true, at: tracker.now() });
  Promise.resolve(repository.checkIgnore([filePath])).then(
    (ignoredFiles) => {
      const isIgnored = Boolean(ignoredFiles && ignoredFiles.has(filePath));
      tracker.ignoreAnswers.set(filePath, { yes: isIgnored, at: tracker.now() });
      scheduleRecompute();
    },
    () => {},
  );
}

// ---- 7. Which file is being typed ---------------------------------------------------------------

/**
 * Called by VS Code's file watcher for every file created or changed on disk. Records the write, so
 * the file can show 💬, unless it is git's own bookkeeping or a save you just made in this editor.
 * @param {vscode.Uri} uri
 */
function onFileWritten(uri) {
  if (uri.scheme !== 'file') {
    return;
  }
  const filePath = uri.fsPath;
  if (isInsideGitFolder(filePath) || savedInEditorRecently(filePath)) {
    return;
  }
  rememberClaudesWrite(filePath);
}

/**
 * Records a write by Claude, so that the file shows 💬 for the typing window. Called for writes on
 * disk, and since 0.6.0 for the save that ends typing into an editor.
 * @param {string} filePath
 */
function rememberClaudesWrite(filePath) {
  tracker.lastWriteAt.set(filePath, tracker.now());

  // A file git already lists is a real change. For any other file, ask git whether it is ignored.
  if (!tracker.gitStates.has(filePath)) {
    checkIfIgnored(filePath);
  }
  scheduleRecompute();
}

/**
 * Tells whether you saved this file in this editor within the last USER_SAVE_MS.
 * @param {string} filePath
 * @returns {boolean}
 */
function savedInEditorRecently(filePath) {
  return tracker.now() - (tracker.userSave.get(filePath) || 0) < USER_SAVE_MS;
}

/**
 * Finds the one file Claude is typing in right now: the most recent write that is still inside the
 * typing window and is a real change (see isRealChange). Writes older than FORGET_AFTER_WINDOWS
 * typing windows are dropped on the way.
 * @param {number} now the current time (ms)
 * @returns {string|null}
 */
function findFileBeingTyped(now) {
  const windowMs = typingWindowMs();
  let newestPath = null;
  let newestAt = 0;
  for (const [filePath, writtenAt] of tracker.lastWriteAt) {
    const age = now - writtenAt;
    if (age >= windowMs) {
      if (age > FORGET_AFTER_WINDOWS * windowMs) {
        tracker.lastWriteAt.delete(filePath);
      }
      continue;
    }
    if (isRealChange(filePath) && writtenAt > newestAt) {
      newestPath = filePath;
      newestAt = writtenAt;
    }
  }
  return newestPath;
}

/**
 * Tells whether a recent write to this file is a change Claude is making. It is when git lists the
 * file as unstaged, or when git has not caught up yet (it lists nothing for the file) but the file
 * is inside a repository and git said it is not ignored. A write to a file git lists as staged or
 * deleted does not count.
 * @param {string} filePath
 * @returns {boolean}
 */
function isRealChange(filePath) {
  const gitState = tracker.gitStates.get(filePath);
  if (gitState === 'unstaged') {
    return true;
  }
  if (gitState !== undefined) {
    return false;
  }
  const ignoreAnswer = tracker.ignoreAnswers.get(filePath);
  return Boolean(findRepository(filePath) && ignoreAnswer && !ignoreAnswer.yes);
}

/**
 * Called by typing.js when it starts typing a change into an editor (0.6.0). The file shows 💬
 * until the typing ends.
 * @param {string} filePath as VS Code knows it
 */
function onEditorTypingStart(filePath) {
  tracker.editorTypingPath = filePath;
  scheduleRecompute();
}

/**
 * Called by typing.js when typing into an editor has ended (0.6.0). A change that was typed and
 * saved keeps 💬 for the typing window, as a write on disk does; one that stopped loses it at once.
 * @param {string} filePath as VS Code knows it
 * @param {{result: string}} outcome result is 'typed' or 'stopped'
 */
function onEditorTypingFinish(filePath, outcome) {
  tracker.editorTypingPath = null;
  if (outcome.result === 'typed') {
    rememberClaudesWrite(filePath);
  }
  scheduleRecompute();
}

// ---- 8. Working out what every icon shows -------------------------------------------------------

/**
 * Works out the state of every changed file and folder, then updates the Explorer icons, the status
 * bar, the menus, the blinking and the 👀 tint in open files. Runs after every change, through
 * scheduleRecompute.
 */
function recompute() {
  tracker.recomputeTimer = null;
  const now = tracker.now();

  // Step 1: which file, if any, is being typed right now. Typing into an editor (0.6.0) comes
  // first; like every change shown, it counts only inside a repository.
  const editorPath = tracker.editorTypingPath;
  const typingInEditor = editorPath && findRepository(editorPath) ? editorPath : null;
  tracker.typingPath = typingInEditor || findFileBeingTyped(now);

  // Step 2: give every changed file its state, and every folder above it the most active state
  // found below it.
  const nextView = new Map();
  const nextFiles = new Set();
  const show = (filePath, stateName) => {
    nextFiles.add(filePath);
    nextView.set(filePath, stateName);
    const repository = findRepository(filePath);
    if (!repository) {
      return;
    }
    for (const folder of foldersUpToRoot(filePath, repository.rootUri.fsPath)) {
      const current = nextView.get(folder);
      if (!current || STATES[stateName].rank > STATES[current].rank) {
        nextView.set(folder, stateName);
      }
    }
  };
  for (const [filePath, gitState] of tracker.gitStates) {
    show(filePath, iconStateFor(filePath, gitState));
  }
  // A file git has not caught up with yet can still be the one being typed.
  if (tracker.typingPath && !tracker.gitStates.has(tracker.typingPath)) {
    show(tracker.typingPath, 'typing');
  }

  // Step 3: tell VS Code which icons to redraw: the ones that changed, plus every 💬, so that its
  // blinking shows.
  const toRedraw = new Set();
  for (const shownPath of new Set([...tracker.view.keys(), ...nextView.keys()])) {
    const stateChanged = tracker.view.get(shownPath) !== nextView.get(shownPath);
    if (stateChanged || nextView.get(shownPath) === 'typing') {
      toRedraw.add(shownPath);
    }
  }
  tracker.view = nextView;
  tracker.shownFiles = nextFiles;
  if (toRedraw.size) {
    decorationsChanged.fire([...toRedraw].map((shownPath) => vscode.Uri.file(shownPath)));
  }

  // Step 4: the status bar and the right-click menus follow the new states.
  updateStatusBar();
  updateContext();

  // Step 5: blink while something is being typed, and stop when nothing is.
  const somethingTyping = [...nextView.values()].includes('typing');
  if (somethingTyping && !tracker.blinkTimer) {
    tracker.blinkTimer = setInterval(blinkTick, BLINK_MS);
  }
  if (!somethingTyping && tracker.blinkTimer) {
    clearInterval(tracker.blinkTimer);
    tracker.blinkTimer = null;
    tracker.blinkOn = true;
  }

  // Step 6 (0.4.0): tint the lines waiting for your OK in open 👀 files, and clear the tint from
  // files that stopped waiting (section 11).
  paintReviewLines();
}

/**
 * Turns git's state for a file into the state its icon shows: the file being typed shows 💬, any
 * other unstaged file ⏳, and a staged or deleted file keeps git's state ('review' or 'deleted').
 * @param {string} filePath
 * @param {string} gitState 'unstaged' | 'review' | 'deleted'
 * @returns {string} a key of STATES
 */
function iconStateFor(filePath, gitState) {
  if (filePath === tracker.typingPath) {
    return 'typing';
  }
  if (gitState === 'unstaged') {
    return 'progress';
  }
  return gitState;
}

/** Asks for a recompute in REDRAW_DELAY_MS, unless one is already waiting. */
function scheduleRecompute() {
  if (!tracker.recomputeTimer) {
    tracker.recomputeTimer = setTimeout(recompute, REDRAW_DELAY_MS);
  }
}

/** Flips the blink phase and redraws, so the 💬 is drawn and hidden in turn. Runs every BLINK_MS. */
function blinkTick() {
  tracker.blinkOn = !tracker.blinkOn;
  recompute();
}

// ---- 9. The status bar --------------------------------------------------------------------------

/**
 * Updates the status bar item at the bottom left:
 * - while a file is being typed: a spinning "Claude is typing: <file>", highlighted, and a click
 *   opens the file;
 * - otherwise, when files are started or waiting, or notes are unread: counts such as
 *   "⏳ 2 started  👀 1 waiting for your OK", and a click opens Source Control;
 * - otherwise it is hidden.
 */
function updateStatusBar() {
  if (!statusBar) {
    return;
  }

  // Step 1: count the files in each state. Deleted files wait for an OK too, so they count as
  // waiting.
  let started = 0;
  let waiting = 0;
  for (const filePath of tracker.shownFiles) {
    const shown = tracker.view.get(filePath);
    if (shown === 'progress') {
      started++;
    } else if (shown === 'review' || shown === 'deleted') {
      waiting++;
    }
  }

  // Step 2: the counts in words.
  const counts = [];
  if (started) {
    counts.push(`⏳ ${started} started`);
  }
  if (waiting) {
    counts.push(`👀 ${waiting} waiting for your OK`);
  }
  if (tracker.notes) {
    counts.push(`📝 ${tracker.notes} note${tracker.notes === 1 ? '' : 's'} for Claude`);
  }

  // Step 3: show the typing message, else the counts, else nothing.
  if (tracker.typingPath) {
    const shownName = vscode.workspace.asRelativePath(tracker.typingPath, true);
    // $(loading~spin) is VS Code's own spinning icon.
    statusBar.text = `$(loading~spin) Claude is typing: ${shownName}`;
    const extraLine = counts.length ? '\n' + counts.join(' · ') : '';
    statusBar.tooltip = 'Click to open the file being typed' + extraLine;
    statusBar.command = { command: 'liveEdit.openTyping', title: 'Open the file being typed' };
    statusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    statusBar.show();
  } else if (counts.length) {
    statusBar.text = counts.join('  ');
    statusBar.tooltip = 'Click to see the changes in Source Control';
    statusBar.command = 'workbench.view.scm';
    statusBar.backgroundColor = undefined;
    statusBar.show();
  } else {
    statusBar.hide();
  }
}

/**
 * Counts the notes waiting in the inbox (one per non-empty line) and updates the status bar.
 * Claude moves the notes it has dealt with to another file, so the count drops once they are read.
 */
function countUnreadNotes() {
  try {
    const lines = fs.readFileSync(inboxPath(), 'utf8').split('\n');
    tracker.notes = lines.filter((line) => line.trim()).length;
  } catch (error) {
    tracker.notes = 0; // no inbox file yet
  }
  updateStatusBar();
}

/** A click on the status bar while Claude types: opens the file being typed. */
async function openFileBeingTyped() {
  if (tracker.typingPath) {
    await vscode.window.showTextDocument(vscode.Uri.file(tracker.typingPath), { preview: false });
  }
}

// ---- 10. The Explorer icons ---------------------------------------------------------------------

/**
 * Gives VS Code the icon, tooltip and colour of each path. VS Code asks for a path when it draws
 * it, and again whenever decorationsChanged names it.
 */
const decorationProvider = {
  onDidChangeFileDecorations: decorationsChanged.event,

  provideFileDecoration(uri) {
    const stateName = tracker.view.get(uri.fsPath);
    if (!stateName) {
      return undefined; // not changed: no icon
    }
    const look = STATES[stateName];

    // While it blinks, the 💬 is left out every other BLINK_MS; the colour and tooltip stay.
    const blinkedOut = stateName === 'typing' && setting('blink', true) && !tracker.blinkOn;
    const icon = blinkedOut ? undefined : look.icon;
    const decoration = new vscode.FileDecoration(icon, look.tip, new vscode.ThemeColor(look.color));

    // recompute already gives every folder its own icon. Without this, VS Code would also mark the
    // folders above with its own dot, which hides those icons.
    decoration.propagate = false;
    return decoration;
  },
};

// ---- 11. Lines typed in open files, and lines waiting for your OK -------------------------------

/**
 * Called by VS Code whenever an open document's text changes. When the change is Claude's (it came
 * from disk, or since 0.6.0 typing.js typed it into the editor), it marks the changed lines for
 * highlighting, clears the marks again after the typing window, and scrolls to the newest line if
 * it is off screen (setting liveEdit.follow).
 * @param {vscode.TextDocumentChangeEvent} event
 */
function onDocChange(event) {
  const document = event.document;

  // Step 1: only Claude's changes count: those that came from disk, and since 0.6.0 those typing.js
  // types into an editor. Any other change to a document with unsaved edits ("dirty") is yours.
  const typedByClaude = document.uri.fsPath === tracker.editorTypingPath;
  if (document.uri.scheme !== 'file' || !event.contentChanges.length) {
    return;
  }
  if (!typedByClaude && (document.isDirty || savedInEditorRecently(document.uri.fsPath))) {
    return;
  }
  if (!findRepository(document.uri.fsPath)) {
    return;
  }

  // Step 2: mark every line each change touched. A change containing N line breaks touches N + 1
  // lines.
  const key = document.uri.toString();
  const docMarks = marks.get(key) || { lines: new Set(), last: 0, timer: null };
  for (const change of event.contentChanges) {
    const firstLine = change.range.start.line;
    const lineBreaks = change.text.split('\n').length - 1;
    for (let line = firstLine; line <= firstLine + lineBreaks; line++) {
      docMarks.lines.add(line);
    }
    docMarks.last = firstLine + lineBreaks;
  }

  // Step 3: the marks disappear one typing window after the latest change.
  clearTimeout(docMarks.timer);
  docMarks.timer = setTimeout(() => {
    marks.delete(key);
    paintTypedLines(document);
  }, typingWindowMs());
  marks.set(key, docMarks);
  paintTypedLines(document);

  // Step 4: keep the newest line in view.
  if (setting('follow', true)) {
    const newestLine = new vscode.Range(docMarks.last, 0, docMarks.last, 0);
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document === document) {
        editor.revealRange(newestLine, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
      }
    }
  }
}

/**
 * Draws the typed-line highlights and the "Claude is typing…" tag in every visible editor that
 * shows this document, or clears them when the document has no marks left.
 * @param {vscode.TextDocument} document
 */
function paintTypedLines(document) {
  const docMarks = marks.get(document.uri.toString());
  for (const editor of vscode.window.visibleTextEditors) {
    if (editor.document !== document) {
      continue;
    }
    if (!docMarks) {
      editor.setDecorations(typedLineLook, []);
      editor.setDecorations(typingTagLook, []);
      continue;
    }

    // A marked line can lie past the end, if the file got shorter after it was marked.
    const lastLine = document.lineCount - 1;
    const highlighted = [...docMarks.lines]
      .filter((line) => line <= lastLine)
      .map((line) => new vscode.Range(line, 0, line, 0));
    editor.setDecorations(typedLineLook, highlighted);

    const tagLine = Math.min(docMarks.last, lastLine);
    const lineEnd = document.lineAt(tagLine).range.end.character;
    editor.setDecorations(typingTagLook, [new vscode.Range(tagLine, lineEnd, tagLine, lineEnd)]);
  }
}

// Added in 0.4.0, 2026-10-14 11:32 CDT (16:32 UTC):
// in a 👀 file, the lines waiting for your OK are tinted and tagged. The operator asked for this
// on 2026-10-13 and again on 2026-10-14, because VS Code's own mark is a thin bar in the margin
// that is easy to miss and hard to skim.

/**
 * Reads git's comparison of a file with its last approved version, and lists the lines to mark.
 * In plain English: for each block that differs, git prints a heading "@@ -a,b +c,d @@". In the
 * file as it is now, the block starts at line c and has d lines. A block with no lines (d = 0) is
 * text that was removed, b lines of it, right after line c. Git leaves out a count of 1.
 * @param {string} diffOutput what `git diff --cached -U0` printed for one file
 * @returns {{changed: number[], blockStarts: number[], blockEnds: number[], removals: object[]}}
 *     0-based line numbers: every new or changed line, the first and the last line of each
 *     changed block, and each removal as { line, count, above }, where above means the text was
 *     removed from the top of the file. blockEnds was added in 0.5.0.
 */
function parseChangedLines(diffOutput) {
  const changed = [];
  const blockStarts = [];
  const blockEnds = [];
  const removals = [];
  const blockHeading = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  for (const match of diffOutput.matchAll(blockHeading)) {
    // Step 1: where the block is in the file as it is now, and how many lines it has there.
    const removedCount = match[1] === undefined ? 1 : Number(match[1]);
    const firstLine = Number(match[2]); // 1-based, as git counts
    const lineCount = match[3] === undefined ? 1 : Number(match[3]);

    // Step 2: a block with lines is new or changed text; a block without lines is a removal.
    if (lineCount > 0) {
      blockStarts.push(firstLine - 1);
      blockEnds.push(firstLine + lineCount - 2);
      for (let line = firstLine; line < firstLine + lineCount; line++) {
        changed.push(line - 1);
      }
    } else {
      const atTop = firstLine === 0; // removed from before the first line
      removals.push({ line: atTop ? 0 : firstLine - 1, count: removedCount, above: atTop });
    }
  }
  return { changed, blockStarts, blockEnds, removals };
}

/**
 * Tints, in every visible editor, the lines of a 👀 file that differ from its last approved
 * version, tags the first line of each changed block, and marks where lines were removed. Clears
 * all of it once the file stops waiting: approved, discarded, or being worked on again.
 * Called at the end of every recompute and whenever the visible editors change. Git is asked only
 * when the file or git's state changed since the editor was last painted.
 */
function paintReviewLines() {
  for (const editor of vscode.window.visibleTextEditors) {
    // Step 1: only a file on disk, inside a repository, waiting for your OK, with the tint on
    // (setting liveEdit.reviewTint).
    const document = editor.document;
    const filePath = document.uri.fsPath;
    const repository = document.uri.scheme === 'file' ? findRepository(filePath) : null;
    const isWaiting = Boolean(repository) && tracker.view.get(filePath) === 'review';
    const shouldTint = isWaiting && setting('reviewTint', true);

    // Step 2: an editor already painted for this file and this state of git is left alone.
    const paintKey = shouldTint ? `${filePath}@${tracker.gitGeneration}` : 'clear';
    if (reviewPainted.get(editor) === paintKey) {
      continue;
    }
    reviewPainted.set(editor, paintKey);
    if (!shouldTint) {
      clearReviewLines(editor);
      forgetBlocks(filePath);
      continue;
    }

    // Step 3: ask git what differs from the last approved version (REVIEW_DIFF). A 👀 file has
    // nothing unstaged, so its staged text is what the editor shows, and --cached gives the right
    // line numbers; it also works before a project's first commit.
    const root = repository.rootUri.fsPath;
    const relativePath = path.relative(root, filePath);
    runGit(root, [...REVIEW_DIFF, '--', relativePath]).then(
      (diffOutput) => {
        // Step 4: draw, unless a newer paint replaced this one while git was answering, and keep
        // the blocks for the BEGIN and END lines (0.5.0).
        if (reviewPainted.get(editor) === paintKey) {
          drawReviewLines(editor, parseChangedLines(diffOutput));
          rememberBlocks(filePath, parseHunks(diffOutput));
        }
      },
      () => {}, // git failed: the editor stays as it is
    );
  }
}

/**
 * Draws the marks in one editor: the tint on changed lines, a scroll-bar mark where text was
 * removed, and "=== END ===" after a block that runs to the very end of the file. The BEGIN and
 * END lines themselves are CodeLens lines (provideReviewLenses). A line past the end of the
 * document, possible while git and the editor briefly disagree, is skipped.
 * @param {vscode.TextEditor} editor
 * @param {{changed: number[], blockEnds: number[], removals: object[]}} lines parseChangedLines()
 */
function drawReviewLines(editor, lines) {
  // Step 1: which lines exist, and a mark at the start of a line.
  const document = editor.document;
  const lastLine = document.lineCount - 1;
  const fits = (line) => line >= 0 && line <= lastLine;
  const startOf = (line) => new vscode.Range(line, 0, line, 0);

  // Step 2: the tint on every changed line.
  editor.setDecorations(reviewLineLook, lines.changed.filter(fits).map(startOf));

  // Step 3: a scroll-bar mark where lines were removed. The words for a removal are on the line
  // drawn above it (provideReviewLenses).
  const removalLines = lines.removals.map((removal) => removal.line).filter(fits);
  editor.setDecorations(removedMarkLook, removalLines.map(startOf));

  // Step 4: a block ending on the document's last line has no line below it for the END line.
  // That happens only in a file with no line break at its end, so its END goes after the block.
  const endOf = (line) => {
    const lastCharacter = document.lineAt(line).range.end.character;
    return new vscode.Range(line, lastCharacter, line, lastCharacter);
  };
  const endingLast = lines.blockEnds.filter((line) => line === lastLine);
  editor.setDecorations(endTagLook, endingLast.map(endOf));
}

/**
 * Removes the marks drawReviewLines() draws from one editor.
 * @param {vscode.TextEditor} editor
 */
function clearReviewLines(editor) {
  editor.setDecorations(reviewLineLook, []);
  editor.setDecorations(endTagLook, []);
  editor.setDecorations(removedMarkLook, []);
}

// Added in 0.5.0, 2026-10-14 12:27 CDT (17:27 UTC):
// a BEGIN line above each block waiting for your OK, with buttons that act on that block alone,
// and an END line below it, in place of 0.4.0's tags at the end of lines, which the operator
// found untidy. VS Code draws these as CodeLens lines, the kind its own merge-conflict view uses
// for "Accept Current Change | Accept Incoming Change". They sit between the lines of code;
// nothing is written into the file.

/**
 * Splits git's comparison of one file into its header and its blocks, keeping each block's text,
 * so a chosen few can be put back together into a patch git can apply.
 * @param {string} diffOutput what git printed for REVIEW_DIFF and one file
 * @returns {{header: string, hunks: object[]}} the lines before the first block, and the blocks
 *     as { id, oldStart, oldCount, newStart, newCount, text }. `id` is the block's "@@ … @@"
 *     line, which names it uniquely within the file; `text` is that line and the block's lines,
 *     each ending in a line break, including git's "\ No newline at end of file".
 */
function parseHunks(diffOutput) {
  const lines = diffOutput.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop(); // the line break after git's last line
  }
  const headerLines = [];
  const hunks = [];
  const blockHeading = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
  for (const line of lines) {
    // Step 1: a "@@" line starts a block. Git leaves out a count of 1.
    const match = blockHeading.exec(line);
    if (match) {
      hunks.push({
        id: match[0],
        oldStart: Number(match[1]),
        oldCount: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newCount: match[4] === undefined ? 1 : Number(match[4]),
        text: line + '\n',
      });
      continue;
    }

    // Step 2: any other line belongs to the block above it, or to the header before the first.
    if (hunks.length) {
      hunks[hunks.length - 1].text += line + '\n';
    } else {
      headerLines.push(line + '\n');
    }
  }
  return { header: headerLines.join(''), hunks };
}

/**
 * Words a number of lines, for example "1 line" or "3 lines".
 * @param {number} count
 * @returns {string}
 */
function linesWord(count) {
  return count === 1 ? '1 line' : `${count} lines`;
}

/**
 * Keeps a file's blocks for its BEGIN and END lines, and has VS Code draw them again.
 * @param {string} filePath
 * @param {{header: string, hunks: object[]}} reading from parseHunks()
 */
function rememberBlocks(filePath, reading) {
  reviewBlocks.set(filePath, reading);
  lensesChanged.fire();
  updateEditorContext();
}

/**
 * Forgets a file's blocks once it stops waiting, so its BEGIN and END lines go.
 * @param {string} filePath
 */
function forgetBlocks(filePath) {
  if (reviewBlocks.delete(filePath)) {
    lensesChanged.fire();
    updateEditorContext();
  }
}

/**
 * Lists the BEGIN and END lines for one document, with each block's buttons. VS Code calls this
 * through reviewLensProvider (registered in activate).
 * @param {vscode.TextDocument} document
 * @returns {vscode.CodeLens[]}
 */
function provideReviewLenses(document) {
  // Step 1: only for a file whose blocks git has reported, with the tint on.
  const reading = reviewBlocks.get(document.uri.fsPath);
  if (!reading || !setting('reviewTint', true)) {
    return [];
  }
  const lastLine = document.lineCount - 1;
  const lenses = [];
  const lineAbove = (line, title, commandId, commandArguments) => {
    // A lens with no command is drawn as plain words, and one with a command as a button (read
    // from VS Code's CodeLens code, 2026-10-14). VS Code puts " | " between lenses on one line.
    const command = { title, command: commandId || '', arguments: commandArguments };
    lenses.push(new vscode.CodeLens(new vscode.Range(line, 0, line, 0), command));
  };

  for (const hunk of reading.hunks) {
    // Step 2: where the block starts in the file as it is now (0-based). Removed text has no
    // lines left, so it is marked above the line that now follows it.
    const isRemoval = hunk.newCount === 0;
    const firstLine = isRemoval ? hunk.newStart : hunk.newStart - 1;
    if (firstLine > lastLine) {
      continue;
    }

    // Step 3: the heading, then the buttons, which act on this block alone. Since 0.7.0 the ✅
    // button names the block's lines, as in "✅ Approve lines 12-30" or "✅ Approve removal after
    // line 8".
    const thisBlock = [document.uri, [hunk.id]];
    const approveTitle = `✅ Approve ${describeBlocks([hunk])}`;
    if (isRemoval) {
      lineAbove(firstLine, `=== 🗑️ ${linesWord(hunk.oldCount)} removed here ===`);
      lineAbove(firstLine, approveTitle, 'liveEdit.approveBlocks', thisBlock);
    } else {
      lineAbove(firstLine, `=== 👀 BEGIN · ${linesWord(hunk.newCount)} waiting for your OK ===`);
      lineAbove(firstLine, approveTitle, 'liveEdit.approveBlocks', thisBlock);
    }
    lineAbove(firstLine, '📝 Ask Claude', 'liveEdit.askAboutBlocks', thisBlock);
    const discardTitle = isRemoval ? '↩️ Restore' : '↩️ Discard';
    lineAbove(firstLine, discardTitle, 'liveEdit.discardBlocks', thisBlock);
    lineAbove(firstLine, '🔍 Compare', 'liveEdit.showChanges', [document.uri]);

    // Step 4: the END line, above the line after the block. A block that runs to the end of a
    // file without a final line break has no such line; drawReviewLines writes its END instead.
    const lineAfter = firstLine + hunk.newCount;
    if (!isRemoval && lineAfter <= lastLine) {
      lineAbove(lineAfter, END_WORDS);
    }
  }
  return lenses;
}

/** What VS Code asks for the BEGIN and END lines (registered in activate). */
const reviewLensProvider = {
  onDidChangeCodeLenses: lensesChanged.event,
  provideCodeLenses: (document) => provideReviewLenses(document),
};

/**
 * The 💡 menu at a selection (0.8.0). When the selected lines touch blocks waiting for your OK,
 * offers to approve, discard or ask about exactly those blocks, and names their lines, for example
 * "✅ Approve lines 22, 26-27". A right-click entry's words are fixed when the extension is
 * installed (microsoft/vscode#110218), but VS Code takes these words each time it draws the menu.
 * @param {vscode.TextDocument} document
 * @param {vscode.Range|vscode.Selection} range what VS Code asks about: the selection, when it
 *     asks for the active editor
 * @returns {vscode.CodeAction[]} none for a bare cursor, or for lines that are not waiting
 */
function provideSelectionActions(document, range) {
  // Step 1: only in a file whose blocks git has reported, with the tint on.
  const reading = reviewBlocks.get(document.uri.fsPath);
  if (!reading || !setting('reviewTint', true)) {
    return [];
  }

  // Step 2: the selections, from the active editor when it shows this file (it may have several,
  // with Option+click), else the range VS Code passed. A bare cursor selects nothing.
  const editor = vscode.window.activeTextEditor;
  const selections = editor && editor.document === document ? editor.selections : [range];
  if (selections.every((selection) => selection.isEmpty)) {
    return [];
  }
  const touched = blocksTouched(reading.hunks, selectedLineRanges({ selections }));
  if (!touched.length) {
    return [];
  }

  // Step 3: one entry for each action, each naming the blocks' lines as the ✅ buttons do.
  const lines = describeBlocks(touched);
  const blockArguments = [document.uri, touched.map((hunk) => hunk.id)];
  const entry = (title, commandId) => {
    const action = new vscode.CodeAction(title, SELECTION_ACTION_KIND);
    action.command = { title, command: commandId, arguments: blockArguments };
    return action;
  };
  return [
    entry(`✅ Approve ${lines}`, 'liveEdit.approveBlocks'),
    entry(`↩️ Discard ${lines}`, 'liveEdit.discardBlocks'),
    entry(`📝 Ask Claude about ${lines}`, 'liveEdit.askAboutBlocks'),
  ];
}

/** What VS Code asks for the 💡 menu at a selection (registered in activate, 0.8.0). */
const selectionActionProvider = {
  provideCodeActions: (document, range) => provideSelectionActions(document, range),
};

// ---- 12. The right-click menu -------------------------------------------------------------------
// Added in 0.2.0, because the operator asked to approve or deny Claude's changes from the Explorer.

/**
 * Tells VS Code which paths each menu entry applies to, so an entry appears only where it can do
 * something. The "when" clauses in package.json read three lists:
 *   liveEdit.waitingPaths  files waiting for your OK and the folders above them: Approve, Discard
 *   liveEdit.changedPaths  every changed file and the folders above them: Ask Claude to change this
 *   liveEdit.changedFiles  every changed file: Show what changed
 * They are sent only when they differ from last time, because recompute runs several times a second
 * while Claude types.
 */
function updateContext() {
  const waitingPaths = new Set();
  const changedPaths = new Set();
  const changedFiles = [];
  for (const filePath of tracker.shownFiles) {
    const shown = tracker.view.get(filePath);
    if (!shown) {
      continue;
    }
    changedFiles.push(filePath);
    const repository = findRepository(filePath);
    if (!repository) {
      continue;
    }
    const isWaiting = shown === 'review' || shown === 'deleted';
    for (const listedPath of [filePath, ...foldersUpToRoot(filePath, repository.rootUri.fsPath)]) {
      changedPaths.add(listedPath);
      if (isWaiting) {
        waitingPaths.add(listedPath);
      }
    }
  }

  const summary = JSON.stringify([[...waitingPaths].sort(), [...changedPaths].sort()]);
  if (summary === lastContext) {
    return;
  }
  lastContext = summary;
  vscode.commands.executeCommand('setContext', 'liveEdit.waitingPaths', [...waitingPaths]);
  vscode.commands.executeCommand('setContext', 'liveEdit.changedPaths', [...changedPaths]);
  vscode.commands.executeCommand('setContext', 'liveEdit.changedFiles', changedFiles);
}

/**
 * Tells VS Code whether the active editor's file has blocks waiting, for the editor menu's when
 * clause (liveEdit.editorHasWaitingLines). Sent only when it changes (0.5.0).
 */
function updateEditorContext() {
  const editor = vscode.window.activeTextEditor;
  const reading = editor ? reviewBlocks.get(editor.document.uri.fsPath) : undefined;
  const hasWaitingLines = Boolean(reading && reading.hunks.length);
  if (hasWaitingLines === lastEditorContext) {
    return;
  }
  lastEditorContext = hasWaitingLines;
  vscode.commands.executeCommand('setContext', 'liveEdit.editorHasWaitingLines', hasWaitingLines);
}

/**
 * Collects the changed files under what you right-clicked: a file, a folder, or several selected
 * items. Only files whose state is one of `wantedStates` are kept, so that, for example, Approve
 * never picks up a file Claude is still writing.
 * @param {vscode.Uri} clickedUri the item you right-clicked
 * @param {vscode.Uri[]|undefined} selectedUris every selected item, when several are selected
 * @param {string[]} wantedStates for example ['review', 'deleted']
 * @returns {string[]} file paths
 */
function filesUnder(clickedUri, selectedUris, wantedStates) {
  const hasSelection = Array.isArray(selectedUris) && selectedUris.length;
  const items = hasSelection ? selectedUris : [clickedUri];
  const targets = items.filter(Boolean).map((uri) => uri.fsPath);
  const found = new Set();
  for (const target of targets) {
    for (const filePath of tracker.shownFiles) {
      if (isSameOrInside(filePath, target) && wantedStates.includes(tracker.view.get(filePath))) {
        found.add(filePath);
      }
    }
  }
  return [...found];
}

/**
 * Groups file paths by repository, as paths relative to each repository's root folder, because git
 * commands run one repository at a time.
 * @param {string[]} filePaths
 * @returns {Map<string, string[]>} repository root -> relative paths
 */
function groupByRepository(filePaths) {
  const groups = new Map();
  for (const filePath of filePaths) {
    const repository = findRepository(filePath);
    if (!repository) {
      continue;
    }
    const root = repository.rootUri.fsPath;
    if (!groups.has(root)) {
      groups.set(root, []);
    }
    groups.get(root).push(path.relative(root, filePath));
  }
  return groups;
}

/**
 * Names files for a commit message: up to NAMES_SHOWN by name, then "and N more".
 * @param {string[]} relativePaths
 * @returns {string}
 */
function describeFiles(relativePaths) {
  if (relativePaths.length <= NAMES_SHOWN) {
    return relativePaths.join(', ');
  }
  const named = relativePaths.slice(0, NAMES_SHOWN).join(', ');
  return `${named} and ${relativePaths.length - NAMES_SHOWN} more`;
}

/**
 * Runs git in a repository and returns what it printed, using the same git program as VS Code's git
 * extension.
 * @param {string} root the repository's root folder
 * @param {string[]} args git's arguments, for example ['rev-parse', 'HEAD']
 * @param {Object<string, string>} [extraEnvironment] variables to add for this run, for example
 *     GIT_INDEX_FILE for a temporary staging list (0.5.0)
 * @returns {Promise<string>} git's output; fails with git's error message
 */
function runGit(root, args, extraEnvironment) {
  const gitProgram = (tracker.gitApi && tracker.gitApi.git && tracker.gitApi.git.path) || 'git';
  const options = { timeout: GIT_TIMEOUT_MS };
  if (extraEnvironment) {
    options.env = { ...process.env, ...extraEnvironment };
  }
  return new Promise((resolve, reject) => {
    const finished = (error, output, errorOutput) => {
      if (error) {
        reject(new Error(String(errorOutput || error.message).trim()));
      } else {
        resolve(output);
      }
    };
    childProcess.execFile(gitProgram, ['-C', root, ...args], options, finished);
  });
}

/**
 * Menu: ✅ Approve ALL changes…. Commits the waiting files under what you right-clicked, after
 * warning that this takes every change in them, whether or not you reviewed each line (0.7.0, the
 * operator's ask).
 * @param {vscode.Uri} clickedUri
 * @param {vscode.Uri[]|undefined} selectedUris
 */
async function approve(clickedUri, selectedUris) {
  const files = filesUnder(clickedUri, selectedUris, ['review', 'deleted']);
  return approveFiles(files, true);
}

/**
 * Commits waiting files, with you as committer. A commit has a single author, so each repository
 * gets up to three commits, one per author (see section 13). Split out of approve() in 0.7.0, so
 * that approving every block of a file can skip the warning: those lines were named already.
 * @param {string[]} files from filesUnder()
 * @param {boolean} warnFirst whether to warn first that every change in them is approved
 */
async function approveFiles(files, warnFirst) {
  // Step 1: what to commit, and under whose name.
  if (!files.length) {
    return vscode.window.showInformationMessage('Nothing here is waiting for your OK.');
  }
  const committer = approverIdentity();
  if (!committer) {
    return vscode.window.showErrorMessage(NO_APPROVER);
  }

  // Step 2 (0.7.0): approving whole files takes lines you may not have read, so ask first.
  if (warnFirst && !(await confirmApprovingAll(files))) {
    return undefined;
  }

  // Step 3: in each repository, sort the files by author and make one commit per author.
  const ledger = io.readLedger();
  let approvedCount = 0;
  for (const [root, relativePaths] of groupByRepository(files)) {
    const filesByAuthor = { claude: [], both: [], you: [] };
    for (const relativePath of relativePaths) {
      const author = await whoWrote(root, relativePath, ledger);
      filesByAuthor[author].push(relativePath);
    }
    for (const [author, authorFiles] of Object.entries(filesByAuthor)) {
      if (!authorFiles.length) {
        continue;
      }
      try {
        await runGit(root, commitArguments(committer, author, authorFiles));
        approvedCount += authorFiles.length;
      } catch (error) {
        const project = path.basename(root);
        vscode.window.showErrorMessage(`Could not approve in ${project}: ${error.message}`);
      }
    }
  }

  // Step 4: confirm in the status bar.
  if (approvedCount) {
    const plural = approvedCount === 1 ? '' : 's';
    vscode.window.setStatusBarMessage(`✅ Approved ${approvedCount} file${plural}`, CONFIRMATION_MS);
  }
}

/**
 * The question Approve ALL changes… asks first (0.7.0). The operator asked for it: approving a
 * whole file takes every line in it, whether or not he has read them all.
 * @param {string[]} files the waiting files about to be committed
 * @returns {Promise<boolean>} true when you chose to approve
 */
async function confirmApprovingAll(files) {
  const names = files.map((filePath) => path.basename(filePath));
  const what = names.length === 1 ? names[0] : `${names.length} files`;
  const which = names.length === 1 ? 'it' : describeFiles(names);
  const detail =
    `This approves every change in ${which}, whether or not you have reviewed each line. ` +
    'To approve only some lines, use ✅ above a block, or select the lines and right-click.';
  const answer = await vscode.window.showWarningMessage(
    `Approve ALL changes in ${what}?`,
    { modal: true, detail },
    APPROVE_ALL_BUTTON,
  );
  return answer === APPROVE_ALL_BUTTON;
}

/**
 * Builds the git arguments for one approval commit.
 * @param {string[]} committer from approverIdentity()
 * @param {string} author 'claude', 'both' or 'you', from whoWrote()
 * @param {string[]} relativePaths the files to commit; none when the commit is made from a
 *     temporary staging list (approveBlocks)
 * @param {string} [what] what the message names; by default the files (0.5.0)
 * @returns {string[]}
 */
function commitArguments(committer, author, relativePaths, what) {
  let message = 'Approved in VS Code: ' + (what || describeFiles(relativePaths));
  if (author === 'both') {
    // Co-authored-by is the commit trailer GitHub documents for crediting a co-author.
    message += '\n\nCo-authored-by: ' + CLAUDE_AUTHOR;
  }
  const authorOption = author === 'claude' ? ['--author=' + CLAUDE_AUTHOR] : [];
  return [
    ...committer,
    'commit', '-q', ...authorOption,
    '-m', message,
    // "--" ends the options, so no file name can be mistaken for one. Naming the files commits just
    // those; anything else staged stays staged. With no names, git commits the staging list as it
    // is, which approveBlocks needs: a named file would be committed with all of its text.
    ...(relativePaths.length ? ['--', ...relativePaths] : []),
  ];
}

/**
 * Menu: ↩️ Discard Claude's change. After you confirm, puts the waiting files under what you
 * right-clicked back to their last approved version. The discarded version is kept in git's stash,
 * so it can be brought back.
 * @param {vscode.Uri} clickedUri
 * @param {vscode.Uri[]|undefined} selectedUris
 */
async function discard(clickedUri, selectedUris) {
  // Step 1: what to discard, and under whose name (a stash is a commit, so it needs one).
  const files = filesUnder(clickedUri, selectedUris, ['review', 'deleted']);
  if (!files.length) {
    return vscode.window.showInformationMessage('Nothing here is waiting for your OK.');
  }
  const committer = approverIdentity();
  if (!committer) {
    return vscode.window.showErrorMessage(NO_APPROVER);
  }

  // Step 2: ask first.
  const label = files.length === 1 ? path.basename(files[0]) : `${files.length} files`;
  const detail =
    "It goes back to its last approved version. The discarded version is kept in git's stash, so " +
    'Claude can bring it back.';
  const answer = await vscode.window.showWarningMessage(
    `Discard Claude's change to ${label}?`,
    { modal: true, detail },
    'Discard',
  );
  if (answer !== 'Discard') {
    return;
  }

  // Step 3: stash just these files, one repository at a time. A repository with no commit has no
  // approved version to go back to, so it is skipped with a message.
  for (const [root, relativePaths] of groupByRepository(files)) {
    const project = path.basename(root);
    try {
      await runGit(root, ['rev-parse', '--verify', '-q', 'HEAD']);
    } catch (error) {
      vscode.window.showWarningMessage(
        `${project} has no approved version yet, so there is nothing to go back to. ` +
          'Approve it, or ask Claude to change it.',
      );
      continue;
    }
    const stashArguments = [
      ...committer,
      // --include-untracked: should any of these files be new and untracked, it goes into the stash
      // too, instead of being left behind.
      'stash', 'push', '-q', '--include-untracked',
      '-m', 'Discarded in VS Code: ' + describeFiles(relativePaths),
      '--', ...relativePaths,
    ];
    try {
      await runGit(root, stashArguments);
    } catch (error) {
      vscode.window.showErrorMessage(`Could not discard in ${project}: ${error.message}`);
    }
  }
}

/**
 * Menu: 📝 Ask Claude to change this. Asks what should change, then saves your note, with the files
 * it is about, to the inbox file, which Claude reads with your next chat message.
 * @param {vscode.Uri} clickedUri
 * @param {vscode.Uri[]|undefined} selectedUris
 */
async function requestChange(clickedUri, selectedUris) {
  // Step 1: the files the note is about: the changed ones under what you clicked, or else the
  // clicked item itself.
  let files = filesUnder(clickedUri, selectedUris, ['typing', 'progress', 'review', 'deleted']);
  if (!files.length && clickedUri) {
    files = [clickedUri.fsPath];
  }
  if (!files.length) {
    return;
  }

  // Step 2: ask for the note. ignoreFocusOut keeps the box open if you click elsewhere, so what you
  // typed is not lost.
  const label =
    files.length === 1 ? vscode.workspace.asRelativePath(files[0], true) : `${files.length} files`;
  const note = await vscode.window.showInputBox({
    title: `Ask Claude to change ${label}`,
    prompt: 'Claude reads this with your next chat message.',
    placeHolder: 'What should change?',
    ignoreFocusOut: true,
  });
  if (!note || !note.trim()) {
    return;
  }

  // Step 3: save it as one JSON line, then update the status bar's note count.
  const entry = { at: new Date().toISOString(), files, note: note.trim() };
  fs.appendFileSync(inboxPath(), JSON.stringify(entry) + '\n');
  countUnreadNotes();
  vscode.window.setStatusBarMessage('📝 Note saved for Claude', CONFIRMATION_MS);
}

/**
 * Menu: 🔍 Show what changed. Opens the last approved version beside the current one. A new file has
 * no approved version, so it simply opens; a deleted file opens its last approved version.
 * @param {vscode.Uri} clickedUri
 */
async function showChanges(clickedUri) {
  if (!clickedUri) {
    return;
  }

  // Step 1: is there an approved version? "git cat-file -e HEAD:<file>" succeeds only when the last
  // commit holds the file.
  const repository = findRepository(clickedUri.fsPath);
  let inLastCommit = false;
  if (repository) {
    const root = repository.rootUri.fsPath;
    // git writes paths with forward slashes, whatever the system uses.
    const gitPath = path.relative(root, clickedUri.fsPath).split(path.sep).join('/');
    try {
      await runGit(root, ['cat-file', '-e', 'HEAD:' + gitPath]);
      inLastCommit = true;
    } catch (error) {
      inLastCommit = false;
    }
  }
  if (!inLastCommit) {
    return vscode.window.showTextDocument(clickedUri, { preview: false });
  }

  // Step 2: open the comparison, or for a deleted file its approved version alone.
  const approvedVersion = tracker.gitApi.toGitUri(clickedUri, 'HEAD');
  if (tracker.view.get(clickedUri.fsPath) === 'deleted') {
    return vscode.window.showTextDocument(approvedVersion, { preview: true });
  }
  const title = `${path.basename(clickedUri.fsPath)} (last approved ↔ now)`;
  return vscode.commands.executeCommand('vscode.diff', approvedVersion, clickedUri, title);
}

// Added in 0.5.0, 2026-10-14 12:27 CDT (17:27 UTC): Approve, Discard and Ask Claude for some
// blocks of a file, from the buttons on each block's BEGIN line and from the editor's right-click
// menu on selected lines. The smallest part that can be approved or discarded is a whole block.

/**
 * Finds a file's repository and reads its blocks from git now, so a block is never acted on from
 * an old reading.
 * @param {vscode.Uri} fileUri
 * @returns {Promise<{root: string, relativePath: string, reading: object}|null>} null, after
 *     saying why, when the file is not in a repository or git cannot be read
 */
async function readBlocks(fileUri) {
  const repository = fileUri ? findRepository(fileUri.fsPath) : null;
  if (!repository) {
    vscode.window.showInformationMessage('This file is not in a git project.');
    return null;
  }
  const root = repository.rootUri.fsPath;
  const relativePath = path.relative(root, fileUri.fsPath);
  try {
    const diffOutput = await runGit(root, [...REVIEW_DIFF, '--', relativePath]);
    return { root, relativePath, reading: parseHunks(diffOutput) };
  } catch (error) {
    vscode.window.showErrorMessage(`Could not read the changes: ${error.message}`);
    return null;
  }
}

/**
 * Names blocks for a message, for example "lines 4-5, 21; removal after line 11".
 * @param {object[]} hunks from parseHunks()
 * @returns {string}
 */
function describeBlocks(hunks) {
  const spans = [];
  const removals = [];
  for (const hunk of hunks) {
    if (hunk.newCount === 0) {
      const where = hunk.newStart === 0 ? 'at the top' : `after line ${hunk.newStart}`;
      removals.push('removal ' + where);
      continue;
    }
    const lastLine = hunk.newStart + hunk.newCount - 1;
    spans.push(lastLine === hunk.newStart ? `${hunk.newStart}` : `${hunk.newStart}-${lastLine}`);
  }
  const parts = [];
  if (spans.length) {
    const isOneLine = spans.length === 1 && !spans[0].includes('-');
    parts.push((isOneLine ? 'line ' : 'lines ') + spans.join(', '));
  }
  return parts.concat(removals).join('; ');
}

/**
 * The lines a block covers in the file as it is now, counted from 1. A removal covers the two
 * lines either side of where the text was taken out, so selecting either one picks it.
 * @param {object} hunk from parseHunks()
 * @returns {number[]} [first, last]
 */
function blockLines(hunk) {
  if (hunk.newCount === 0) {
    return [hunk.newStart, hunk.newStart + 1];
  }
  return [hunk.newStart, hunk.newStart + hunk.newCount - 1];
}

/**
 * Finds the blocks that some line ranges touch.
 * @param {object[]} hunks from parseHunks()
 * @param {number[][]} ranges [first, last] line numbers, counted from 1
 * @returns {object[]} the blocks touched, in file order
 */
function blocksTouched(hunks, ranges) {
  return hunks.filter((hunk) => {
    const [first, last] = blockLines(hunk);
    return ranges.some(([from, to]) => from <= last && to >= first);
  });
}

/**
 * The lines selected in an editor, counted from 1: one range per selection, so Option+click on
 * several lines gives several ranges. A selection ending at the very start of a line, as when you
 * drag down to it, does not include that line.
 * @param {vscode.TextEditor} editor
 * @returns {number[][]} [first, last] for each selection
 */
function selectedLineRanges(editor) {
  return editor.selections.map((selection) => {
    let lastLine = selection.end.line;
    if (selection.end.character === 0 && lastLine > selection.start.line) {
      lastLine -= 1;
    }
    return [selection.start.line + 1, lastLine + 1];
  });
}

/**
 * ✅ on a block, and the editor menu's Approve the selected lines…: commits the chosen blocks of
 * one file, with you as committer, and leaves its other blocks waiting. Choosing every block is
 * the same as Approve on the file, without its warning (0.7.0): the lines were named already.
 * @param {vscode.Uri} fileUri
 * @param {string[]} blockIds the blocks' "@@ … @@" lines, as parseHunks() names them
 */
async function approveBlocks(fileUri, blockIds) {
  // Step 1: the file's blocks as git reports them now, and which were chosen.
  const found = await readBlocks(fileUri);
  if (!found) {
    return;
  }
  const { root, relativePath, reading } = found;
  const chosen = reading.hunks.filter((hunk) => blockIds.includes(hunk.id));
  if (!chosen.length) {
    return vscode.window.showInformationMessage(STALE_BLOCK);
  }
  if (chosen.length === reading.hunks.length) {
    return approveFiles(filesUnder(fileUri, undefined, ['review', 'deleted']), false);
  }
  const committer = approverIdentity();
  if (!committer) {
    return vscode.window.showErrorMessage(NO_APPROVER);
  }

  // Step 2: a temporary staging list holding the last commit plus the chosen blocks. Pointing
  // GIT_INDEX_FILE at it keeps the real staging list, which holds the whole change, untouched.
  const scratch = path.join(os.tmpdir(), `live-edit-${process.pid}-${Date.now()}`);
  const temporaryList = { GIT_INDEX_FILE: scratch + '.index' };
  const patchFile = scratch + '.patch';
  fs.writeFileSync(patchFile, reading.header + chosen.map((hunk) => hunk.text).join(''));
  try {
    await runGit(root, ['read-tree', 'HEAD'], temporaryList);
    await runGit(root, [...APPLY_BLOCKS, '--cached', patchFile], temporaryList);

    // Step 3: commit that list, named as Approve names a commit (section 13).
    const author = await whoWrote(root, relativePath, io.readLedger());
    const what = `${relativePath} (${describeBlocks(chosen)})`;
    await runGit(root, commitArguments(committer, author, [], what), temporaryList);
    vscode.window.setStatusBarMessage(`✅ Approved ${describeBlocks(chosen)}`, CONFIRMATION_MS);
  } catch (error) {
    vscode.window.showErrorMessage(`Could not approve those lines: ${error.message}`);
  } finally {
    fs.rmSync(patchFile, { force: true });
    fs.rmSync(temporaryList.GIT_INDEX_FILE, { force: true });
  }
}

/**
 * ↩️ on a block, and the editor menu's Discard the selected changes: after you confirm, puts the
 * chosen blocks of one file back to their last approved version and leaves the rest waiting.
 * Choosing every block is the same as Discard on the file.
 * @param {vscode.Uri} fileUri
 * @param {string[]} blockIds the blocks' "@@ … @@" lines, as parseHunks() names them
 */
async function discardBlocks(fileUri, blockIds) {
  // Step 1: the file's blocks as git reports them now, and which were chosen.
  const found = await readBlocks(fileUri);
  if (!found) {
    return;
  }
  const { root, relativePath, reading } = found;
  const chosen = reading.hunks.filter((hunk) => blockIds.includes(hunk.id));
  if (!chosen.length) {
    return vscode.window.showInformationMessage(STALE_BLOCK);
  }
  if (chosen.length === reading.hunks.length) {
    return discard(fileUri);
  }
  const committer = approverIdentity();
  if (!committer) {
    return vscode.window.showErrorMessage(NO_APPROVER);
  }

  // Step 2: ask first.
  const what = `${relativePath} (${describeBlocks(chosen)})`;
  const detail =
    'Those lines go back to their last approved version, and the rest of the file stays ' +
    "waiting. The file as it was is kept in git's stash, so Claude can bring it back.";
  const answer = await vscode.window.showWarningMessage(
    `Discard Claude's change to ${what}?`,
    { modal: true, detail },
    'Discard',
  );
  if (answer !== 'Discard') {
    return;
  }

  // Step 3: stash the whole file, which takes it back to its last approved version and keeps it
  // as it was, then put back the blocks you kept. Should putting them back fail, the stash is
  // brought back too, so the file is never left half done.
  const kept = reading.hunks.filter((hunk) => !chosen.includes(hunk));
  const patchFile = path.join(os.tmpdir(), `live-edit-${process.pid}-${Date.now()}.patch`);
  fs.writeFileSync(patchFile, reading.header + kept.map((hunk) => hunk.text).join(''));
  const stashArguments = [
    ...committer,
    'stash', 'push', '-q', '--include-untracked',
    '-m', 'Discarded in VS Code: ' + what,
    '--', relativePath,
  ];
  try {
    await runGit(root, stashArguments);
    try {
      await runGit(root, [...APPLY_BLOCKS, '--index', patchFile]);
    } catch (error) {
      await runGit(root, ['stash', 'pop', '-q', '--index']);
      throw error;
    }
    vscode.window.setStatusBarMessage(`↩️ Discarded ${describeBlocks(chosen)}`, CONFIRMATION_MS);
  } catch (error) {
    vscode.window.showErrorMessage(`Could not discard those lines: ${error.message}`);
  } finally {
    fs.rmSync(patchFile, { force: true });
  }
}

/**
 * 📝 on a block: asks what should change about it (see askAboutLines).
 * @param {vscode.Uri} fileUri
 * @param {string[]} blockIds the blocks' "@@ … @@" lines, as parseHunks() names them
 */
async function askAboutBlocks(fileUri, blockIds) {
  const found = await readBlocks(fileUri);
  if (!found) {
    return;
  }
  const chosen = found.reading.hunks.filter((hunk) => blockIds.includes(hunk.id));
  if (!chosen.length) {
    return vscode.window.showInformationMessage(STALE_BLOCK);
  }
  return askAboutLines(fileUri, chosen.map(blockLines));
}

/**
 * The editor menu's Ask Claude about the selected lines, and 📝 on a block: asks what should
 * change, then saves the note with the file and its line numbers to the inbox, as Ask Claude to
 * change this does for whole files.
 * @param {vscode.Uri} fileUri
 * @param {number[][]} ranges [first, last] line numbers, counted from 1
 */
async function askAboutLines(fileUri, ranges) {
  // Step 1: ask for the note, naming the lines.
  const spans = ranges.map(([first, last]) => (first === last ? `${first}` : `${first}-${last}`));
  const label = `${vscode.workspace.asRelativePath(fileUri.fsPath, true)}, ${spans.join(', ')}`;
  const note = await vscode.window.showInputBox({
    title: `Ask Claude to change ${label}`,
    prompt:
      'Claude reads this at once when the chat is waiting for you, otherwise with your next ' +
      'message.',
    placeHolder: 'What should change?',
    ignoreFocusOut: true,
  });
  if (!note || !note.trim()) {
    return;
  }

  // Step 2: save it as one JSON line, then update the status bar's note count.
  const entry = {
    at: new Date().toISOString(),
    files: [fileUri.fsPath],
    lines: ranges,
    note: note.trim(),
  };
  fs.appendFileSync(inboxPath(), JSON.stringify(entry) + '\n');
  countUnreadNotes();
  vscode.window.setStatusBarMessage('📝 Note saved for Claude', CONFIRMATION_MS);
}

/**
 * Editor menu, ✅ Approve the selected lines…: every block the selection touches, once you have
 * confirmed the lines it names (0.7.0).
 */
function approveSelection() {
  return actOnSelection(confirmThenApproveBlocks);
}

/** Editor menu, ↩️ Discard the selected changes: every block the selection touches. */
function discardSelection() {
  return actOnSelection(discardBlocks);
}

/** Editor menu, 📝 Ask Claude about the selected lines: any lines, in any file. */
function askAboutSelection() {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return undefined;
  }
  return askAboutLines(editor.document.uri, selectedLineRanges(editor));
}

/**
 * Runs an action (discardBlocks, or since 0.7.0 confirmThenApproveBlocks) on the blocks the
 * active editor's selection touches.
 * @param {function(vscode.Uri, string[], object): Promise} action given the file, the blocks' ids
 *     and, for naming them, { blocks, ranges, relativePath }
 */
async function actOnSelection(action) {
  // Step 1: the editor, and its file's blocks as git reports them now.
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return undefined;
  }
  const found = await readBlocks(editor.document.uri);
  if (!found) {
    return undefined;
  }

  // Step 2: the blocks the selected lines touch.
  const ranges = selectedLineRanges(editor);
  const touched = blocksTouched(found.reading.hunks, ranges);
  if (!touched.length) {
    const nothing = 'None of the selected lines is waiting for your OK.';
    return vscode.window.showInformationMessage(nothing);
  }
  const blockIds = touched.map((hunk) => hunk.id);
  const naming = { blocks: touched, ranges, relativePath: found.relativePath };
  return action(editor.document.uri, blockIds, naming);
}

/**
 * The editor menu's Approve the selected lines…, once the blocks are found (0.7.0): names the
 * lines that will be approved, and approves them when you confirm. VS Code gives a menu entry
 * fixed words (read from its code, VS Code 1.141.2, on 2026-10-14), so the lines are named here.
 * @param {vscode.Uri} fileUri
 * @param {string[]} blockIds
 * @param {{blocks: object[], ranges: number[][], relativePath: string}} naming the blocks, the
 *     selected lines and the file's path, from actOnSelection()
 */
async function confirmThenApproveBlocks(fileUri, blockIds, naming) {
  // Step 1: a block the selection covers only in part is approved whole, so the question says so.
  const isSelected = (line) => naming.ranges.some(([from, to]) => line >= from && line <= to);
  const reachesBeyond = naming.blocks.some((hunk) => {
    if (hunk.newCount === 0) {
      return false; // a removal has no lines left in the file to select
    }
    const [first, last] = blockLines(hunk);
    for (let line = first; line <= last; line++) {
      if (!isSelected(line)) {
        return true;
      }
    }
    return false;
  });

  // Step 2: ask, naming the lines as the ✅ buttons and the commit message do.
  const answer = await vscode.window.showInformationMessage(
    `Approve ${describeBlocks(naming.blocks)} in ${naming.relativePath}?`,
    { modal: true, detail: reachesBeyond ? WHOLE_BLOCKS_NOTE : undefined },
    APPROVE_BUTTON,
  );
  if (answer !== APPROVE_BUTTON) {
    return undefined;
  }
  return approveBlocks(fileUri, blockIds);
}

// ---- 13. Who is named on a commit ---------------------------------------------------------------
// Added in 0.3.0. You are always the committer, because you approved the change. The author is
// whoever wrote it:
//   - Claude, when the file is exactly what Claude's typing helper last wrote (the helper records a
//     checksum of every write in its ledger);
//   - you, with a "Co-authored-by: Claude" line, when you changed the file after Claude wrote it;
//   - you alone, for anything Claude did not write.
// The account VS Code runs as on the server has no git identity of its own, so both names are
// passed to git on every call.

/**
 * File reads the authorship check needs, kept together in one object so the tests can replace them
 * (test/state-test.js sets module.exports._test.io.hash).
 */
const io = {
  /**
   * @param {string} filePath
   * @returns {string} the MD5 checksum of the file's bytes, or 'deleted' if the file is gone
   */
  hash: (filePath) => {
    if (!fs.existsSync(filePath)) {
      return 'deleted';
    }
    return crypto.createHash('md5').update(fs.readFileSync(filePath)).digest('hex');
  },

  /**
   * Reads the typing helper's ledger (one JSON line per write) and keeps each file's newest entry.
   * @returns {Map<string, {at: number, file: string, md5: string, op: string}>}
   */
  readLedger: () => {
    const newestByFile = new Map();
    let text = '';
    try {
      text = fs.readFileSync(ledgerPath(), 'utf8');
    } catch (error) {
      return newestByFile; // no ledger yet: Claude has written nothing through the helper
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) {
        continue;
      }
      try {
        const entry = JSON.parse(line);
        if (entry.file) {
          newestByFile.set(entry.file, entry);
        }
      } catch (error) {
        // A half-written last line, while the helper is writing it. The next read will have it.
      }
    }
    return newestByFile;
  },
};

/**
 * Builds the git options that name you as committer, from the workspace settings.
 * @returns {string[]|null} ['-c', 'user.name=…', '-c', 'user.email=…'], or null when either the
 *     name or the email is not set
 */
function approverIdentity() {
  const name = String(setting('approverName', '') || '').trim();
  const email = String(setting('approverEmail', '') || '').trim();
  if (!name || !email) {
    return null;
  }
  return ['-c', 'user.name=' + name, '-c', 'user.email=' + email];
}

/**
 * Resolves symbolic links in a path, as the ledger stores paths. A file that no longer exists (it
 * was deleted) is resolved through its folder.
 * @param {string} filePath
 * @returns {string}
 */
function resolvePath(filePath) {
  try {
    return fs.realpathSync(filePath);
  } catch (error) {
    const folder = path.dirname(filePath);
    if (folder === filePath) {
      return filePath; // reached the top of the file system
    }
    return path.join(resolvePath(folder), path.basename(filePath));
  }
}

/**
 * Decides who wrote the change waiting in a file.
 * @param {string} root the repository's root folder
 * @param {string} relativePath the file, relative to root
 * @param {Map} ledger from io.readLedger()
 * @returns {Promise<string>} 'claude', 'both' or 'you'
 */
async function whoWrote(root, relativePath, ledger) {
  const filePath = path.join(root, relativePath);
  const claudesWrite = ledger.get(resolvePath(filePath));

  // Step 1: a file Claude never wrote through the helper is yours.
  if (!claudesWrite) {
    return 'you';
  }

  // Step 2: when Claude's last write is older than the file's last commit, that write was approved
  // already, and the change waiting now is yours. Both times are in seconds.
  let lastCommitAt = 0;
  try {
    const output = await runGit(root, ['log', '-1', '--format=%ct', '--', relativePath]);
    // A file that was never committed prints nothing, which parses as NaN and becomes 0.
    lastCommitAt = parseInt(output, 10) || 0;
  } catch (error) {
    lastCommitAt = 0;
  }
  if (!(claudesWrite.at > lastCommitAt)) {
    return 'you';
  }

  // Step 3: unchanged since Claude wrote it means Claude's; changed since means both of you.
  if (io.hash(filePath) === claudesWrite.md5) {
    return 'claude';
  }
  return 'both';
}

// ---- 14. Start and stop -------------------------------------------------------------------------

/**
 * Called by VS Code once it has finished starting (activation event onStartupFinished in
 * package.json). Sets up the status bar, the editor highlights, the Explorer icons, the listeners
 * and the menu commands, then connects to the git extension.
 * @param {vscode.ExtensionContext} context
 */
async function activate(context) {
  // Step 1: the things that draw: the status bar item, the typed-line highlight, the typing tag,
  // the three 👀 marks, and the Explorer icons.
  // A higher priority places an item further left (VS Code API documentation).
  statusBar = vscode.window.createStatusBarItem(
    'liveEdit.status',
    vscode.StatusBarAlignment.Left,
    1000,
  );
  statusBar.name = 'Live edit indicator';
  typedLineLook = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('liveEdit.typingLineBackground'),
    // The same line is also marked in the scroll bar, so typing off screen can be spotted.
    overviewRulerColor: new vscode.ThemeColor('liveEdit.typingForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  typingTagLook = vscode.window.createTextEditorDecorationType({
    after: {
      contentText: '   💬 Claude is typing…',
      color: new vscode.ThemeColor('liveEdit.typingForeground'),
      fontStyle: 'italic',
    },
  });
  // Added in 0.4.0, 2026-10-14 11:32 CDT (16:32 UTC): the marks in a 👀 file. The tint and the
  // removals are also marked in the scroll bar, so a long file can be skimmed. Changed in 0.5.0,
  // 2026-10-14 12:27 CDT (17:27 UTC): the tags at the end of lines gave way to the BEGIN and END
  // lines (reviewLensProvider); only an END after a file's very last line is still written so.
  reviewLineLook = vscode.window.createTextEditorDecorationType({
    isWholeLine: true,
    backgroundColor: new vscode.ThemeColor('liveEdit.reviewLineBackground'),
    overviewRulerColor: new vscode.ThemeColor('liveEdit.reviewForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  endTagLook = vscode.window.createTextEditorDecorationType({
    after: {
      contentText: '   ' + END_WORDS,
      color: new vscode.ThemeColor('liveEdit.reviewForeground'),
      fontStyle: 'italic',
    },
  });
  removedMarkLook = vscode.window.createTextEditorDecorationType({
    overviewRulerColor: new vscode.ThemeColor('liveEdit.deletedForeground'),
    overviewRulerLane: vscode.OverviewRulerLane.Full,
  });
  context.subscriptions.push(
    statusBar,
    typedLineLook,
    typingTagLook,
    reviewLineLook,
    endTagLook,
    removedMarkLook,
    decorationsChanged,
    lensesChanged,
    vscode.window.registerFileDecorationProvider(decorationProvider),
    vscode.languages.registerCodeLensProvider({ scheme: 'file' }, reviewLensProvider),
    // 0.8.0: the 💡 menu's entries at a selection.
    vscode.languages.registerCodeActionsProvider({ scheme: 'file' }, selectionActionProvider, {
      providedCodeActionKinds: [SELECTION_ACTION_KIND],
    }),
  );

  // Step 2: listen for writes on disk, for your own saves, and for text changing in open files.
  const watcher = vscode.workspace.createFileSystemWatcher('**/*');
  const rememberSave = (document) => tracker.userSave.set(document.uri.fsPath, tracker.now());
  context.subscriptions.push(
    watcher,
    watcher.onDidChange(onFileWritten),
    watcher.onDidCreate(onFileWritten),
    watcher.onDidDelete(() => scheduleRecompute()),
    // A save is remembered both as it starts and as it ends, so the disk write it causes finds it
    // whether VS Code reports that write before or after the save completes.
    vscode.workspace.onWillSaveTextDocument((event) => rememberSave(event.document)),
    vscode.workspace.onDidSaveTextDocument(rememberSave),
    vscode.workspace.onDidChangeTextDocument(onDocChange),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      vscode.workspace.textDocuments.forEach((document) => paintTypedLines(document));
      paintReviewLines();
    }),
    vscode.window.onDidChangeActiveTextEditor(() => updateEditorContext()),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('liveEdit')) {
        scheduleRecompute();
      }
    }),
  );

  // Step 3: the commands behind the status bar click, the four menu entries, each block's buttons
  // and the editor menu's three entries (0.5.0); and since 0.9.0 the speedometer's dial, whose
  // page, command and settings listener speed-gauge.js registers.
  context.subscriptions.push(
    vscode.commands.registerCommand('liveEdit.openTyping', openFileBeingTyped),
    vscode.commands.registerCommand('liveEdit.approve', approve),
    vscode.commands.registerCommand('liveEdit.requestChange', requestChange),
    vscode.commands.registerCommand('liveEdit.discard', discard),
    vscode.commands.registerCommand('liveEdit.showChanges', showChanges),
    vscode.commands.registerCommand('liveEdit.approveBlocks', approveBlocks),
    vscode.commands.registerCommand('liveEdit.askAboutBlocks', askAboutBlocks),
    vscode.commands.registerCommand('liveEdit.discardBlocks', discardBlocks),
    vscode.commands.registerCommand('liveEdit.approveSelection', approveSelection),
    vscode.commands.registerCommand('liveEdit.askAboutSelection', askAboutSelection),
    vscode.commands.registerCommand('liveEdit.discardSelection', discardSelection),
    ...speedGauge.registerSpeedGauge(context),
  );

  // Step 4: watch the note inbox and, since 0.6.0, the typing queue; stop both, and the timers,
  // when the extension stops.
  context.subscriptions.push(
    { dispose: () => fs.unwatchFile(inboxPath()) },
    { dispose: stopTimers },
    typing.startTypingQueue({ onStart: onEditorTypingStart, onFinish: onEditorTypingFinish }),
  );
  fs.watchFile(inboxPath(), { interval: INBOX_POLL_MS }, countUnreadNotes);
  countUnreadNotes();

  // Step 5: connect to the built-in git extension, and work everything out again whenever a
  // repository changes, opens or closes.
  const gitExtension = vscode.extensions.getExtension('vscode.git');
  if (!gitExtension) {
    return;
  }
  const gitExports = gitExtension.isActive ? gitExtension.exports : await gitExtension.activate();
  tracker.gitApi = gitExports.getAPI(1); // version 1 is the only version the git extension offers
  const refresh = () => {
    tracker.gitGeneration += 1; // so open 👀 files are compared with git again (0.4.0)
    readGitState();
    scheduleRecompute();
  };
  const watchRepository = (repository) => {
    context.subscriptions.push(repository.state.onDidChange(refresh));
  };
  tracker.gitApi.repositories.forEach(watchRepository);
  context.subscriptions.push(
    tracker.gitApi.onDidOpenRepository((repository) => {
      watchRepository(repository);
      refresh();
    }),
    tracker.gitApi.onDidCloseRepository(refresh),
  );
  readGitState();
  recompute();
}

/** Stops the blinking and any waiting recompute, so nothing runs after the extension stops. */
function stopTimers() {
  if (tracker.blinkTimer) {
    clearInterval(tracker.blinkTimer);
  }
  if (tracker.recomputeTimer) {
    clearTimeout(tracker.recomputeTimer);
  }
}

/** Called by VS Code when the extension stops. All the clean-up is in context.subscriptions. */
function deactivate() {}

module.exports = {
  activate,
  deactivate,

  // For the tests only (test/state-test.js, and test/blocks-git-test.js since 0.5.0): exactly the
  // internals they drive and inspect, so renaming any of them breaks the tests. The tests know
  // `tracker` by its earlier name, `st`.
  _test: {
    st: tracker,
    marks,
    io,
    recompute,
    blinkTick,
    onDocChange,
    updateContext,
    approve,
    discard,
    requestChange,
    showChanges,
    parseChangedLines,
    parseHunks,
    blocksTouched,
    approveBlocks,
    discardBlocks,
    askAboutBlocks,
    approveSelection,
    onEditorTypingStart,
    onEditorTypingFinish,
  },
};
