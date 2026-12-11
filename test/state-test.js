// Offline test of extension.js with a simulated VS Code API and git extension. Run: node test/state-test.js
'use strict';
const Module = require('module'), assert = require('assert');
const disp = { dispose() {} };
class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return disp; }; } fire(x) { this.l.forEach((f) => f(x)); } dispose() {} }
const Uri = { file: (p) => ({ scheme: 'file', fsPath: p, toString: () => 'file://' + p }) };
let watcher = {}, provider = null, bar = null; const decoCalls = []; const looks = []; let diffOutput = '';

// Added in 0.5.0: the CodeLens provider the extension registers (its BEGIN and END lines), and,
// for every git command it runs, the staging list it used (null for the real one) and the text
// of any patch it applied.
let lensProvider = null;
// Added in 0.8.0: the provider of the 💡 menu's entries at a selection.
let actionProvider = null;
const gitIndexFiles = [];
const appliedPatches = [];
const executed = [], infos = [], errors = [], warned = [], gitCalls = []; let noHead = false;
const INBOX_FILE = require('path').join(require('os').tmpdir(), 'liveedit-test-inbox-' + process.pid + '.jsonl');
const WRITES_FILE = require('path').join(require('os').tmpdir(), 'liveedit-test-writes-' + process.pid + '.jsonl');
const conf = { inboxPath: INBOX_FILE, writesPath: WRITES_FILE, approverName: 'Test Approver', approverEmail: 'approver@test.invalid' };   // never the real files
// Added in 0.6.0: the typing queue is off, and points at a folder that never exists, so these
// tests never read the real one. test/typing-test.js tests the queue.
conf.typeInEditor = false;
conf.typingQueuePath = INBOX_FILE + '.queue';
const vscode = {
  EventEmitter, Uri,
  ThemeColor: class { constructor(id) { this.id = id; } },
  FileDecoration: class { constructor(b, t, c) { this.badge = b; this.tooltip = t; this.color = c; } },
  Range: class { constructor(a, b, c, d) { this.a = a; this.c = c; } },
  // Added in 0.5.0: what the BEGIN and END lines are made of, and where they are registered.
  CodeLens: class {
    constructor(range, command) {
      this.range = range;
      this.command = command;
    }
  },
  // Added in 0.8.0: what the 💡 menu's entries are made of.
  CodeAction: class {
    constructor(title, kind) {
      this.title = title;
      this.kind = kind;
    }
  },
  CodeActionKind: { Refactor: { append: (part) => ({ value: 'refactor.' + part }) } },
  languages: {
    registerCodeLensProvider: (selector, codeLensProvider) => {
      lensProvider = codeLensProvider;
      return disp;
    },
    registerCodeActionsProvider: (selector, codeActionProvider) => {
      actionProvider = codeActionProvider;
      return disp;
    },
  },
  StatusBarAlignment: { Left: 1 }, OverviewRulerLane: { Full: 7 }, TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  workspace: {
    getConfiguration: () => ({ get: (k, d) => (k in conf ? conf[k] : d) }),
    createFileSystemWatcher: () => ({ onDidChange: (f) => (watcher.change = f, disp), onDidCreate: (f) => (watcher.create = f, disp), onDidDelete: () => disp, dispose() {} }),
    asRelativePath: (p) => 'proj/' + p.split('/').slice(2).join('/'),
    onWillSaveTextDocument: () => disp, onDidSaveTextDocument: () => disp, onDidChangeTextDocument: () => disp, onDidChangeConfiguration: () => disp,
    textDocuments: [],
  },
  window: {
    createStatusBarItem: () => (bar = { show() { this.visible = true; }, hide() { this.visible = false; }, dispose() {} }),
    registerFileDecorationProvider: (p) => (provider = p, disp),
    registerWebviewViewProvider: () => disp, // added in 0.9.0: the typing-speed dial
    createTextEditorDecorationType: (o) => { const look = { o, dispose() {} }; looks.push(look); return look; },
    onDidChangeVisibleTextEditors: () => disp, visibleTextEditors: [],
    onDidChangeActiveTextEditor: () => disp, // added in 0.5.0, for the editor menu
    showInformationMessage: async (m) => { infos.push(m); }, showErrorMessage: async (m) => { errors.push(m); },
    showWarningMessage: async (m) => { warned.push(m); return 'Discard'; }, setStatusBarMessage: () => disp,
    showInputBox: async () => 'rename this', showTextDocument: async () => {},
  },
  commands: { registerCommand: () => disp, executeCommand: async (...a) => { executed.push(a); } },
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI: () => git } }) },
};
let fireGit = null;
const repo = {
  rootUri: Uri.file('/r'),
  state: { workingTreeChanges: [], indexChanges: [{ uri: Uri.file('/r/done.js'), status: 0 }], untrackedChanges: [], onDidChange: (f) => (fireGit = f, disp) },
  checkIgnore: async (ps) => new Set(ps.filter((p) => p.endsWith('.json'))),
};
const git = { repositories: [repo], onDidOpenRepository: () => disp, onDidCloseRepository: () => disp,
  toGitUri: (u, ref) => ({ scheme: 'git', fsPath: u.fsPath, ref }) };
const fakeCp = { execFile: (bin, args, opts, cb) => { gitCalls.push(args); recordGitCall(args, opts); const no = noHead && args.includes('rev-parse'); cb(no ? new Error('no HEAD') : null, args.includes('diff') ? diffOutput : '', no ? 'fatal: no HEAD' : ''); } };
const orig = Module._load; Module._load = function (r, ...a) { return r === 'vscode' ? vscode : r === 'child_process' ? fakeCp : orig.call(this, r, ...a); };
const ext = require('../extension.js'); const T = ext._test;
let t = 1000000; T.st.now = () => t;
const tick = () => new Promise((r) => setTimeout(r, 5));
const view = (p) => T.st.view.get(p) || '-';
const ok = (name, cond) => { console.log((cond ? 'PASS ' : 'FAIL ') + name); if (!cond) process.exitCode = 1; };
// ---- Block tests, added in 0.5.0 ------------------------------------------------------------
// Added 2026-10-14 12:55 CDT (17:55 UTC).
// The scenarios below run inside the main test, at the point where /r/done.js is a 👀 file.
// Each one sets up what git reports (given), runs one action (when), then checks what the
// extension asked git to do (then). Written to "Software Engineering at Google", chapter 12
// (https://abseil.io/resources/swe-book/html/ch12.html): each check is named for the one
// behaviour it proves, expected values are written out rather than computed, and a scenario
// holds everything needed to understand it.

