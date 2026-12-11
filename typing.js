/**
 * @fileoverview Types Claude's changes into open VS Code editors one character at a time, so the
 * operator can watch each change being written, and lets him choose the typing speed.
 *
 * WHY IT EXISTS
 * Claude's typing helper (tools/livetype.py) writes each change to disk a few characters at a
 * time. VS Code reloads an open file from disk only every so often, so the operator saw whole lines
 * appear at once. On 2026-10-14 he asked for real character-by-character typing, with the speed
 * control at the top of VS Code. No published extension types a change that another program hands
 * it (checked 2026-10-14: Typing Simulator, Auto Typer, Auto-Type-Code, Live Code Typer and others
 * replay text that the user starts by hand), so this is the homelab's own design.
 *
 * WHAT YOU SEE
 * - When Claude changes a file shown in an editor, the old text goes in one step, then the new
 *   text appears one character at a time, with the usual 💬 icon and highlighted lines. The file
 *   is saved when the change is complete.
 * - The speedometer, first in the editor toolbar (top right, beside the file tabs), opens a dial in
 *   the bottom panel that sets the speed (since 0.9.0; speed-gauge.js). A new speed applies at
 *   once, even in the middle of a change.
 * - A file that no editor shows is typed on disk by livetype.py, as before.
 * - If the file changes while Claude types (because you typed in it, say), the typing stops, the
 *   file is not saved, and a message says so.
 *
 * HOW IT WORKS
 * 1. livetype.py writes request.json in the queue folder: the file, the exact old and new text,
 *    and checksums of the file before and after the change.
 * 2. Every QUEUE_CHECK_MS, each VS Code window reads request.json. A window takes the request
 *    only when an editor shows the file with no unsaved changes, its text matches the "before"
 *    checksum, and it holds the old text exactly once. It takes it by renaming request.json to
 *    claimed.json, which only one window can do, so two windows never type the same change.
 * 3. It removes the old text, types the new text, saves the file, and writes done.json, which
 *    livetype.py waits for. While it types, it renews claimed.json's time every HEARTBEAT_MS, so
 *    livetype.py can tell a window that went away from one that is still typing.
 * 4. When no window takes the request within a second, livetype.py takes it back, by renaming it
 *    to withdrawn.json, and types the change on disk.
 *
 * WHAT IT NEVER DOES
 * - It never types into a file with unsaved changes, and never saves a file that changed while it
 *   was typing.
 * - It deletes nothing. In the queue folder it renames request.json to claimed.json, renews
 *   claimed.json's time and writes done.json; the next request's files replace them.
 *
 * CHANGE LOG (newest last)
 * 0.6.0  2026-10-14 13:50 CDT (18:50 UTC)  First version.
 * 0.8.0  2026-10-14 15:20 CDT (20:20 UTC)  The speedometer dropdown, with steps of 1 and 10
 *        characters a second and a list of every speed from 1 to 200 (his ask).
 * 0.9.0  2026-10-14 16:24 CDT (21:24 UTC)  The speed is set on a dial in the bottom panel
 *        (speed-gauge.js), in place of the dropdown; this file reads and saves it (his ask).
 */
'use strict';

// ---- 1. Libraries -------------------------------------------------------------------------------

const crypto = require('crypto'); // MD5 checksums, computed as livetype.py computes them
const fs = require('fs');
const path = require('path');
const vscode = require('vscode'); // VS Code's extension API, supplied by VS Code itself

// ---- 2. Numbers and names this file depends on --------------------------------------------------

/**
 * How often the queue is checked, in ms. With no request waiting, a check is one failed read of
 * request.json: measured on the server on 2026-10-14 at 0.0085 ms (mean of 50,000 reads, node
 * 26.10), so 5 checks a second cost nothing noticeable. livetype.py gives windows 1 s to take a
 * request.
 */
const QUEUE_CHECK_MS = 200;

/** How often typed characters are added while a change is typed, in ms: 50 times a second. */
const TICK_MS = 20;

/**
 * How many characters' time a line break takes, the same as in tools/livetype.py, so that lines
 * appear one after another rather than running together.
 */
