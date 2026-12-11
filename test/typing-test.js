/**
 * @fileoverview Offline test of typing.js (added in 0.6.0), which types Claude's changes into open
 * editors one character at a time, and of how it takes changes from the typing helper,
 * tools/livetype.py.
 *
 * WHY IT EXISTS
 * typing.js changes files the operator has open. These checks prove, without VS Code, that it
 * types exactly the intended change, takes only the requests it should, stops when the file
 * changes under it and keeps to the chosen speed, and that livetype.py and typing.js agree on how
 * a change is handed over.
 *
 * HOW TO USE IT
 *   node test/typing-test.js
 * The checks with the real typing helper need python3. Prints one PASS or FAIL line per check,
 * and exits with status 1 if any check failed.
 *
 * HOW IT WORKS
 * 1. Loads typing.js with a simulated VS Code: documents held in memory, changed by applyEdit, and
 *    saved to real files in a throwaway folder.
 * 2. Each scenario sets up a queue and a file (given), runs one queue check or the real
 *    livetype.py (when), then checks the document, the file on disk and the queue (then). The
 *    layout follows "Software Engineering at Google", chapter 12: one behaviour per check, and
 *    expected values written out.
 *
 * WHAT IT NEVER DOES
 * It touches nothing outside its own throwaway folder, and removes that folder at the end.
 */
'use strict';
const childProcess = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const Module = require('module');
const os = require('os');
const path = require('path');

// ---- 1. A simulated VS Code ---------------------------------------------------------------------

const Uri = { file: (p) => ({ scheme: 'file', fsPath: p, toString: () => 'file://' + p }) };

class Position {
  constructor(line, character) {
    this.line = line;
    this.character = character;
  }
}

class Range {
  constructor(a, b, c, d) {
    const fromPositions = a instanceof Position;
    this.start = fromPositions ? a : new Position(a, b);
    this.end = fromPositions ? b : new Position(c, d);
  }
}

/** A document held in memory. save() writes it to its file, as VS Code does. */
class FakeDocument {
  constructor(filePath, text) {
    this.uri = Uri.file(filePath);
    this.text = text;
    this.version = 1;
    this.isDirty = false;
    this.isClosed = false;
  }

  getText() {
    return this.text;
  }

  positionAt(offset) {
    const before = this.text.slice(0, offset);
    const line = before.split('\n').length - 1;
    return new Position(line, offset - (before.lastIndexOf('\n') + 1));
  }

  offsetAt(position) {
    const lines = this.text.split('\n');
    let offset = 0;
    for (let line = 0; line < position.line; line++) {
      offset += lines[line].length + 1;
    }
    return offset + position.character;
  }

  async save() {
    fs.writeFileSync(this.uri.fsPath, this.text);
    this.isDirty = false;
    return true;
  }
}

/** What typing.js builds for each edit: a list of { uri, range, text } replacements. */
class WorkspaceEdit {
  constructor() {
    this.replacements = [];
  }

  delete(uri, range) {
    this.replacements.push({ uri, range, text: '' });
  }

  insert(uri, position, text) {
    this.replacements.push({ uri, range: new Range(position, position), text });
  }
}

const settings = {};
const warnings = [];
const appliedEdits = [];
let documents = [];

/** Applies an edit to the simulated documents, one version step per edit, as VS Code does. */
async function applyEdit(edit) {
  for (const replacement of edit.replacements) {
    const document = documents.find((d) => d.uri.fsPath === replacement.uri.fsPath);
    const from = document.offsetAt(replacement.range.start);
    const to = document.offsetAt(replacement.range.end);
    document.text = document.text.slice(0, from) + replacement.text + document.text.slice(to);
    document.version += 1;
    document.isDirty = true;
    appliedEdits.push(replacement.text);
  }
  return true;
}