/** git's comparison of /r/done.js with its last commit: lines 3-4 added, old line 8 removed. */
const TWO_BLOCKS_DIFF = [
  'diff --git a/done.js b/done.js',
  'index 1111111..2222222 100644',
  '--- a/done.js',
  '+++ b/done.js',
  '@@ -2,0 +3,2 @@',
  '+x',
  '+y',
  '@@ -8 +9,0 @@',
  '-z',
  '',
].join('\n');

/** The lines of TWO_BLOCKS_DIFF before its first block, as a patch must start. */
const DIFF_HEADER =
  'diff --git a/done.js b/done.js\nindex 1111111..2222222 100644\n--- a/done.js\n+++ b/done.js\n';

/** Each block is named by its "@@" line. */
const ADDED_BLOCK = '@@ -2,0 +3,2 @@';
const REMOVED_BLOCK = '@@ -8 +9,0 @@';

/** The added block as it appears in a patch: its "@@" line, then its lines. */
const ADDED_BLOCK_TEXT = '@@ -2,0 +3,2 @@\n+x\n+y\n';

const DONE_FILE = Uri.file('/r/done.js');

/**
 * Records, for one git command the extension runs, which staging list it used and the text of
 * any patch it applied. Called by the simulated git, after it records the arguments.
 * @param {string[]} args the command's arguments
 * @param {object} [options] what the extension passed with it; options.env may name a list
 */
function recordGitCall(args, options) {
  const environment = (options && options.env) || {};
  gitIndexFiles.push(environment.GIT_INDEX_FILE || null);
  if (args.includes('apply')) {
    const patchFile = args[args.length - 1];
    appliedPatches.push(require('fs').readFileSync(patchFile, 'utf8'));
  }
}

/** Forgets the git commands recorded so far, so a scenario sees only its own. */
function clearGitRecord() {
  gitCalls.length = 0;
  gitIndexFiles.length = 0;
  appliedPatches.length = 0;
}

/**
 * Lists the lines VS Code would draw above one code line, each as its title followed by its
 * command in brackets, for example "✅ Approve [liveEdit.approveBlocks]".
 * @param {object[]} lenses what the extension's CodeLens provider returned
 * @param {number} line the code line, counted from 0
 * @returns {string[]}
 */
function describeLenses(lenses, line) {
  const onThisLine = lenses.filter((lens) => lens.range.a === line);
  return onThisLine.map((lens) => {
    const commandId = lens.command.command;
    return commandId ? `${lens.command.title} [${commandId}]` : lens.command.title;
  });
}