const LINE_BREAK_PAUSE_FACTOR = 3;

/**
 * How often claimed.json's time is renewed while a change is typed, in ms. livetype.py takes a
 * claim left alone for 10 s to mean the window went away in the middle of the change.
 */
const HEARTBEAT_MS = 1000;

/** The typing speed when none is set, in characters a second. */
const DEFAULT_SPEED = 40;

/** The slowest and fastest speeds that can be chosen, in characters a second (0.8.0). */
const SLOWEST_SPEED = 1;
const FASTEST_SPEED = 200;

/** Where livetype.py puts its requests, when the setting liveEdit.typingQueuePath is not set. */
const DEFAULT_QUEUE_PATH = '/srv/work/.claude-typing';

/** The queue's files: the waiting request, the request a window took, and the window's report. */
const REQUEST_FILE = 'request.json';
const CLAIMED_FILE = 'claimed.json';
const DONE_FILE = 'done.json';

/** The text fields every request has: see type_in_editor() in tools/livetype.py. */
const REQUEST_FIELDS = ['id', 'file', 'old', 'new', 'before', 'after'];

/**
 * How old a request may be, in ms, by the time it was made (its `made` field). livetype.py takes a
 * request back after 1 s, so an older one was left by a livetype.py that stopped early, and the
 * change it describes was given up: typing it now would bring back an abandoned edit.
 */
const REQUEST_MAX_AGE_MS = 5000;

// ---- 3. What this module keeps track of ---------------------------------------------------------

/** True while a queue check (and the typing it starts) runs, so only one runs at a time. */
let checking = false;

// ---- 4. Small helpers ---------------------------------------------------------------------------

/**
 * Reads one of the extension's settings (liveEdit.<key>), or `fallback` when it is not set.
 * @param {string} key
 * @param {*} fallback
 * @returns {*}
 */
function setting(key, fallback) {
  return vscode.workspace.getConfiguration('liveEdit').get(key, fallback);
}

/**
 * The typing speed, in characters a second; 0 means instant. A bad value counts as the default.
 * @returns {number}
 */
function typingSpeed() {
  const speed = Number(setting('typingSpeed', DEFAULT_SPEED));
  return Number.isFinite(speed) && speed >= 0 ? speed : DEFAULT_SPEED;
}

/**
 * The queue folder livetype.py writes its requests to.
 * @returns {string}
 */
function queuePath() {
  return setting('typingQueuePath', DEFAULT_QUEUE_PATH);
}

/**
 * Returns the MD5 checksum of a text as livetype.py computes it: of its UTF-8 bytes, in hex.
 * @param {string|Buffer} textOrBytes
 * @returns {string}
 */
function md5(textOrBytes) {
  return crypto.createHash('md5').update(textOrBytes).digest('hex');
}

/**
 * Reads a JSON file, or returns null when it is missing or not valid JSON.
 * @param {string} filePath
 * @returns {*}
 */
function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    return null;
  }
}

/**
 * Waits `ms` milliseconds.
 * @param {number} ms
 * @returns {Promise<void>}
 */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- 5. Choosing and taking a request -----------------------------------------------------------

/**
 * Reads the waiting request, if there is one.
 * @param {string} folder the queue folder
 * @returns {?object} the request, or null when there is none, it lacks a field, or it is older
 *     than REQUEST_MAX_AGE_MS (livetype.py takes such a request back the next time it runs)
 */
function readRequest(folder) {
  const request = readJson(path.join(folder, REQUEST_FILE));
  if (!request || typeof request !== 'object') {
    return null;
  }
  const complete = REQUEST_FIELDS.every((field) => typeof request[field] === 'string');
  const age = Date.now() - request.made;
  const recent = typeof request.made === 'number' && age <= REQUEST_MAX_AGE_MS;
  return complete && recent ? request : null;
}

/**
 * Finds the visible editor showing a file, if any. Typing goes only into a file the operator can
 * see, so he can watch it.
 * @param {string} filePath with symbolic links resolved, as livetype.py sends it
 * @returns {vscode.TextEditor|undefined}
 */