const vscode = {
  Position,
  Range,
  WorkspaceEdit,
  Uri,
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  workspace: {
    applyEdit,
    getConfiguration: () => ({
      get: (key, fallback) => (key in settings ? settings[key] : fallback),
      update: async (key, value) => {
        settings[key] = value;
      },
    }),
  },
  window: {
    visibleTextEditors: [],
    showWarningMessage: async (message) => {
      warnings.push(message);
    },
  },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? vscode : realLoad.call(this, request, ...rest);
};
const typing = require('../typing.js');
const T = typing._test;

// ---- 2. Helpers ---------------------------------------------------------------------------------

const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'liveedit-typing-')));
const queueFolder = path.join(scratch, 'queue');
const ledgerPath = path.join(scratch, 'ledger.jsonl');
const LIVETYPE = path.join(__dirname, '..', 'tools', 'livetype.py');
settings.typingQueuePath = queueFolder;

/** The text every scenario starts from, and the change most of them make. */
const START_TEXT = 'one\ntwo\nthree\n';
const OLD_TEXT = 'two';
const NEW_TEXT = 'TWO-2';
const END_TEXT = 'one\nTWO-2\nthree\n';

/** A speed fast enough to keep the tests short, in characters a second. */
const FAST = 400;

let passed = 0;
let failed = 0;
function ok(name, condition) {
  console.log((condition ? 'PASS ' : 'FAIL ') + name);
  if (condition) {
    passed += 1;
  } else {
    failed += 1;
    process.exitCode = 1;
  }
}

