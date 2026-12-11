/**
 * @fileoverview Real-git test of approving and discarding some blocks of a file (added in 0.5.0).
 *
 * WHY IT EXISTS
 * state-test.js checks which git commands the extension runs, against a simulated git. This file
 * checks what git really ends up holding after them, because approving part of a file goes
 * through a temporary staging list and patches with no surrounding lines, which only real git can
 * prove correct.
 *
 * HOW TO USE IT
 *   node test/blocks-git-test.js
 *   TEST_GIT=/usr/bin/git node test/blocks-git-test.js     (to test a particular git program)
 * It prints one PASS or FAIL line per check, and exits with status 1 if any check failed.
 *
 * HOW IT WORKS
 * 1. Loads extension.js with a simulated VS Code (just enough for the block commands) and the
 *    real git program.
 * 2. For each case, makes a throwaway repository in the temporary folder holding f.txt committed
 *    as one text and staged as another, as Claude leaves a finished file.
 * 3. Runs the extension's own approveBlocks or discardBlocks, then asks git what it holds.
 *
 * WHAT IT NEVER DOES
 * It touches nothing outside its own folder in the temporary folder, and removes that at the end.
 */
'use strict';
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const GIT = process.env.TEST_GIT || 'git';

// ---- 1. A simulated VS Code, just enough for the block commands ------------------------------

const disposable = { dispose() {} };
class EventEmitter {
  constructor() {
    this.listeners = [];
    this.event = (listener) => {
      this.listeners.push(listener);
      return disposable;
    };
  }

  fire(value) {
    this.listeners.forEach((listener) => listener(value));
  }

  dispose() {}
}
const Uri = { file: (p) => ({ scheme: 'file', fsPath: p, toString: () => 'file://' + p }) };
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'liveedit-blocks-'));
const settings = {
  inboxPath: path.join(scratch, 'inbox.jsonl'),
  writesPath: path.join(scratch, 'writes.jsonl'),
  approverName: 'Test Approver',
  approverEmail: 'approver@test.invalid',
  // Added in 0.6.0: the typing queue is off, and would be in the scratch folder.
  typeInEditor: false,
  typingQueuePath: path.join(scratch, 'queue'),
};
const errorsShown = [];
const repositories = [];
let openRepository = () => {};
const gitApi = {
  git: { path: GIT },
  repositories,
  onDidOpenRepository: (listener) => {
    openRepository = listener;
    return disposable;
  },
  onDidCloseRepository: () => disposable,
  toGitUri: (uri) => uri,
};
const vscode = {
  EventEmitter,
  Uri,
  ThemeColor: class { constructor(id) { this.id = id; } },
  FileDecoration: class { constructor(badge) { this.badge = badge; } },
  Range: class { constructor(a, b, c, d) { this.a = a; this.b = b; this.c = c; this.d = d; } },
  CodeLens: class { constructor(range, command) { this.range = range; this.command = command; } },
  StatusBarAlignment: { Left: 1 },
  OverviewRulerLane: { Full: 7 },
  TextEditorRevealType: { InCenterIfOutsideViewport: 2 },
  workspace: {
    getConfiguration: () => ({
      get: (key, fallback) => (key in settings ? settings[key] : fallback),
    }),
    createFileSystemWatcher: () => ({
      onDidChange: () => disposable,
      onDidCreate: () => disposable,
      onDidDelete: () => disposable,
      dispose() {},
    }),
    asRelativePath: (p) => path.basename(p),
    onWillSaveTextDocument: () => disposable,
    onDidSaveTextDocument: () => disposable,
    onDidChangeTextDocument: () => disposable,
    onDidChangeConfiguration: () => disposable,
    textDocuments: [],
  },
  window: {
    createStatusBarItem: () => ({ show() {}, hide() {}, dispose() {} }),
    registerFileDecorationProvider: () => disposable,
    registerWebviewViewProvider: () => disposable, // added in 0.9.0: the typing-speed dial
    createTextEditorDecorationType: () => ({ dispose() {} }),
    onDidChangeVisibleTextEditors: () => disposable,
    onDidChangeActiveTextEditor: () => disposable,
    visibleTextEditors: [],
    showInformationMessage: async () => {},
    showErrorMessage: async (message) => {
      errorsShown.push(message);
    },
    showWarningMessage: async () => 'Discard', // every "Discard?" question is answered yes
    setStatusBarMessage: () => disposable,
    showInputBox: async () => 'a note',
    showTextDocument: async () => {},
  },
  languages: {
    registerCodeLensProvider: () => disposable,
    registerCodeActionsProvider: () => disposable, // added in 0.8.0
  },
  // Added in 0.8.0: what the 💡 menu's entries are made of.
  CodeAction: class { constructor(title, kind) { this.title = title; this.kind = kind; } },
  CodeActionKind: { Refactor: { append: (part) => ({ value: 'refactor.' + part }) } },
  commands: { registerCommand: () => disposable, executeCommand: async () => {} },
  extensions: { getExtension: () => ({ isActive: true, exports: { getAPI: () => gitApi } }) },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? vscode : realLoad.call(this, request, ...rest);
};
const extension = require('../extension.js');
const T = extension._test;

// ---- 2. Helpers ------------------------------------------------------------------------------

/** Runs git in `folder` as a set-up identity and returns what it printed. */
function git(folder, ...args) {
  const identity = ['-c', 'user.name=Setup', '-c', 'user.email=setup@test.invalid'];
  return execFileSync(GIT, ['-C', folder, ...identity, ...args], { encoding: 'utf8' });
}

/** Lines "line 1" … "line n". */
function numbered(n) {
  return Array.from({ length: n }, (_, i) => `line ${i + 1}`);
}