function visibleEditorFor(filePath) {
  return vscode.window.visibleTextEditors.find((editor) => {
    const shown = editor.document.uri;
    if (shown.scheme !== 'file') {
      return false;
    }
    if (shown.fsPath === filePath) {
      return true;
    }
    try {
      return fs.realpathSync(shown.fsPath) === filePath;
    } catch (error) {
      return false; // the file is gone from disk
    }
  });
}

/**
 * Says why a request cannot be typed into a document, or returns '' when it can.
 * @param {object} request as livetype.py wrote it
 * @param {vscode.TextDocument} document
 * @returns {string} the reason, or ''
 */
function reasonNotToType(request, document) {
  // Step 1: unsaved changes are yours; Claude never types over them.
  if (document.isDirty) {
    return 'the file has unsaved changes';
  }

  // Step 2: the editor must hold exactly the file livetype.py read.
  const text = document.getText();
  if (md5(text) !== request.before) {
    return 'the editor does not show the file as it is on disk';
  }

  // Step 3: the old text must occur exactly once, as livetype.py also checked.
  const first = text.indexOf(request.old);
  if (first < 0 || text.indexOf(request.old, first + 1) >= 0) {
    return 'the old text does not occur exactly once';
  }
  return '';
}

/**
 * Takes the waiting request by renaming it, so that no other window takes it too. Fails when
 * another window took it first, or when livetype.py took it back.
 * @param {string} folder
 * @returns {string|null} the path of the taken request (claimed.json), or null
 */
function takeRequest(folder) {
  const claimedPath = path.join(folder, CLAIMED_FILE);
  try {
    fs.renameSync(path.join(folder, REQUEST_FILE), claimedPath);
    return claimedPath;
  } catch (error) {
    return null;
  }
}

/**
 * Renews claimed.json's time, which tells livetype.py that this window is still typing.
 * @param {string} claimedPath
 */
function renewClaim(claimedPath) {
  const now = new Date();
  try {
    fs.utimesSync(claimedPath, now, now);
  } catch (error) {
    // Nothing to do: livetype.py then hears nothing, and stops waiting after 10 s.
  }
}

/**
 * Writes done.json, the report livetype.py waits for, through a temporary file and a rename, so
 * that livetype.py never reads half of it.
 * @param {string} folder
 * @param {object} outcome { id, result: 'typed' | 'stopped', reason?, md5?, characters?, seconds? }
 */
function reportOutcome(folder, outcome) {
  const donePath = path.join(folder, DONE_FILE);
  const temporaryPath = donePath + '.tmp';
  fs.writeFileSync(temporaryPath, JSON.stringify(outcome));
  fs.renameSync(temporaryPath, donePath);
}

// ---- 6. Typing one change -----------------------------------------------------------------------

/**
 * Works out how far typing can go: from `typed`, adds characters while their time fits in the
 * `budget`. A line break costs LINE_BREAK_PAUSE_FACTOR, every other character 1. A character
 * outside the Basic Multilingual Plane, such as an emoji, is two JavaScript characters, and is
 * always taken whole, so half an emoji is never typed.
 * @param {string} text the new text
 * @param {number} typed how much of `text` is typed already (JavaScript characters)
 * @param {number} timeUsed the character-times those took
 * @param {number} budget the character-times earned so far
 * @returns {{end: number, timeUsed: number}} where typing reaches now, and the time used
 */
function nextChunkEnd(text, typed, timeUsed, budget) {
  let end = typed;
  let used = timeUsed;
  while (end < text.length) {
    const cost = text[end] === '\n' ? LINE_BREAK_PAUSE_FACTOR : 1;
    if (used + cost > budget) {
      break;
    }
    used += cost;
    const isSurrogatePair = text.codePointAt(end) > 0xffff;
    end += isSurrogatePair ? 2 : 1;
  }
  return { end, timeUsed: used };
}

/**
 * Applies one edit to the document, after checking that nothing else changed it since the last.
 * @param {vscode.TextDocument} document
 * @param {number} expectedVersion the document's version after Claude's previous edit
 * @param {function(vscode.WorkspaceEdit): void} describe adds the edit to a WorkspaceEdit
 * @returns {Promise<string>} '' when applied, else the reason it was not
 */