/** Whether two values have the same JSON, for lists and plain objects. */
function sameList(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

function md5(text) {
  return crypto.createHash('md5').update(text).digest('hex');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Lists the queue folder's files, without the folder's path. */
function queueFiles() {
  return fs.existsSync(queueFolder) ? fs.readdirSync(queueFolder).sort() : [];
}

/** Reads the queue's done.json, or returns null when there is none. */
function doneFile() {
  const donePath = path.join(queueFolder, 'done.json');
  return fs.existsSync(donePath) ? JSON.parse(fs.readFileSync(donePath, 'utf8')) : null;
}

/**
 * Sets up one scenario: an empty queue, a file on disk holding `text`, its document, and (when
 * `visible`) an editor showing it. The speed is set to FAST.
 * @returns {FakeDocument}
 */
function openFile(name, text, visible) {
  fs.rmSync(queueFolder, { recursive: true, force: true });
  fs.mkdirSync(queueFolder);
  const filePath = path.join(scratch, name);
  fs.writeFileSync(filePath, text);
  const document = new FakeDocument(filePath, text);
  documents = [document];
  vscode.window.visibleTextEditors = visible ? [{ document }] : [];
  settings.typingSpeed = FAST;
  appliedEdits.length = 0;
  warnings.length = 0;
  return document;
}

/**
 * Puts a request in the queue as livetype.py does, for changing `oldText` to `newText`.
 * @param {number} made when the request was made (ms); now unless given
 * @returns {object} the request
 */
function queueRequest(document, oldText, newText, made = Date.now()) {
  const text = fs.readFileSync(document.uri.fsPath, 'utf8');
  const request = {
    id: 'test-' + made,
    made,
    file: document.uri.fsPath,
    old: oldText,
    new: newText,
    before: md5(text),
    after: md5(text.replace(oldText, newText)),
  };
  fs.writeFileSync(path.join(queueFolder, 'request.json'), JSON.stringify(request));
  return request;
}

/**
 * Hooks like extension.js's, recording each call. `onStartAction` runs when typing starts.
 * @returns {{hooks: object, calls: object[]}}
 */
function recordingHooks(onStartAction) {
  const calls = [];
  const hooks = {
    onStart: (file) => {
      calls.push({ hook: 'start', file });
      if (onStartAction) {
        onStartAction();
      }
    },
    onFinish: (file, outcome) => calls.push({ hook: 'finish', file, result: outcome.result }),
  };
  return { hooks, calls };
}

/** Runs one queue check, as the extension does every 0.2 s. */
async function runOneCheck(onStartAction) {
  const { hooks, calls } = recordingHooks(onStartAction);
  await T.checkQueue(hooks);
  return calls;
}

/**
 * Runs the real typing helper on a file, checking the queue every 50 ms while it runs, as a VS
 * Code window does.
 * @returns {Promise<{code: number, output: string, ms: number}>}
 */
async function runLivetype(document, oldText, newText, onStartAction) {
  fs.writeFileSync(path.join(scratch, 'old.txt'), oldText);
  fs.writeFileSync(path.join(scratch, 'new.txt'), newText);
  const args = [
    LIVETYPE, document.uri.fsPath,
    '--replace', path.join(scratch, 'old.txt'), path.join(scratch, 'new.txt'),
    '--queue', queueFolder, '--ledger', ledgerPath, '--tmp', path.join(scratch, 'livetype.tmp'),
    '--cps', String(FAST),
  ];
  const startedAt = Date.now();
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  const child = childProcess.spawn('python3', args, { env });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  child.stderr.on('data', (data) => (output += data));
  let running = true;
  const exited = new Promise((resolve) => {
    child.on('exit', (code) => {
      running = false;
      resolve(code);
    });
  });
  const { hooks } = recordingHooks(onStartAction);
  while (running) {
    await T.checkQueue(hooks);
    await sleep(50);
  }
  return { code: await exited, output: output.trim(), ms: Date.now() - startedAt };
}

/** The ledger's last entry, or null. */
function lastLedgerEntry() {
  if (!fs.existsSync(ledgerPath)) {
    return null;
  }
  const lines = fs.readFileSync(ledgerPath, 'utf8').trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

// ---- 3. typing.js on its own --------------------------------------------------------------------

/** How much text is due: a line break costs 3 characters' time, and an emoji is never split. */
function checkPacing() {
  // At 40 characters a second, 0.1 s earns 4 characters' time.
  ok('pacing: 4 characters after 0.1 s at 40 a second',
    sameList(T.nextChunkEnd('abcdef', 0, 0, 4), { end: 4, timeUsed: 4 }));
  ok('pacing: a line break costs 3 characters, so it waits',
    sameList(T.nextChunkEnd('ab\ncd', 2, 2, 4), { end: 2, timeUsed: 2 }));
  ok('pacing: the line break goes in once its time has come',
    sameList(T.nextChunkEnd('ab\ncd', 2, 2, 5), { end: 3, timeUsed: 5 }));
  ok('pacing: an emoji is typed whole, never half of it',
    sameList(T.nextChunkEnd('👀x', 0, 0, 1), { end: 2, timeUsed: 1 }));
  ok('pacing: at instant speed everything is due at once',
    sameList(T.nextChunkEnd('ab\ncd', 0, 0, Infinity), { end: 5, timeUsed: 7 }));
}

/** A change to a file shown in an editor is typed there, saved, and reported. */
async function checkTypesIntoAVisibleFile() {
  // Given: a shown file, and a speed slow enough to see the text arrive in pieces.
  const document = openFile('visible.txt', START_TEXT, true);
  settings.typingSpeed = 50;
  const request = queueRequest(document, OLD_TEXT, NEW_TEXT);

  // When: the queue is checked.
  const calls = await runOneCheck();

  // Then: the editor and the disk hold the change, and the queue says so.
  const done = doneFile();
  const onDisk = fs.readFileSync(document.uri.fsPath, 'utf8');
  ok('typing: the editor holds the change', document.getText() === END_TEXT);
  ok('typing: the change is saved to disk', onDisk === END_TEXT);
  ok('typing: no unsaved changes are left', document.isDirty === false);
  ok('typing: done.json names the request', done && done.id === request.id);
  ok('typing: done.json says typed', done && done.result === 'typed');
  ok('typing: done.json holds the checksum livetype.py expects',
    done && done.md5 === request.after);
  ok('typing: the request was taken by renaming it',
    sameList(queueFiles(), ['claimed.json', 'done.json']));
  ok('typing: the old text went in one step, the new text in several',
    appliedEdits[0] === '' && appliedEdits.length > 2);
  ok('typing: extension.js was told when typing started and when it finished', sameList(calls, [
    { hook: 'start', file: document.uri.fsPath },
    { hook: 'finish', file: document.uri.fsPath, result: 'typed' },
  ]));
}

/** A file that no editor shows is left to livetype.py, which types it on disk. */
async function checkLeavesAHiddenFileAlone() {
  // Given: the file is open in memory but not shown.
  const document = openFile('hidden.txt', START_TEXT, false);
  queueRequest(document, OLD_TEXT, NEW_TEXT);

  // When: the queue is checked.
  await runOneCheck();

  // Then: nothing changed, and the request is still waiting.
  ok('hidden file: the request is left waiting', sameList(queueFiles(), ['request.json']));
  ok('hidden file: the document is unchanged', document.getText() === START_TEXT);
}

/** A file with unsaved changes is never typed into. */
async function checkLeavesAnUnsavedFileAlone() {
  // Given: the shown document has unsaved changes.
  const document = openFile('unsaved.txt', START_TEXT, true);
  queueRequest(document, OLD_TEXT, NEW_TEXT);
  document.isDirty = true;

  // When: the queue is checked.
  await runOneCheck();

  // Then: nothing changed, and the request is still waiting.
  ok('unsaved file: the request is left waiting', sameList(queueFiles(), ['request.json']));
  ok('unsaved file: the document is unchanged', document.getText() === START_TEXT);
}

/** An editor that shows an older text than the disk holds is never typed into. */
async function checkLeavesAnOutOfDateEditorAlone() {
  // Given: the disk changed after the editor last read it.
  const document = openFile('behind.txt', START_TEXT, true);
  fs.writeFileSync(document.uri.fsPath, 'zero\n' + START_TEXT);
  queueRequest(document, OLD_TEXT, NEW_TEXT);

  // When: the queue is checked.
  await runOneCheck();

  // Then: the request is still waiting.
  ok('out-of-date editor: the request is left waiting', sameList(queueFiles(), ['request.json']));
}

/** An old text that occurs twice is never typed: the edit could land in the wrong place. */
async function checkLeavesAnAmbiguousChangeAlone() {
  // Given: "two" occurs twice in the file.
  const document = openFile('twice.txt', 'two\ntwo\n', true);
  queueRequest(document, OLD_TEXT, NEW_TEXT);

  // When: the queue is checked.
  await runOneCheck();

  // Then: the request is still waiting.
  ok('old text twice: the request is left waiting', sameList(queueFiles(), ['request.json']));
}

/** A request older than 5 s was left by a livetype.py that stopped early, and is never typed. */
async function checkLeavesAnAbandonedRequestAlone() {
  // Given: a request made 10 s ago.
  const document = openFile('abandoned.txt', START_TEXT, true);
  queueRequest(document, OLD_TEXT, NEW_TEXT, Date.now() - 10000);

  // When: the queue is checked.
  await runOneCheck();

  // Then: nothing changed.
  ok('abandoned request: it is not taken', sameList(queueFiles(), ['request.json']));
  ok('abandoned request: the document is unchanged', document.getText() === START_TEXT);
}

/** When the file changes while Claude types, typing stops and nothing is saved. */
async function checkStopsWhenTheFileChanges() {
  // Given: a slow speed, so the change takes about half a second.
  const document = openFile('changing.txt', START_TEXT, true);
  settings.typingSpeed = 20;
  queueRequest(document, OLD_TEXT, 'abcdefghij');

  // When: someone else edits the document 0.1 s into the typing.
  const editByYou = () => setTimeout(() => {
    document.text += 'typed by you';
    document.version += 1;
  }, 100);
  await runOneCheck(editByYou);

  // Then: the typing stopped, the disk is untouched, and a message said so.
  const done = doneFile();
  ok('file changed: done.json says stopped', done && done.result === 'stopped');
  ok('file changed: done.json gives the reason',
    done && done.reason === 'the file changed while Claude was typing');
  ok('file changed: the file on disk is untouched',
    fs.readFileSync(document.uri.fsPath, 'utf8') === START_TEXT);
  ok('file changed: a message told the operator', sameList(warnings, [
    'Claude stopped typing in changing.txt: the file changed while Claude was typing. ' +
      'The file was not saved. To drop the unsaved text, run "File: Revert File".',
  ]));
}

/** At instant speed the new text goes in with one edit. */
async function checkInstantSpeed() {
  // Given: the speed is 0, meaning instant.
  const document = openFile('instant.txt', START_TEXT, true);
  settings.typingSpeed = 0;
  queueRequest(document, OLD_TEXT, NEW_TEXT);

  // When: the queue is checked.
  await runOneCheck();

  // Then: two edits only: the old text out, the new text in.
  ok('instant: the editor holds the change', document.getText() === END_TEXT);
  ok('instant: one edit removes, one edit inserts', sameList(appliedEdits, ['', NEW_TEXT]));
}

/** A speed chosen in the middle of a change applies at once. */
async function checkNewSpeedAppliesAtOnce() {
  // Given: 10 characters at 10 a second, which would take 1 s.
  const document = openFile('speed.txt', START_TEXT, true);
  settings.typingSpeed = 10;
  queueRequest(document, OLD_TEXT, 'abcdefghij');

  // When: the operator picks instant 0.1 s into the typing.
  const startedAt = Date.now();
  await runOneCheck(() => setTimeout(() => (settings.typingSpeed = 0), 100));

  // Then: the change is complete, well before the 1 s it would have taken.
  ok('new speed: the editor holds the change', document.getText() === 'one\nabcdefghij\nthree\n');
  ok('new speed: the change finished early', Date.now() - startedAt < 600);
}

/** While a change is typed, claimed.json's time is renewed, so livetype.py knows it goes on. */
async function checkClaimIsRenewedWhileTyping() {
  // Given: 30 characters at 20 a second (1.5 s), and a request whose file time is 5 s old.
  const document = openFile('renewed.txt', START_TEXT, true);
  settings.typingSpeed = 20;
  queueRequest(document, OLD_TEXT, 'abcdefghijklmnopqrstuvwxyz0123');
  const fiveSecondsAgo = new Date(Date.now() - 5000);
  fs.utimesSync(path.join(queueFolder, 'request.json'), fiveSecondsAgo, fiveSecondsAgo);

  // When: the queue is checked.
  const startedAt = Date.now();
  await runOneCheck();

  // Then: claimed.json's time is from during the typing.
  const claimedAt = fs.statSync(path.join(queueFolder, 'claimed.json')).mtimeMs;
  ok('renewed claim: claimed.json was touched while typing', claimedAt >= startedAt);
}

/** With typing in the editor turned off, every request is left to livetype.py. */
async function checkTurnedOff() {
  // Given: the setting liveEdit.typeInEditor is off.
  const document = openFile('off.txt', START_TEXT, true);
  settings.typeInEditor = false;
  queueRequest(document, OLD_TEXT, NEW_TEXT);

  // When: the queue is checked.
  await runOneCheck();

  // Then: the request is still waiting.
  ok('turned off: the request is left waiting', sameList(queueFiles(), ['request.json']));
  delete settings.typeInEditor;
}

// NOTE: since 0.9.0, 2026-10-14 16:24 CDT (21:24 UTC), the speed is set on a dial
// (speed-gauge.js). Its checks are in test/speed-gauge-test.js and test/speed-gauge-page-test.js;
// 0.8.0's dropdown checks went with the dropdown.

// ---- 4. With the real typing helper -------------------------------------------------------------

/** livetype.py hands a change to the window showing the file, and records what was saved. */
async function checkHelperHandsOverToAWindow() {
  // Given: a shown file.
  const document = openFile('handover.txt', START_TEXT, true);

  // When: livetype.py makes the change.
  const run = await runLivetype(document, OLD_TEXT, NEW_TEXT);

  // Then: the window typed it, and livetype.py checked and recorded it.
  const entry = lastLedgerEntry();
  ok('helper and window: livetype.py succeeded', run.code === 0);
  ok('helper and window: livetype.py says the change was typed in VS Code',
    run.output.startsWith('handover.txt: 5 chars typed in VS Code'));
  ok('helper and window: the file on disk holds the change',
    fs.readFileSync(document.uri.fsPath, 'utf8') === END_TEXT);
  ok('helper and window: the ledger records the saved file',
    entry && entry.file === document.uri.fsPath && entry.md5 === md5(END_TEXT));
  ok('helper and window: the queue holds the claim and the report',
    sameList(queueFiles(), ['claimed.json', 'done.json']));
}

/** With no window showing the file, livetype.py takes its request back after 1 s and types on
 * disk. */
async function checkHelperTypesOnDiskWithoutAWindow() {
  // Given: the file is not shown.
  const document = openFile('ondisk.txt', START_TEXT, false);

  // When: livetype.py makes the change.
  const run = await runLivetype(document, OLD_TEXT, NEW_TEXT);

  // Then: it waited 1 s, took the request back, and typed on disk.
  ok('helper alone: livetype.py succeeded', run.code === 0);
  ok('helper alone: livetype.py typed on disk',
    run.output.startsWith('ondisk.txt: 5 chars typed in') && run.output.includes('writes'));
  ok('helper alone: the file on disk holds the change',
    fs.readFileSync(document.uri.fsPath, 'utf8') === END_TEXT);
  ok('helper alone: the request was taken back, by renaming it',
    sameList(queueFiles(), ['withdrawn.json']));
  ok('helper alone: it waited about 1 s for a window first', run.ms >= 1000);
}

/** When the window stops typing, livetype.py fails, and the file on disk is left as it was. */
async function checkHelperReportsAStop() {
  // Given: a shown file, and a slow speed.
  const document = openFile('stopped.txt', START_TEXT, true);
  settings.typingSpeed = 20;
  const ledgerBefore = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '';

  // When: someone edits the document 0.1 s into the typing.
  const editByYou = () => setTimeout(() => {
    document.text += 'typed by you';
    document.version += 1;
  }, 100);
  const run = await runLivetype(document, OLD_TEXT, 'abcdefghij', editByYou);

  // Then: livetype.py failed with the window's reason, and nothing was written or recorded.
  const ledgerAfter = fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '';
  ok('helper and a stop: livetype.py failed', run.code === 1);
  ok('helper and a stop: it gives the reason and the state of the file', run.output ===
    'stopped: VS Code stopped typing (the file changed while Claude was typing); ' +
      'stopped.txt on disk is unchanged');
  ok('helper and a stop: the file on disk is unchanged',
    fs.readFileSync(document.uri.fsPath, 'utf8') === START_TEXT);
  ok('helper and a stop: nothing was added to the ledger', ledgerAfter === ledgerBefore);
}

// ---- 5. Running them ----------------------------------------------------------------------------

(async () => {
  checkPacing();
  await checkTypesIntoAVisibleFile();
  await checkLeavesAHiddenFileAlone();
  await checkLeavesAnUnsavedFileAlone();
  await checkLeavesAnOutOfDateEditorAlone();
  await checkLeavesAnAmbiguousChangeAlone();
  await checkLeavesAnAbandonedRequestAlone();
  await checkStopsWhenTheFileChanges();
  await checkInstantSpeed();
  await checkNewSpeedAppliesAtOnce();
  await checkClaimIsRenewedWhileTyping();
  await checkTurnedOff();
  await checkHelperHandsOverToAWindow();
  await checkHelperTypesOnDiskWithoutAWindow();
  await checkHelperReportsAStop();
  fs.rmSync(scratch, { recursive: true, force: true });
  console.log(`${passed} passed, ${failed} failed`);
  process.exit();
})();