/** Lines as a file's text, each ending in a line break. */
function asText(lines) {
  return lines.join('\n') + '\n';
}

let passed = 0;
let failed = 0;
function check(name, condition) {
  console.log((condition ? 'PASS ' : 'FAIL ') + name);
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    process.exitCode = 1;
  }
}

/**
 * Makes a repository holding f.txt committed as `committed` and staged as `staged`, and tells the
 * extension about it, as VS Code's git extension would.
 * @returns {{folder: string, file: string}}
 */
function makeRepository(name, committed, staged) {
  // Step 1: the repository, the committed text, then the staged text.
  const folder = path.join(scratch, name);
  fs.mkdirSync(folder);
  git(folder, 'init', '-q');
  const file = path.join(folder, 'f.txt');
  fs.writeFileSync(file, committed);
  git(folder, 'add', 'f.txt');
  git(folder, 'commit', '-q', '-m', 'start');
  fs.writeFileSync(file, staged);
  git(folder, 'add', 'f.txt');

  // Step 2: the extension sees the file as staged, which is what makes it 👀.
  const repository = {
    rootUri: Uri.file(folder),
    state: {
      workingTreeChanges: [],
      indexChanges: [{ uri: Uri.file(file), status: 0 }],
      untrackedChanges: [],
      onDidChange: () => disposable,
    },
    checkIgnore: async () => new Set(),
  };
  repositories.push(repository);
  openRepository(repository);
  T.recompute();
  return { folder, file };
}

/** The blocks git reports for f.txt now, staged against the last commit. */
function blocksIn(folder) {
  return T.parseHunks(git(folder, 'diff', '--cached', '-U0', '--', 'f.txt')).hunks;
}

// ---- 3. The cases ----------------------------------------------------------------------------

(async () => {
  await extension.activate({ subscriptions: [] });
  console.log('git: ' + execFileSync(GIT, ['--version'], { encoding: 'utf8' }).trim());

  // The same change in each case: lines 3-4 changed, two lines added after line 10, and the old
  // lines 20-21 removed.
  const original = numbered(30);
  const changed = [...original];
  changed.splice(2, 2, 'changed 3', 'changed 4');
  changed.splice(10, 0, 'new A', 'new B');
  changed.splice(21, 2);
  const firstAndLast = [...original];
  firstAndLast.splice(2, 2, 'changed 3', 'changed 4');
  firstAndLast.splice(19, 2);

  // Case 1: approve the first and the last of three blocks.
  const one = makeRepository('one', asText(original), asText(changed));
  let blocks = blocksIn(one.folder);
  check('three blocks: changed, added, removed', blocks.length === 3 && blocks[2].newCount === 0);
  await T.approveBlocks(Uri.file(one.file), [blocks[0].id, blocks[2].id]);
  check('approve two of three: the last commit holds exactly those two',
    git(one.folder, 'show', 'HEAD:f.txt') === asText(firstAndLast));
  blocks = blocksIn(one.folder);
  check('approve two of three: only the added lines still wait',
    blocks.length === 1 && blocks[0].text.includes('+new A') && blocks[0].text.includes('+new B'));
  check('approve two of three: the file itself is untouched',
    fs.readFileSync(one.file, 'utf8') === asText(changed));
  check('approve two of three: committed by the approver, named by its lines',
    git(one.folder, 'log', '-1', '--format=%s|%cn').trim() ===
      'Approved in VS Code: f.txt (lines 3-4; removal after line 21)|Test Approver');

  // Case 2: discard the middle block.
  const two = makeRepository('two', asText(original), asText(changed));
  blocks = blocksIn(two.folder);
  await T.discardBlocks(Uri.file(two.file), [blocks[1].id]);
  check('discard one of three: the file holds the other two',
    fs.readFileSync(two.file, 'utf8') === asText(firstAndLast));
  check('discard one of three: nothing unstaged, and the other two still wait',
    git(two.folder, 'diff', '--stat') === '' && blocksIn(two.folder).length === 2);
  const stashes = git(two.folder, 'stash', 'list', '--format=%s').trim();
  check('discard one of three: the file as it was is in the stash, under the Discard name',
    stashes.endsWith('Discarded in VS Code: f.txt (lines 11-12)') &&
      git(two.folder, 'stash', 'show', '-p', 'stash@{0}').includes('+new A'));

  // Case 3: approving every block is Approve on the file.
  const three = makeRepository('three', asText(original), asText(changed));
  blocks = blocksIn(three.folder);
  await T.approveBlocks(Uri.file(three.file), blocks.map((block) => block.id));
  check('approve every block: the whole file is committed, and nothing waits',
    git(three.folder, 'show', 'HEAD:f.txt') === asText(changed) &&
      git(three.folder, 'diff', '--cached', '--stat') === '' &&
      git(three.folder, 'log', '-1', '--format=%s').trim() === 'Approved in VS Code: f.txt');

  // Case 4: a file with no line break at its end.
  const four = makeRepository('four', 'a\nb\nc', 'A\nb\nC');
  blocks = blocksIn(four.folder);
  await T.approveBlocks(Uri.file(four.file), [blocks[0].id]);
  const stillWaiting = blocksIn(four.folder);
  check('no final line break: approving the first line leaves the last one waiting',
    git(four.folder, 'show', 'HEAD:f.txt') === 'A\nb\nc' && stillWaiting.length === 1 &&
      stillWaiting[0].text.includes('No newline at end of file'));

  // Case 5: nothing went wrong along the way.
  check('no error was shown', errorsShown.length === 0);
  if (errorsShown.length) {
    console.log('  errors: ' + errorsShown.join(' | '));
  }

  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`${passed} passed, ${failed} failed`);
  process.exit();
})();