/** Whether two lists hold the same items in the same order. */
function sameList(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/**
 * Names the blocks of TWO_BLOCKS_DIFF that some selected lines touch.
 * @param {number[][]} ranges [first, last] line numbers, counted from 1
 * @returns {string[]}
 */
function blocksTouchedBy(ranges) {
  const blocks = T.parseHunks(TWO_BLOCKS_DIFF).hunks;
  return T.blocksTouched(blocks, ranges).map((block) => block.id);
}

/** git's comparison is split into a header and whole blocks, so a patch can be rebuilt. */
function checkBlocksAreReadWhole() {
  // When: git's comparison of the file is split into blocks.
  const reading = T.parseHunks(TWO_BLOCKS_DIFF);
  const [addedBlock, removedBlock] = reading.hunks;

  // Then: the header and each block are kept exactly as git printed them.
  ok('0.5.0 blocks: the header is kept, for rebuilding a patch', reading.header === DIFF_HEADER);
  ok('0.5.0 blocks: the file has two blocks', reading.hunks.length === 2);
  ok('0.5.0 blocks: a block is named by its "@@" line', addedBlock.id === ADDED_BLOCK);
  ok('0.5.0 blocks: a block keeps its own lines', addedBlock.text === ADDED_BLOCK_TEXT);
  ok('0.5.0 blocks: the removal took out 1 line', removedBlock.oldCount === 1);
  ok('0.5.0 blocks: the removal leaves no lines in the file', removedBlock.newCount === 0);
}

/** A selection picks every block its lines touch, and nothing else. */
function checkSelectionsPickBlocks() {
  // The added block covers lines 3-4; the removal covers lines 9-10, either side of the gap.
  ok('0.5.0 selection: a line inside a block picks that block',
    sameList(blocksTouchedBy([[4, 4]]), [ADDED_BLOCK]));
  ok('0.5.0 selection: a line beside a removal picks the removal',
    sameList(blocksTouchedBy([[10, 10]]), [REMOVED_BLOCK]));
  ok('0.5.0 selection: lines between blocks pick nothing',
    sameList(blocksTouchedBy([[6, 7]]), []));
  ok('0.5.0 selection: the whole file picks both blocks',
    sameList(blocksTouchedBy([[1, 30]]), [ADDED_BLOCK, REMOVED_BLOCK]));
}

/** ✅ on one block commits that block alone, through a temporary staging list. */
async function checkApprovingOneBlock() {
  // Given: git reports the two blocks.
  diffOutput = TWO_BLOCKS_DIFF;
  clearGitRecord();

  // When: you approve the added block.
  await T.approveBlocks(DONE_FILE, [ADDED_BLOCK]);

  // Then: a temporary list starts from the last commit, takes the block, and is committed.
  const readTreeAt = gitCalls.findIndex((args) => args.includes('read-tree'));
  const commitAt = gitCalls.findIndex((args) => args.includes('commit'));
  const readTree = gitCalls[readTreeAt] || [];
  const commit = gitCalls[commitAt] || [];
  ok('0.5.0 approve one block: the temporary list starts from the last commit',
    readTree.includes('HEAD'));
  ok('0.5.0 approve one block: read-tree fills the temporary list, not the real one',
    Boolean(gitIndexFiles[readTreeAt]));
  ok('0.5.0 approve one block: the patch holds just that block',
    appliedPatches[0] === DIFF_HEADER + ADDED_BLOCK_TEXT);
  ok('0.5.0 approve one block: the commit is made from the temporary list',
    Boolean(gitIndexFiles[commitAt]));
  ok('0.5.0 approve one block: the commit names the file and its lines',
    commit.includes('Approved in VS Code: done.js (lines 3-4)'));
  ok('0.5.0 approve one block: the commit names no files, so only the list is committed',
    !commit.includes('--'));
}

/** ✅ on every block is the same as Approve on the file. */
async function checkApprovingEveryBlock() {
  // Given: git reports the two blocks.
  diffOutput = TWO_BLOCKS_DIFF;
  clearGitRecord();

  // When: you approve both blocks.
  await T.approveBlocks(DONE_FILE, [ADDED_BLOCK, REMOVED_BLOCK]);

  // Then: the file is committed by name, from the real staging list.
  const commit = gitCalls.find((args) => args.includes('commit')) || [];
  ok('0.5.0 approve every block: the file is committed by name, as Approve does',
    sameList(commit.slice(-2), ['--', 'done.js']));
  ok('0.5.0 approve every block: no temporary list is used',
    gitIndexFiles.every((indexFile) => indexFile === null));
}

/** A block that changed since its BEGIN line was drawn is not approved. */
async function checkStaleBlockIsRefused() {
  // Given: git reports the two blocks, and no message has been shown yet.
  diffOutput = TWO_BLOCKS_DIFF;
  infos.length = 0;
  clearGitRecord();

  // When: the button of a block git no longer reports is clicked.
  await T.approveBlocks(DONE_FILE, ['@@ -5 +5 @@']);

  // Then: you are told why, and nothing is committed.
  const committed = gitCalls.some((args) => args.includes('commit'));
  ok('0.5.0 stale block: one message is shown', infos.length === 1);
  ok('0.5.0 stale block: it says the block changed', String(infos[0]).includes('changed since'));
  ok('0.5.0 stale block: nothing is committed', !committed);
}

/** ↩️ on one block puts that block back and keeps the rest waiting. */
async function checkDiscardingOneBlock() {
  // Given: git reports the two blocks, and no question has been asked yet.
  diffOutput = TWO_BLOCKS_DIFF;
  warned.length = 0;
  clearGitRecord();

  // When: you discard the removal (the simulated VS Code answers "Discard").
  await T.discardBlocks(DONE_FILE, [REMOVED_BLOCK]);

  // Then: you were asked, the whole file went to the stash, and the kept block came back.
  const stashAt = gitCalls.findIndex((args) => args.includes('stash'));
  const putBackAt = gitCalls.findIndex((args) => args.includes('--index'));
  const stash = gitCalls[stashAt] || [];
  ok('0.5.0 discard one block: you are asked first', warned.length === 1);
  ok('0.5.0 discard one block: the stash is named after what was discarded',
    stash.includes('Discarded in VS Code: done.js (removal after line 9)'));
  ok('0.5.0 discard one block: the whole file goes to the stash',
    sameList(stash.slice(-2), ['--', 'done.js']));
  ok('0.5.0 discard one block: the kept block is put back after that', putBackAt > stashAt);
  ok('0.5.0 discard one block: the patch put back holds the kept block',
    appliedPatches[0] === DIFF_HEADER + ADDED_BLOCK_TEXT);
}

/** 📝 on a block saves a note naming the file and the block's lines. */
async function checkAskingAboutABlock() {
  // Given: git reports the two blocks, and the note inbox is empty.
  diffOutput = TWO_BLOCKS_DIFF;
  require('fs').writeFileSync(INBOX_FILE, '');

  // When: you ask about the added block (the simulated VS Code types "rename this").
  await T.askAboutBlocks(DONE_FILE, [ADDED_BLOCK]);

  // Then: the newest note names the file, the block's lines, and what you typed.
  const inboxLines = require('fs').readFileSync(INBOX_FILE, 'utf8').trim().split('\n');
  const note = JSON.parse(inboxLines[inboxLines.length - 1]);
  ok('0.5.0 ask about a block: the note names the file', sameList(note.files, ['/r/done.js']));
  ok('0.5.0 ask about a block: the note names the lines', sameList(note.lines, [[3, 4]]));
  ok('0.5.0 ask about a block: the note holds what you typed', note.note === 'rename this');
}

/**
 * Option+click on a line, then the editor menu's Approve the selected lines…, approves the
 * block that holds the line (since 0.7.0 after a question, which the simulated VS Code answers
 * with Approve).
 * @param {object} reviewDocument the simulated open 👀 file
 */
async function checkApprovingASelection(reviewDocument) {
  // Given: git reports the two blocks, and the cursor is on line 4 (3, counted from 0).
  diffOutput = TWO_BLOCKS_DIFF;
  const cursorOnLine4 = { start: { line: 3, character: 2 }, end: { line: 3, character: 2 } };
  vscode.window.activeTextEditor = { document: reviewDocument, selections: [cursorOnLine4] };
  clearGitRecord();

  // When: you choose Approve the selected lines….
  await T.approveSelection();

  // Then: the added block, which holds line 4, is committed through a temporary list.
  const commitAt = gitCalls.findIndex((args) => args.includes('commit'));
  const commit = gitCalls[commitAt] || [];
  ok('0.5.0 approve a selection: the block holding the cursor is committed',
    commit.includes('Approved in VS Code: done.js (lines 3-4)'));
  ok('0.5.0 approve a selection: through a temporary list', Boolean(gitIndexFiles[commitAt]));
  vscode.window.activeTextEditor = undefined;
}

// ---- Typing into an editor, added in 0.6.0 -----------------------------------------------------
// Added 2026-10-14 13:50 CDT (18:50 UTC).
// typing.js types Claude's changes into editors, and tells extension.js when it starts and when it
// finishes (onEditorTypingStart, onEditorTypingFinish). These scenarios check extension.js's side:
// the 💬 icon, the status bar and the highlighted lines. test/typing-test.js checks the typing.

const EDITOR_FILE = '/r/editor.js';

/** A document shown in an editor with unsaved changes, as while typing.js types into it. */
function unsavedDocument(filePath) {
  return {
    uri: Uri.file(filePath),
    isDirty: true,
    lineCount: 20,
    lineAt: () => ({ range: { end: { character: 9 } } }),
  };
}

/** While Claude types into an editor, the file shows 💬 and the status bar names it. */
function checkEditorTypingShowsTyping() {
  // When: typing.js starts typing into a file git lists as unchanged.
  T.onEditorTypingStart(EDITOR_FILE);
  T.recompute();

  // Then: the file and its folder show 💬, and the status bar spins with the file's name.
  ok('0.6.0 editor typing: the file shows 💬', view(EDITOR_FILE) === 'typing');
  ok('0.6.0 editor typing: so does its folder', view('/r') === 'typing');
  ok('0.6.0 editor typing: the status bar names the file',
    bar.text === '$(loading~spin) Claude is typing: proj/editor.js');
}

/** The lines Claude types into an editor are highlighted, though the editor has unsaved changes. */
function checkEditorTypingHighlightsLines() {
  // Given: Claude is typing into EDITOR_FILE, which an editor shows.
  const document = unsavedDocument(EDITOR_FILE);
  const editor = { document, setDecorations: () => {}, revealRange: () => {} };
  vscode.window.visibleTextEditors = [editor];

  // When: a line and a half arrive at line 5.
  const change = { range: { start: { line: 5 } }, text: 'ab\ncd' };
  T.onDocChange({ document, contentChanges: [change] });

  // Then: lines 5 and 6 are marked, and line 6, the newest, carries the tag.
  const marked = T.marks.get(document.uri.toString());
  ok('0.6.0 editor typing: the typed lines are highlighted',
    marked && sameList([...marked.lines], [5, 6]));
  ok('0.6.0 editor typing: the newest line carries the tag', marked && marked.last === 6);
}

/** Meanwhile, your own typing in another file with unsaved changes is still not highlighted. */
function checkYourTypingStaysUnmarked() {
  // Given: Claude is typing into EDITOR_FILE, and you type in another file.
  const document = unsavedDocument('/r/yours.js');

  // When: your change arrives.
  const change = { range: { start: { line: 2 } }, text: 'x' };
  T.onDocChange({ document, contentChanges: [change] });

  // Then: nothing in your file is marked.
  ok('0.6.0 editor typing: your typing in another file is not highlighted',
    !T.marks.has('file:///r/yours.js'));
}

/** After the save, the file keeps 💬 for the typing window, then shows started (⏳). */
function checkEditorTypingFinishes() {
  // Given: Claude's change was typed and saved, and git now lists the file as changed.
  T.onEditorTypingFinish(EDITOR_FILE, { result: 'typed' });
  repo.state.workingTreeChanges.push({ uri: Uri.file(EDITOR_FILE), status: 5 });
  fireGit();
  T.recompute();
  ok('0.6.0 editor typing: just after the save, the file still shows 💬',
    view(EDITOR_FILE) === 'typing');

  // When: the typing window (4 s) passes.
  t += 5000;
  T.recompute();

  // Then: the file shows started.
  ok('0.6.0 editor typing: after the typing window, it shows started (⏳)',
    view(EDITOR_FILE) === 'progress');
}

/** A change whose typing stopped loses its 💬 at once, because nothing was saved. */
function checkStoppedEditorTyping() {
  // Given: Claude is typing into /r/stops.js.
  T.onEditorTypingStart('/r/stops.js');
  T.recompute();

  // When: the typing stops.
  T.onEditorTypingFinish('/r/stops.js', { result: 'stopped' });
  T.recompute();

  // Then: the file shows no icon, since git lists no change to it.
  ok('0.6.0 editor typing: a stopped change shows no icon', view('/r/stops.js') === '-');
}

// ---- Naming what Approve takes, added in 0.7.0 ------------------------------------------------
// Added 2026-10-14 14:16 CDT (19:16 UTC).
// Each ✅ button names its block's lines (checked above, with the BEGIN line). The editor menu's
// Approve the selected lines… names them in a question first, because VS Code gives a menu entry
// fixed words, and Approve ALL changes… warns before it takes whole files.
//
// The simulated VS Code answers the two new questions here: with their first button, so the older
// checks run as before, or as `dialogAnswer` says. Each new question is recorded in `dialogs`;
// `infos` and `warned` still see only the messages they saw before 0.7.0.

const NEW_QUESTION_BUTTONS = ['Approve', 'Approve ALL changes'];
const dialogs = [];
let dialogAnswer = null; // null: choose the first button; '': close the question unanswered

/**
 * Wraps a simulated message function, so that it answers and records the new questions and
 * passes every other message on unchanged.
 * @param {function} showMessage the simulated showInformationMessage or showWarningMessage
 * @returns {function}
 */
function answeringNewQuestions(showMessage) {
  return async (message, ...items) => {
    const buttons = items.filter((item) => typeof item === 'string');
    if (!buttons.some((button) => NEW_QUESTION_BUTTONS.includes(button))) {
      return showMessage(message, ...items);
    }
    const options = items.find((item) => item && typeof item === 'object') || {};
    dialogs.push({ message, detail: options.detail, modal: options.modal === true, buttons });
    if (dialogAnswer === null) {
      return buttons[0];
    }
    return dialogAnswer || undefined;
  };
}
const { showInformationMessage, showWarningMessage } = vscode.window;
vscode.window.showInformationMessage = answeringNewQuestions(showInformationMessage);
vscode.window.showWarningMessage = answeringNewQuestions(showWarningMessage);

/**
 * git's comparison of /r/done.js with its last commit: four blocks, at lines 1-5, 9-10, 14 and 19
 * of the file as it is now, the lines of the operator's own example.
 */
const FOUR_BLOCKS_DIFF = [
  'diff --git a/done.js b/done.js',
  'index 1111111..3333333 100644',
  '--- a/done.js',
  '+++ b/done.js',
  '@@ -0,0 +1,5 @@',
  '+a',
  '+b',
  '+c',
  '+d',
  '+e',
  '@@ -3,0 +9,2 @@',
  '+f',
  '+g',
  '@@ -7 +14 @@',
  '-old line 7',
  '+line 14',
  '@@ -12 +19 @@',
  '-old line 12',
  '+line 19',
  '',
].join('\n');

/**
 * An editor showing /r/done.js with one selection, from line `first` to line `last`.
 * @param {number} first counted from 1
 * @param {number} last counted from 1
 */
function editorSelecting(first, last) {
  const start = { line: first - 1, character: 0 };
  const end = { line: last - 1, character: 1 };
  return { document: { uri: DONE_FILE }, selections: [{ start, end }] };
}

/** Approve the selected lines… names the lines as the operator asked: "lines 1-5, 9-10, 14, 19". */
async function checkSelectionQuestionNamesTheLines() {
  // Given: /r/done.js is waiting, git reports four blocks, all inside a selection of lines 1-19,
  // and the question will be closed unanswered.
  repo.state.indexChanges.push({ uri: DONE_FILE, status: 0 });
  fireGit();
  T.recompute();
  diffOutput = FOUR_BLOCKS_DIFF;
  vscode.window.activeTextEditor = editorSelecting(1, 19);
  dialogAnswer = '';
  dialogs.length = 0;
  clearGitRecord();

  // When: you choose Approve the selected lines….
  await T.approveSelection();

  // Then: one question names every line, with no note, since every block is selected whole;
  // and without an answer nothing is committed.
  ok('0.7.0 selection: the question names the lines, runs joined by a dash', sameList(dialogs, [{
    message: 'Approve lines 1-5, 9-10, 14, 19 in done.js?',
    modal: true,
    buttons: ['Approve'],
  }]));
  ok('0.7.0 selection: closing the question commits nothing',
    !gitCalls.some((args) => args.includes('commit')));

  // Clean up: /r/done.js is no longer waiting.
  const others = repo.state.indexChanges.filter((change) => change.uri.fsPath !== '/r/done.js');
  repo.state.indexChanges = others;
  fireGit();
  T.recompute();
  vscode.window.activeTextEditor = undefined;
  dialogAnswer = null;
}

/** When a selection covers a block only in part, the question says the whole block is taken. */
async function checkSelectionQuestionSaysBlocksAreWhole() {
  // Given: the blocks of TWO_BLOCKS_DIFF, and only line 4 of the block at lines 3-4 selected.
  diffOutput = TWO_BLOCKS_DIFF;
  vscode.window.activeTextEditor = editorSelecting(4, 4);
  dialogAnswer = '';
  dialogs.length = 0;

  // When: you choose Approve the selected lines….
  await T.approveSelection();

  // Then: the question names lines 3-4, and says why line 3 is included.
  ok('0.7.0 selection: a block is named whole, with the reason', sameList(dialogs, [{
    message: 'Approve lines 3-4 in done.js?',
    detail: 'Approval takes each block whole, so this includes lines you did not select.',
    modal: true,
    buttons: ['Approve'],
  }]));
  vscode.window.activeTextEditor = undefined;
  dialogAnswer = null;
}

/** Approve ALL changes… on a file warns first, and commits only once you choose it. */
async function checkApproveAllWarnsFirst() {
  // Given: /r/seven.js is waiting for your OK, and the warning will be closed unanswered.
  repo.state.indexChanges.push({ uri: Uri.file('/r/seven.js'), status: 0 });
  fireGit();
  T.recompute();
  dialogAnswer = '';
  dialogs.length = 0;
  clearGitRecord();

  // When: you choose Approve ALL changes… on the file.
  await T.approve(Uri.file('/r/seven.js'), undefined);

  // Then: the warning names the file and what it takes, and nothing is committed.
  ok('0.7.0 approve all: the warning names the file and what it takes', sameList(dialogs, [{
    message: 'Approve ALL changes in seven.js?',
    detail: 'This approves every change in it, whether or not you have reviewed each line. ' +
      'To approve only some lines, use ✅ above a block, or select the lines and right-click.',
    modal: true,
    buttons: ['Approve ALL changes'],
  }]));
  ok('0.7.0 approve all: closing the warning commits nothing',
    !gitCalls.some((args) => args.includes('commit')));

  // When: you choose it again, and this time pick Approve ALL changes.
  dialogAnswer = null;
  clearGitRecord();
  await T.approve(Uri.file('/r/seven.js'), undefined);

  // Then: the file is committed.
  const commit = gitCalls.find((args) => args.includes('commit')) || [];
  ok('0.7.0 approve all: choosing it commits the file',
    commit.slice(-2).join(' ') === '-- seven.js');
}

/** Approving every block of a file at once commits it without the ALL-changes warning. */
async function checkEveryBlockSkipsTheWarning() {
  // Given: /r/seven.js is still waiting, and git reports its two blocks.
  diffOutput = TWO_BLOCKS_DIFF;
  dialogs.length = 0;
  clearGitRecord();

  // When: both blocks are approved at once, as a selection that covers both does.
  await T.approveBlocks(Uri.file('/r/seven.js'), [ADDED_BLOCK, REMOVED_BLOCK]);

  // Then: no warning, and the file is committed.
  const commit = gitCalls.find((args) => args.includes('commit')) || [];
  ok('0.7.0 every block: no warning about unreviewed lines', dialogs.length === 0);
  ok('0.7.0 every block: the file is committed', commit.slice(-2).join(' ') === '-- seven.js');

  // Clean up: /r/seven.js is no longer waiting.
  const others = repo.state.indexChanges.filter((change) => change.uri.fsPath !== '/r/seven.js');
  repo.state.indexChanges = others;
  fireGit();
  T.recompute();
}

// ---- The 💡 menu at a selection, added in 0.8.0 ------------------------------------------------
// Added 2026-10-14 15:20 CDT (20:20 UTC).
// A right-click entry's words are fixed, so the 💡 menu names the lines instead. These run while
// /r/done.js is a 👀 file whose blocks git reported: lines 3-4 added, and a removal after line 9.

/** A selection from line `first` to line `last`, counted from 1, as VS Code gives one. */
function selectionOf(first, last) {
  const start = { line: first - 1, character: 0 };
  const end = { line: last - 1, character: 1 };
  return { start, end, isEmpty: false };
}

/** A selection over both blocks offers three entries, each naming the lines. */
function checkLightbulbNamesTheLines(reviewDocument) {
  // Given: lines 1-10 selected in the editor that shows the 👀 file.
  const selection = selectionOf(1, 10);
  vscode.window.activeTextEditor = { document: reviewDocument, selections: [selection] };

  // When: VS Code asks for the 💡 menu's entries.
  const actions = actionProvider.provideCodeActions(reviewDocument, selection);

  // Then: approve, discard and ask, each naming the lines and acting on both blocks.
  ok('0.8.0 💡 menu: three entries, each naming the lines', sameList(actions.map((a) => a.title), [
    '✅ Approve lines 3-4; removal after line 9',
    '↩️ Discard lines 3-4; removal after line 9',
    '📝 Ask Claude about lines 3-4; removal after line 9',
  ]));
  ok('0.8.0 💡 menu: Approve approves both blocks', sameList(actions[0].command, {
    title: '✅ Approve lines 3-4; removal after line 9',
    command: 'liveEdit.approveBlocks',
    arguments: [reviewDocument.uri, [ADDED_BLOCK, REMOVED_BLOCK]],
  }));
  ok('0.8.0 💡 menu: the entries are of the registered kind',
    actions[0].kind.value === 'refactor.liveEdit');
  vscode.window.activeTextEditor = undefined;
}

/** A selection inside one block names that whole block, since approval takes blocks whole. */
function checkLightbulbNamesWholeBlocks(reviewDocument) {
  // Given: only line 4 selected, the second line of the block at lines 3-4.
  const selection = selectionOf(4, 4);
  vscode.window.activeTextEditor = { document: reviewDocument, selections: [selection] };

  // When: VS Code asks for the 💡 menu's entries.
  const actions = actionProvider.provideCodeActions(reviewDocument, selection);

  // Then: Approve names lines 3-4.
  ok('0.8.0 💡 menu: part of a block names the whole block',
    actions.length === 3 && actions[0].title === '✅ Approve lines 3-4');
  vscode.window.activeTextEditor = undefined;
}

/** A bare cursor, with nothing selected, adds nothing to the 💡 menu. */
function checkLightbulbNeedsASelection(reviewDocument) {
  // Given: the cursor on line 3, inside the added block, with nothing selected.
  const onLine3 = { line: 2, character: 0 };
  const cursor = { start: onLine3, end: onLine3, isEmpty: true };
  vscode.window.activeTextEditor = { document: reviewDocument, selections: [cursor] };

  // When: VS Code asks for the 💡 menu's entries.
  const actions = actionProvider.provideCodeActions(reviewDocument, cursor);

  // Then: none.
  ok('0.8.0 💡 menu: nothing for a bare cursor', sameList(actions, []));
  vscode.window.activeTextEditor = undefined;
}

/** A selection that touches no waiting block adds nothing to the 💡 menu. */
function checkLightbulbIgnoresOtherLines(reviewDocument) {
  // Given: lines 15-18 selected, away from both blocks.
  const selection = selectionOf(15, 18);
  vscode.window.activeTextEditor = { document: reviewDocument, selections: [selection] };

  // When: VS Code asks for the 💡 menu's entries.
  const actions = actionProvider.provideCodeActions(reviewDocument, selection);

  // Then: none.
  ok('0.8.0 💡 menu: nothing for lines that are not waiting', sameList(actions, []));
  vscode.window.activeTextEditor = undefined;
}

(async () => {
  await ext.activate({ subscriptions: [] });
  ok('staged file shows waiting (👀), its folder too', view('/r/done.js') === 'review' && view('/r') === 'review' && provider.provideFileDecoration(Uri.file('/r/done.js')).badge === '👀');
  ok('status bar counts it', bar.visible && bar.text === '👀 1 waiting for your OK');
  watcher.change(Uri.file('/r/a.js')); await tick(); T.recompute();
  ok('new write before git refresh shows typing (💬) on file and folder', view('/r/a.js') === 'typing' && view('/r') === 'typing');
  ok('status bar spins with the file name', bar.text === '$(loading~spin) Claude is typing: proj/a.js');
  const b1 = provider.provideFileDecoration(Uri.file('/r/a.js')).badge; T.blinkTick(); const b2 = provider.provideFileDecoration(Uri.file('/r/a.js')).badge; T.blinkTick();
  ok('typing icon blinks (💬 then hidden)', b1 === '💬' && b2 === undefined);
  repo.state.workingTreeChanges = [{ uri: Uri.file('/r/a.js'), status: 5 }]; fireGit(); T.recompute();
  ok('still typing after git sees the change', view('/r/a.js') === 'typing');
  t += 500; repo.state.workingTreeChanges.push({ uri: Uri.file('/r/sub/b.js'), status: 7 }); watcher.change(Uri.file('/r/sub/b.js')); fireGit(); T.recompute();
  ok('only the newest write is typing; the earlier one drops to started (⏳)', view('/r/sub/b.js') === 'typing' && view('/r/a.js') === 'progress' && view('/r/sub') === 'typing');
  t += 5000; T.recompute();
  ok('after the typing window both read started', view('/r/sub/b.js') === 'progress' && view('/r/a.js') === 'progress' && view('/r') === 'progress');
  ok('status bar then counts started and waiting', bar.text === '⏳ 2 started  👀 1 waiting for your OK');
  ok('typing blink timer stopped', T.st.blinkTimer === null);
  T.st.userSave.set('/r/a.js', t); watcher.change(Uri.file('/r/a.js')); T.recompute();
  ok('a save made in the editor is not shown as Claude typing', view('/r/a.js') === 'progress' && T.st.typingPath === null);
  t += 3000; watcher.change(Uri.file('/r/data.json')); await tick(); T.recompute();
  ok('a write to a git-ignored file shows nothing', view('/r/data.json') === '-' && T.st.typingPath === null);
  watcher.change(Uri.file('/elsewhere/notes.md')); await tick(); T.recompute();
  ok('a write outside any repository shows nothing', view('/elsewhere/notes.md') === '-');
  watcher.change(Uri.file('/r/.git/index')); T.recompute();
  ok('git internals are ignored', view('/r/.git/index') === '-');
  repo.state.workingTreeChanges.push({ uri: Uri.file('/r/old.js'), status: 6 }); fireGit(); T.recompute();
  ok('a deleted file shows 🗑️', view('/r/old.js') === 'deleted' && provider.provideFileDecoration(Uri.file('/r/old.js')).badge === '🗑️');
  repo.state.workingTreeChanges = repo.state.workingTreeChanges.filter((c) => c.uri.fsPath !== '/r/a.js'); repo.state.indexChanges.push({ uri: Uri.file('/r/a.js'), status: 0 }); fireGit(); T.recompute();
  ok('staging a finished file turns it to waiting (👀)', view('/r/a.js') === 'review');
  const doc = { uri: Uri.file('/r/a.js'), isDirty: false, lineCount: 20, lineAt: () => ({ range: { end: { character: 9 } } }) };
  const ed = { document: doc, setDecorations: (ty, rs) => decoCalls.push(rs.length), revealRange: () => {} };
  vscode.window.visibleTextEditors = [ed];
  T.onDocChange({ document: doc, contentChanges: [{ range: { start: { line: 3 } }, text: 'abc\ndef' }] });
  const m = T.marks.get(doc.uri.toString());
  ok('disk change in an open file highlights its lines and tags the newest', m && [...m.lines].join(',') === '3,4' && m.last === 4 && decoCalls.length === 2);
  T.onDocChange({ document: { ...doc, uri: Uri.file('/r/z.js'), isDirty: true }, contentChanges: [{ range: { start: { line: 1 } }, text: 'x' }] });
  ok('the operator typing in the editor is not highlighted', !T.marks.has('file:///r/z.js'));
  T.updateContext();
  const key = (k) => (executed.filter((a) => a[0] === 'setContext' && a[1] === k).pop() || [])[2] || [];
  ok('menu: waiting paths hold the staged file and its folder', key('liveEdit.waitingPaths').includes('/r/a.js') && key('liveEdit.waitingPaths').includes('/r'));
  ok('menu: a file still being worked on is not offered for approval', !key('liveEdit.waitingPaths').includes('/r/sub/b.js') && key('liveEdit.changedPaths').includes('/r/sub/b.js'));
  gitCalls.length = 0; await T.approve(Uri.file('/r'), undefined);
  const commit = gitCalls.find((a) => a.includes('commit'));
  ok('approve on a folder commits only its waiting files', !!commit && commit.slice(commit.indexOf('--') + 1).sort().join(',') === 'a.js,done.js,old.js');
  gitCalls.length = 0; await T.discard(Uri.file('/r/done.js'), undefined);
  const stash = gitCalls.find((a) => a.includes('stash'));
  ok('discard asks first, then stashes just that file', warned.length === 1 && !!stash && stash.slice(-2).join(' ') === '-- done.js');
  gitCalls.length = 0; noHead = true; await T.discard(Uri.file('/r/done.js'), undefined);
  ok('discard refuses in a project with no approved version', !gitCalls.some((a) => a.includes('stash')));
  noHead = false; await T.requestChange(Uri.file('/r/sub/b.js'), undefined);
  const note = JSON.parse(require('fs').readFileSync(INBOX_FILE, 'utf8').trim().split('\n').pop());
  ok('ask for a change saves the note with its file', note.note === 'rename this' && note.files[0] === '/r/sub/b.js' && T.st.notes === 1);
  ok('the status bar counts the unread note', bar.text.includes('📝 1 note for Claude'));
  await T.showChanges(Uri.file('/r/a.js'));
  const diff = executed.find((a) => a[0] === 'vscode.diff');
  ok('show what changed opens last approved vs now', !!diff && diff[1].ref === 'HEAD' && diff[2].fsPath === '/r/a.js');
  // authorship: the approver is always the committer; the author comes from the typing helper's ledger
  require('fs').writeFileSync(WRITES_FILE, [{ at: 2e9, file: '/r/a.js', md5: 'h-a', op: 'replace' },
    { at: 2e9, file: '/r/done.js', md5: 'h-done-old', op: 'replace' }].map((x) => JSON.stringify(x)).join('\n') + '\n');
  T.io.hash = (p) => ({ '/r/a.js': 'h-a', '/r/done.js': 'h-done-new' }[p] || 'deleted');
  gitCalls.length = 0; await T.approve(Uri.file('/r'), undefined);
  const commits = gitCalls.filter((a) => a.includes('commit'));
  const of = (f) => commits.find((a) => a.slice(a.indexOf('--') + 1).includes(f)) || [];
  ok('every menu commit names the approver as committer', commits.length === 3 && commits.every((a) => a.includes('user.name=Test Approver') && a.includes('user.email=approver@test.invalid')));
  ok('a file exactly as Claude wrote it is authored by Claude', of('a.js').includes('--author=Claude (Home Network session) <>'));
  ok('a file changed after Claude wrote it is yours, with Claude as co-author', !of('done.js').some((x) => x.startsWith('--author')) && of('done.js').some((x) => x.includes('Co-authored-by: Claude (Home Network session) <>')));
  ok('a file Claude never wrote is yours alone', of('old.js').length > 0 && !of('old.js').some((x) => x.startsWith('--author') || x.includes('Co-authored-by')));
  conf.approverName = ''; gitCalls.length = 0; errors.length = 0; await T.approve(Uri.file('/r'), undefined);
  ok('approve refuses until your name is set', !gitCalls.some((a) => a.includes('commit')) && errors.length === 1);
  conf.approverName = 'Test Approver'; require('fs').unlinkSync(WRITES_FILE);
  // 0.4.0: the lines of a 👀 file that differ from its last approved version are tinted and tagged
  const parsed = T.parseChangedLines('@@ -3,0 +4,2 @@\n+a\n+b\n@@ -10,2 +12,0 @@\n-c\n-d\n@@ -20 +21 @@\n-e\n+f\n@@ -1,2 +0,0 @@\n-g\n-h\n');
  ok('review tint: git block headings become changed lines, block starts and removals', parsed.changed.join(',') === '3,4,20' && parsed.blockStarts.join(',') === '3,20' && JSON.stringify(parsed.removals) === '[{"line":11,"count":2,"above":false},{"line":0,"count":2,"above":true}]');
  const lookWith = (test) => looks.find((l) => test(l.o));
  const tintLook = lookWith((o) => o.backgroundColor && o.backgroundColor.id === 'liveEdit.reviewLineBackground');
  // 0.5.0: a removal is marked in the scroll bar only; its words are on the line drawn above it.
  const isRemovalMark = (o) =>
    !o.after && o.overviewRulerColor && o.overviewRulerColor.id === 'liveEdit.deletedForeground';
  const cutLook = lookWith(isRemovalMark);
  const drawn = [];
  const reviewDoc = { uri: Uri.file('/r/done.js'), isDirty: false, lineCount: 20, lineAt: () => ({ range: { end: { character: 9 } } }) };
  const reviewEd = { document: reviewDoc, setDecorations: (look, ranges) => drawn.push({ look, ranges }), revealRange: () => {} };
  vscode.window.visibleTextEditors = [reviewEd]; diffOutput = '@@ -2,0 +3,2 @@\n+x\n+y\n@@ -8 +9,0 @@\n-z\n'; gitCalls.length = 0;
  T.recompute(); await tick();
  const lastDrawn = (look) => (drawn.filter((d) => d.look === look).pop() || {}).ranges || null;
  const diffCall = gitCalls.find((a) => a.includes('diff')) || [];
  ok('review tint: an open 👀 file is compared with its last approved version', diffCall.includes('--cached') && diffCall.slice(-2).join(' ') === '-- done.js');
  const tintedLines = (lastDrawn(tintLook) || []).map((range) => range.a);
  const removalMarkLines = (lastDrawn(cutLook) || []).map((range) => range.a);
  ok('review tint: changed lines tinted', sameList(tintedLines, [2, 3]));
  ok('review tint: the removal marked in the scroll bar', sameList(removalMarkLines, [8]));

  // 0.5.0: the lines VS Code draws above code lines (CodeLens), each as "title [command]".
  // Since 0.7.0 each ✅ button names its block's lines.
  const lensesAt = (line) => describeLenses(lensProvider.provideCodeLenses(reviewDoc), line);
  ok('0.5.0: BEGIN line, with four buttons, above the block', sameList(lensesAt(2), [
    '=== 👀 BEGIN · 2 lines waiting for your OK ===',
    '✅ Approve lines 3-4 [liveEdit.approveBlocks]',
    '📝 Ask Claude [liveEdit.askAboutBlocks]',
    '↩️ Discard [liveEdit.discardBlocks]',
    '🔍 Compare [liveEdit.showChanges]',
  ]));
  ok('0.5.0: END line below the block', sameList(lensesAt(4), ['=== END ===']));
  ok('0.5.0: a removal has its own heading, and Restore for Discard', sameList(lensesAt(9), [
    '=== 🗑️ 1 line removed here ===',
    '✅ Approve removal after line 9 [liveEdit.approveBlocks]',
    '📝 Ask Claude [liveEdit.askAboutBlocks]',
    '↩️ Restore [liveEdit.discardBlocks]',
    '🔍 Compare [liveEdit.showChanges]',
  ]));
  gitCalls.length = 0; T.recompute(); await tick();
  ok('review tint: git is not asked again while nothing changed', !gitCalls.some((a) => a.includes('diff')));
  // 0.5.0: approving, discarding and asking about some blocks of a file (scenarios above).
  checkBlocksAreReadWhole();
  checkSelectionsPickBlocks();
  await checkApprovingOneBlock();
  await checkApprovingEveryBlock();
  await checkStaleBlockIsRefused();
  await checkDiscardingOneBlock();
  await checkAskingAboutABlock();
  await checkApprovingASelection(reviewDoc);
  // 0.8.0: the 💡 menu at a selection (scenarios above).
  checkLightbulbNamesTheLines(reviewDoc);
  checkLightbulbNamesWholeBlocks(reviewDoc);
  checkLightbulbNeedsASelection(reviewDoc);
  checkLightbulbIgnoresOtherLines(reviewDoc);
  drawn.length = 0; repo.state.indexChanges = repo.state.indexChanges.filter((c) => c.uri.fsPath !== '/r/done.js'); fireGit(); T.recompute(); await tick();
  ok('review tint: approving the file clears the tint', sameList(lastDrawn(tintLook), []));
  ok('review tint: approving the file clears the removal mark', sameList(lastDrawn(cutLook), []));
  ok('0.5.0: approving the file clears its BEGIN and END lines',
    sameList(lensProvider.provideCodeLenses(reviewDoc), []));
  // 0.6.0: typing into an editor (scenarios above).
  checkEditorTypingShowsTyping();
  checkEditorTypingHighlightsLines();
  checkYourTypingStaysUnmarked();
  checkEditorTypingFinishes();
  checkStoppedEditorTyping();
  // 0.7.0: naming what Approve takes (scenarios above).
  await checkSelectionQuestionNamesTheLines();
  await checkSelectionQuestionSaysBlocksAreWhole();
  await checkApproveAllWarnsFirst();
  await checkEveryBlockSkipsTheWarning();
  require('fs').unlinkSync(INBOX_FILE);
  process.exit();

})();