async function applyOwnEdit(document, expectedVersion, describe) {
  if (document.isClosed) {
    return 'the file was closed';
  }
  if (document.version !== expectedVersion) {
    return 'the file changed while Claude was typing';
  }
  const edit = new vscode.WorkspaceEdit();
  describe(edit);
  const applied = await vscode.workspace.applyEdit(edit);
  return applied ? '' : 'VS Code did not accept the edit';
}

/**
 * Types one change into a document: removes the old text in one step, types the new text at the
 * chosen speed, then saves the file.
 * @param {vscode.TextDocument} document
 * @param {object} request as livetype.py wrote it
 * @param {function(): void} heartbeat called about every HEARTBEAT_MS while typing
 * @returns {Promise<object>} the outcome, for reportOutcome()
 */
async function typeChange(document, request, heartbeat) {
  // Step 1: where the old text starts (reasonNotToType() checked that it occurs once), and the
  // text the file must hold when typing is done.
  const original = document.getText();
  const start = original.indexOf(request.old);
  const before = original.slice(0, start);
  const after = original.slice(start + request.old.length);
  const expected = before + request.new + after;
  const startedAt = Date.now();
  let version = document.version;

  // Step 2: the old text goes in one step, as on disk.
  const oldRange = new vscode.Range(
    document.positionAt(start),
    document.positionAt(start + request.old.length),
  );
  const removeOldText = (edit) => edit.delete(document.uri, oldRange);
  let problem = await applyOwnEdit(document, version, removeOldText);
  if (problem) {
    return { result: 'stopped', reason: problem };
  }
  version = document.version;

  // Step 3: the new text, a few characters each tick, as their time comes. The speed is read each
  // tick, so a new choice applies at once.
  const text = request.new;
  let typed = 0;
  let timeUsed = 0;
  let budget = 0; // character-times earned so far
  let lastTick = Date.now();
  let lastHeartbeat = Date.now();
  while (typed < text.length) {
    const speed = typingSpeed();
    await sleep(speed === 0 ? 0 : TICK_MS);
    const now = Date.now();
    budget = speed === 0 ? Infinity : budget + ((now - lastTick) / 1000) * speed;
    lastTick = now;
    if (now - lastHeartbeat >= HEARTBEAT_MS) {
      heartbeat();
      lastHeartbeat = now;
    }
    const next = nextChunkEnd(text, typed, timeUsed, budget);
    if (next.end === typed) {
      continue; // nothing is due yet
    }
    const chunk = text.slice(typed, next.end);
    const where = document.positionAt(start + typed);
    const typeChunk = (edit) => edit.insert(document.uri, where, chunk);
    problem = await applyOwnEdit(document, version, typeChunk);
    if (problem) {
      return { result: 'stopped', reason: problem };
    }
    version = document.version;
    typed = next.end;
    timeUsed = next.timeUsed;
  }

  // Step 4: save, unless the editor holds anything other than the intended text, and report what
  // was saved, read back from disk.
  // NOTE: the positions above rely on VS Code updating the document before applyEdit's promise
  // resolves. VS Code also sends each edit with the document version it was made against (read
  // from its extension host code, VS Code 1.141.2, on 2026-10-14), so it can refuse an edit
  // made against an out-of-date document. If anything still went wrong, this check stops the save.
  if (document.version !== version) {
    return { result: 'stopped', reason: 'the file changed while Claude was typing' };
  }
  if (document.getText() !== expected) {
    const reason = 'the text in the editor came out different from the change';
    return { result: 'stopped', reason };
  }
  if (!(await document.save())) {
    return { result: 'stopped', reason: 'VS Code could not save the file' };
  }
  return {
    result: 'typed',
    md5: md5(fs.readFileSync(document.uri.fsPath)),
    characters: text.length,
    seconds: Math.round((Date.now() - startedAt) / 100) / 10,
  };
}

/**
 * Tells the operator that typing stopped, and how to take out what was typed.
 * @param {vscode.TextDocument} document
 * @param {string} reason
 */
