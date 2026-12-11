/**
 * @fileoverview Offline test of speed-gauge.js (added in 0.9.0), the typing-speed dial in VS Code's
 * bottom panel: its page, the page's content security policy, and how the speeds the page sends
 * are saved.
 *
 * WHY IT EXISTS
 * The dial changes a workspace setting while the operator drags it. These checks prove, without
 * VS Code, that only valid speeds are saved, that saves never overlap or pile up, that the page
 * shows the speed set now, and that the page may load nothing but the extension's own files.
 *
 * HOW TO USE IT
 *   node test/speed-gauge-test.js
 * Prints one PASS or FAIL line per check, and exits with status 1 if any check failed.
 *
 * HOW IT WORKS
 * 1. Loads speed-gauge.js, and the real typing.js under it, with a simulated VS Code: settings held
 *    in memory, and a view that records its page and the messages sent to it.
 * 2. Each scenario sets up the speed (given), does one thing (when), then checks the page, the
 *    saved settings or the messages (then). The layout follows "Software Engineering at Google",
 *    chapter 12: one behaviour per check, and expected values written out.
 *
 * WHAT IT NEVER DOES
 * It writes no file and changes no real setting.
 */
'use strict';
const fs = require('fs');
const Module = require('module');
const path = require('path');

// ---- 1. A simulated VS Code ---------------------------------------------------------------------

const settings = {};
const savedSettings = [];
let saveDelayMs = 0; // how long each simulated save takes
let savesRunning = 0;
let mostSavesAtOnce = 0;
const views = {};
const commands = {};
const executedCommands = [];
const settingsListeners = [];

const vscode = {
  Uri: {
    joinPath: (base, ...parts) => ({ fsPath: [base.fsPath, ...parts].join('/') }),
  },
  ConfigurationTarget: { Global: 1, Workspace: 2 },
  window: {
    registerWebviewViewProvider: (id, provider) => {
      views[id] = provider;
      return { dispose() {} };
    },
  },
  commands: {
    registerCommand: (id, run) => {
      commands[id] = run;
      return { dispose() {} };
    },
    executeCommand: async (...args) => {
      executedCommands.push(args);
    },
  },
  workspace: {
    getConfiguration: () => ({
      get: (key, fallback) => (key in settings ? settings[key] : fallback),
      update: async (key, value, target) => {
        savesRunning += 1;
        mostSavesAtOnce = Math.max(mostSavesAtOnce, savesRunning);
        await new Promise((resolve) => setTimeout(resolve, saveDelayMs));
        settings[key] = value;
        savedSettings.push({ key, value, target });
        savesRunning -= 1;
      },
    }),
    onDidChangeConfiguration: (listener) => {
      settingsListeners.push(listener);
      return { dispose() {} };
    },
  },
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  return request === 'vscode' ? vscode : realLoad.call(this, request, ...rest);
};
const speedGauge = require('../speed-gauge.js');

// ---- 2. Helpers ---------------------------------------------------------------------------------