function tellOperatorTypingStopped(document, reason) {
  const name = path.basename(document.uri.fsPath);
  const revert = document.isDirty ? ' To drop the unsaved text, run "File: Revert File".' : '';
  vscode.window.showWarningMessage(
    `Claude stopped typing in ${name}: ${reason}. The file was not saved.${revert}`,
  );
}

// ---- 7. The queue -------------------------------------------------------------------------------

/**
 * Looks at the queue, and types the waiting request if this window can. Runs every
 * QUEUE_CHECK_MS; does nothing while an earlier check is still running or typing.
 * @param {{onStart: function(string), onFinish: function(string, object)}} hooks extension.js's
 *     reactions, given the file's path as VS Code knows it: the 💬 while typing, and after
 */
async function checkQueue(hooks) {
  if (checking || !setting('typeInEditor', true)) {
    return;
  }
  checking = true;
  try {
    // Step 1: the waiting request, if any, for a file an editor shows in the state livetype.py
    // saw. Steps 1 and 2 have no pause between them, so nothing else runs in this window meanwhile.
    const folder = queuePath();
    const request = readRequest(folder);
    const editor = request && visibleEditorFor(request.file);
    if (!editor || reasonNotToType(request, editor.document)) {
      return;
    }

    // Step 2: take it. Another window, or livetype.py taking it back, may have been quicker.
    const claimedPath = takeRequest(folder);
    if (!claimedPath) {
      return;
    }
    const taken = readJson(claimedPath);
    if (!taken || taken.id !== request.id) {
      // The request was replaced between step 1 and the rename. livetype.py queues one request at
      // a time, so this should never happen; if it does, the taken request is refused, unread.
      const reason = 'a VS Code window took it before checking it; run the edit again';
      reportOutcome(folder, { id: taken ? taken.id : '', result: 'stopped', reason });
      return;
    }

    // Step 3: type it, then tell livetype.py how it went, whatever happens.
    const document = editor.document;
    const filePath = document.uri.fsPath;
    hooks.onStart(filePath);
    let outcome;
    try {
      outcome = await typeChange(document, request, () => renewClaim(claimedPath));
    } catch (error) {
      outcome = { result: 'stopped', reason: 'an error in the extension: ' + error.message };
    }
    reportOutcome(folder, { id: request.id, ...outcome });
    hooks.onFinish(filePath, outcome);
    if (outcome.result !== 'typed') {
      tellOperatorTypingStopped(document, outcome.reason);
    }
  } finally {
    checking = false;
  }
}

/**
 * Starts checking the queue every QUEUE_CHECK_MS. Called once, from activate() in extension.js.
 * @param {{onStart: function(string), onFinish: function(string, object)}} hooks
 * @returns {{dispose: function(): void}} stops the checks when the extension stops
 */
function startTypingQueue(hooks) {
  const timer = setInterval(() => {
    checkQueue(hooks).catch((error) => console.error('Live edit indicator: typing:', error));
  }, QUEUE_CHECK_MS);
  return { dispose: () => clearInterval(timer) };
}

// ---- 8. The speed control -----------------------------------------------------------------------
// Changed in 0.9.0, 2026-10-14 16:24 CDT (21:24 UTC):
// the speed is set on a dial in the bottom panel (speed-gauge.js), in place of 0.8.0's dropdown,
// its eleven commands and its list. This file still reads the speed (typingSpeed, section 4) and
// saves it.

/**
 * Saves a speed in the workspace settings (liveEdit.typingSpeed), where the extension's other
 * settings are kept. speed-gauge.js calls it for each speed set on the dial.
 * @param {number} speed characters a second; 0 means instant
 */
async function saveTypingSpeed(speed) {
  const settings = vscode.workspace.getConfiguration('liveEdit');
  await settings.update('typingSpeed', speed, vscode.ConfigurationTarget.Workspace);
}

module.exports = {
  startTypingQueue,
  typingSpeed,
  saveTypingSpeed,
  DEFAULT_SPEED,
  SLOWEST_SPEED,
  FASTEST_SPEED,

  // For test/typing-test.js only.
  _test: { nextChunkEnd, checkQueue },
};