/** The extension's folder, as VS Code gives it. */
const EXTENSION = { fsPath: '/ext' };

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
function same(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/** The nonce in a page's script tag. */
function nonceOf(html) {
  return /<script nonce="([0-9a-f]{32})"/.exec(html)[1];
}

/**
 * Shows the dial's view, as VS Code does when its tab is opened, and records what is sent to it.
 * @returns {{webview: object, posted: object[], send: function(*): Promise, close: function()}}
 */
function openView() {
  const posted = [];
  const handlers = {};
  const webview = {
    options: null,
    html: '',
    cspSource: 'vscode-webview://test',
    asWebviewUri: (uri) => 'webview:' + uri.fsPath,
    onDidReceiveMessage: (handler) => {
      handlers.message = handler;
      return { dispose() {} };
    },
    postMessage: async (message) => {
      posted.push(message);
      return true;
    },
  };
  const view = {
    webview,
    onDidDispose: (handler) => {
      handlers.dispose = handler;
      return { dispose() {} };
    },
  };
  views['liveEdit.speedGauge'].resolveWebviewView(view);
  return {
    webview,
    posted,
    send: (message) => handlers.message(message),
    close: () => handlers.dispose(),
  };
}

/** Tells the extension that the setting `key` changed, as VS Code does. */
function changeSetting(key) {
  const event = { affectsConfiguration: (section) => section === key };
  settingsListeners.forEach((listener) => listener(event));
}

/** Sets the speed, and forgets what earlier scenarios saved and ran. */
function startWith(speed) {
  settings.typingSpeed = speed;
  savedSettings.length = 0;
  executedCommands.length = 0;
  saveDelayMs = 0;
  mostSavesAtOnce = 0;
}

// ---- 3. Scenarios -------------------------------------------------------------------------------

/** Registering adds the dial's view, the speedometer's command and one settings listener. */
function checkRegistering(disposables) {
  ok('register: three things to dispose of', disposables.length === 3);
  ok('register: the dial view', typeof views['liveEdit.speedGauge'] === 'object');
  ok('register: the speedometer command',
    typeof commands['liveEdit.showSpeedGauge'] === 'function');
  ok('register: one settings listener', settingsListeners.length === 1);
}

/** The speedometer opens the panel at the dial, with the command VS Code makes for each view. */
async function checkSpeedometerOpensTheDial() {
  // Given: speed 40.
  startWith(40);

  // When: the speedometer is clicked.
  await commands['liveEdit.showSpeedGauge']();

  // Then: VS Code was asked to focus the dial's view.
  ok('speedometer: it opens the dial', same(executedCommands, [['liveEdit.speedGauge.focus']]));
}

/** The page may run only its own script, and read only the media folder. */
function checkPageIsLockedDown() {
  // Given: speed 40.
  startWith(40);

  // When: the dial's tab is shown.
  const { webview } = openView();

  // Then: the options, the content security policy, and where the script and styles come from.
  const html = webview.html;
  const nonce = nonceOf(html);
  const policy = `default-src 'none'; style-src vscode-webview://test 'nonce-${nonce}'; ` +
    `script-src 'nonce-${nonce}';`;
  ok('page: its script may run', webview.options.enableScripts === true);
  ok('page: it may read only the media folder',
    same(webview.options.localResourceRoots, [{ fsPath: '/ext/media' }]));
  ok('page: its policy allows only its own files and nonce', html.includes(`content="${policy}"`));
  ok('page: the script comes from the media folder',
    html.includes(`<script nonce="${nonce}" src="webview:/ext/media/speed-gauge-page.js">`));
  ok('page: the styles come from the media folder',
    html.includes('<link href="webview:/ext/media/speed-gauge-page.css" rel="stylesheet">'));
  ok('page: its style element carries the nonce', html.includes(`<style nonce="${nonce}">`));
}

/** Every showing gets a nonce of its own. */
function checkEachShowingHasItsOwnNonce() {
  // Given: speed 40.
  startWith(40);

  // When: the tab is shown twice.
  const first = openView().webview.html;
  const second = openView().webview.html;

  // Then: two different nonces.
  ok('page: a new nonce each time it is shown', nonceOf(first) !== nonceOf(second));
}

/** The page arrives drawn for the speed set now. */
function checkPageShowsTheSpeed() {
  // Given: speed 37.
  startWith(37);

  // When: the tab is shown.
  const html = openView().webview.html;

  // Then: 37 everywhere: 180 × 37 / 200 = 33.3 degrees, and 200 - 37 = 163 left uncoloured.
  ok('page: it carries the speed', html.includes('data-speed="37"'));
  ok('page: the box shows 37', html.includes('value="37"'));
  ok('page: the needle points at 37', html.includes('#needle { transform: rotate(33.3deg); }'));
  ok('page: the band is coloured up to 37',
    html.includes('#dial-fill { stroke-dashoffset: 163; }'));
  ok('page: the dial tells a screen reader 37', html.includes('aria-valuenow="37"'));
  ok('page: in words', html.includes('aria-valuetext="37 characters a second"'));
  ok('page: Instant is not pressed', html.includes('aria-pressed="false"'));
}

/** At instant, the box says Instant, the needle sits at the fast end, and Instant is pressed. */
function checkPageShowsInstant() {
  // Given: instant.
  startWith(0);

  // When: the tab is shown.
  const html = openView().webview.html;

  // Then:
  ok('instant page: the box says Instant', html.includes('value="Instant"'));
  ok('instant page: the needle sits at the fast end', html.includes('rotate(180deg)'));
  ok('instant page: the band is coloured all the way', html.includes('stroke-dashoffset: 0;'));
  ok('instant page: Instant is pressed', html.includes('aria-pressed="true"'));
  ok('instant page: the dial is dimmed', html.includes('<body class="instant-speed"'));
}

/** The dial has a band from 0 to 200, 21 ticks, 6 numbers and the default's mark. */
function checkDialDrawing() {
  // Given: speed 40.
  startWith(40);

  // When: the tab is shown.
  const html = openView().webview.html;

  // Then:
  const ticks = html.match(/<line class="tick/g);
  const longTicks = html.match(/<line class="tick major"/g);
  const numbers = [...html.matchAll(/<text class="label"[^>]*>(\d+)<\/text>/g)];
  ok('dial: the band runs over the top from 0 to 200',
    html.includes('d="M 30 155 A 130 130 0 0 1 290 155"'));
  ok('dial: 21 ticks, one every 10', ticks.length === 21);
  ok('dial: 11 of them long, every 20', longTicks.length === 11);
  ok('dial: the numbers 0 to 200, every 40',
    same(numbers.map((match) => match[1]), ['0', '40', '80', '120', '160', '200']));
  ok('dial: the default mark is a triangle, turned to 40 (180 × 40 / 200 = 36 degrees)',
    html.includes('points="20,155 9,150 9,160" transform="rotate(36 160 155)"'));
  ok('dial: the default mark says what it is',
    html.includes('<title>The default, 40 characters a second</title>'));
}

/** A speed the page sends is saved in the workspace settings. */
async function checkSetSavesTheSpeed() {
  // Given: speed 40, and the tab shown.
  startWith(40);
  const { send } = openView();

  // When: the page sends 57.
  await send({ type: 'set', speed: 57 });

  // Then: 57 is saved in the workspace settings (ConfigurationTarget.Workspace is 2).
  ok('set: 57 is saved in the workspace settings',
    same(savedSettings, [{ key: 'typingSpeed', value: 57, target: 2 }]));
}

/** Instant, 0, is saved too. */
async function checkSetInstant() {
  // Given: speed 40, and the tab shown.
  startWith(40);
  const { send } = openView();

  // When: the page sends 0.
  await send({ type: 'set', speed: 0 });

  // Then:
  ok('set: instant (0) is saved',
    same(savedSettings, [{ key: 'typingSpeed', value: 0, target: 2 }]));
}

/** Speeds out of range, not whole or not numbers, and other messages, save nothing. */
async function checkBadMessagesAreIgnored() {
  // Given: speed 40, and the tab shown.
  startWith(40);
  const { send } = openView();

  // When: six bad messages.
  await send({ type: 'set', speed: 201 });
  await send({ type: 'set', speed: -1 });
  await send({ type: 'set', speed: 2.5 });
  await send({ type: 'set', speed: '50' });
  await send({ type: 'other', speed: 50 });
  await send(null);

  // Then:
  ok('bad messages: nothing is saved', same(savedSettings, []));
}

/** While a save runs, newer speeds wait; only the newest is saved next; saves never overlap. */
async function checkSavesWaitTheirTurn() {
  // Given: each save takes 20 ms.
  startWith(40);
  saveDelayMs = 20;
  const { send } = openView();

  // When: the page sends 41, 42 and 43 at once.
  const firstSave = send({ type: 'set', speed: 41 });
  send({ type: 'set', speed: 42 });
  send({ type: 'set', speed: 43 });
  await firstSave;

  // Then: 41, then the newest, 43; 42 was replaced while it waited.
  ok('saves: 41, then only the newest, 43', same(savedSettings, [
    { key: 'typingSpeed', value: 41, target: 2 },
    { key: 'typingSpeed', value: 43, target: 2 },
  ]));
  ok('saves: never two at once', mostSavesAtOnce === 1);
}

/** A speed set some other way reaches the page. */
function checkOtherChangesReachThePage() {
  // Given: the tab is shown.
  startWith(40);
  const { posted } = openView();

  // When: the setting becomes 90 in settings.json.
  settings.typingSpeed = 90;
  changeSetting('liveEdit.typingSpeed');

  // Then:
  ok('settings: the page is told 90', same(posted, [{ type: 'speed', speed: 90 }]));
}

/** The dial's own saves are not sent back to the page while they run. */
async function checkOwnSavesAreNotEchoed() {
  // Given: each save takes 20 ms, and the tab is shown.
  startWith(40);
  saveDelayMs = 20;
  const { posted, send } = openView();

  // When: VS Code reports the setting changed while the page's 60 is being saved.
  const saving = send({ type: 'set', speed: 60 });
  changeSetting('liveEdit.typingSpeed');
  await saving;

  // Then:
  ok('settings: nothing is sent back while the dial saves', same(posted, []));
}

/** A change to another setting is not sent. */
function checkOtherSettingsAreNotSent() {
  // Given: the tab is shown.
  startWith(40);
  const { posted } = openView();

  // When: another setting changes.
  changeSetting('liveEdit.blink');

  // Then:
  ok('settings: another setting is not sent', same(posted, []));
}

/** Once VS Code disposes of the view, nothing is sent to it. */
function checkDisposedViewIsLeftAlone() {
  // Given: the tab was shown, then disposed of.
  startWith(40);
  const { posted, close } = openView();
  close();

  // When: the speed changes.
  settings.typingSpeed = 90;
  changeSetting('liveEdit.typingSpeed');

  // Then:
  ok('disposed: nothing is sent', same(posted, []));
}

/** package.json: the speedometer first in the toolbar, the panel tab with the dial, no dropdown. */
function checkPackageJson() {
  // Given: the extension's package.json.
  const manifestPath = path.join(__dirname, '..', 'package.json');
  const contributes = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).contributes;
  const commandIds = contributes.commands.map((entry) => entry.command);
  const speedometer = contributes.commands[commandIds.indexOf('liveEdit.showSpeedGauge')];
  const dropdownLeft = commandIds.filter((id) => id.startsWith('liveEdit.typing'));

  // Then: VS Code's own Run button is at navigation -1 (its code, 1.141.2), so -2 is left of it.
  ok('package.json: the speedometer, left of Run', same(contributes.menus['editor/title'], [
    { command: 'liveEdit.showSpeedGauge', when: 'resourceScheme == file', group: 'navigation@-2' },
  ]));
  ok('package.json: the speedometer\'s words and icon', same(speedometer, {
    command: 'liveEdit.showSpeedGauge',
    title: "Claude's typing speed",
    category: 'Live edit indicator',
    icon: '$(dashboard)',
  }));
  ok('package.json: the panel tab', same(contributes.viewsContainers, {
    panel: [{ id: 'liveEditSpeed', title: "Claude's typing speed", icon: '$(dashboard)' }],
  }));
  ok('package.json: the dial in it', same(contributes.views, {
    liveEditSpeed: [{ type: 'webview', id: 'liveEdit.speedGauge', name: 'Typing speed' }],
  }));
  ok('package.json: no dropdown submenu left', contributes.submenus === undefined);
  ok('package.json: none of its commands left', same(dropdownLeft, []));
}

// ---- 4. Running them ----------------------------------------------------------------------------

(async () => {
  const disposables = speedGauge.registerSpeedGauge({ extensionUri: EXTENSION, subscriptions: [] });
  checkRegistering(disposables);
  await checkSpeedometerOpensTheDial();
  checkPageIsLockedDown();
  checkEachShowingHasItsOwnNonce();
  checkPageShowsTheSpeed();
  checkPageShowsInstant();
  checkDialDrawing();
  await checkSetSavesTheSpeed();
  await checkSetInstant();
  await checkBadMessagesAreIgnored();
  await checkSavesWaitTheirTurn();
  checkOtherChangesReachThePage();
  await checkOwnSavesAreNotEchoed();
  checkOtherSettingsAreNotSent();
  checkDisposedViewIsLeftAlone();
  checkPackageJson();
  console.log(`${passed} passed, ${failed} failed`);
})();
