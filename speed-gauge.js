/**
 * @fileoverview The typing-speed dial in VS Code's bottom panel (0.9.0). It sets how fast Claude's
 * changes are typed into the editor: from 1 to 200 characters a second, or instantly.
 *
 * WHY IT EXISTS
 * On 2026-10-14 the operator asked for a speed selector that is good to look at, "a box to either
 * input a number directly, or some sort of guage /wheel like thing", in place of 0.8.0's dropdown,
 * and chose a dial in the bottom panel. VS Code's extension API has no dial or slider
 * (@types/vscode 1.140.0, read 2026-10-14), and VSCode Elements 2.5.1, the community's
 * VS Code-styled controls for extension pages, has none either. The dial libraries on npm are
 * older and made for other uses: roundSlider 1.6.1 needs jQuery and was last released in 2022,
 * and NexusUI 2.1.6 makes music controls (2022). So the dial is the homelab's own drawing. The
 * page around it follows Microsoft's webview view sample: scripts run only with a nonce made for
 * each showing, and files load only from the extension's media folder.
 * https://github.com/microsoft/vscode-extension-samples/blob/main/webview-view-sample/src/extension.ts
 *
 * WHAT YOU SEE
 * - The speedometer at the top right of the editor opens the bottom panel's tab "Claude's typing
 *   speed".
 * - A half-circle dial marked 0 to 200 with its needle on the current speed, the number in a box
 *   under the needle's pivot, and −10, −1, +1, +10 and Instant below. media/speed-gauge-page.js
 *   lists every way to change it.
 * - A new speed applies at once, even in the middle of a change being typed.
 *
 * HOW IT WORKS
 * 1. VS Code asks for the page each time the tab is shown (resolveWebviewView). pageHtml draws it
 *    for the current speed, so it is right before the page's script runs.
 * 2. The page's script sends each new speed as { type: 'set', speed }. onPageMessage checks it,
 *    and saveLatest saves it in the workspace settings (liveEdit.typingSpeed), where typing.js
 *    reads it before every character. Saves run one at a time, and only the newest waiting speed
 *    is saved next, so a fast drag never queues up a save for every speed it passes.
 * 3. When the setting changes some other way (in settings.json, say), tellPage sends the page the
 *    new speed.
 *
 * WHAT IT NEVER DOES
 * - It changes no setting but liveEdit.typingSpeed, and only to 0 (instant) or a whole number from
 *   1 to 200.
 * - Its page loads nothing from the internet. Its content security policy allows only the
 *   extension's media files, and only the script and style element that carry this showing's
 *   nonce.
 *
 * CHANGE LOG (newest last)
 * 0.9.0  2026-10-14 16:24 CDT (21:24 UTC)  First version (his ask).
 */
'use strict';

// ---- 1. Libraries -------------------------------------------------------------------------------

const crypto = require('crypto'); // the nonce for each showing of the page
const vscode = require('vscode'); // VS Code's extension API, supplied by VS Code itself
const typing = require('./typing.js'); // reads and saves the typing speed

// ---- 2. Numbers and names this file depends on --------------------------------------------------

/**
 * The dial's view, as package.json names it. VS Code gives every view a command that opens it,
 * named after it: VIEW_ID + '.focus' (read from VS Code 1.141.2's workbench code, 2026-10-14).
 */
const VIEW_ID = 'liveEdit.speedGauge';

/** The speedometer's command, at the top right of the editor (package.json, editor/title). */
const OPEN_COMMAND = 'liveEdit.showSpeedGauge';

/**
 * The dial's drawing, in the units of its SVG viewBox (0 0 320 170): the centre of the half circle,
 * and how far from it the band, ticks, numbers, needle and default mark reach. The centre sits
 * near the bottom, and the number box goes under the drawing, where the needle never reaches: a
 * render of the first layout (Microsoft Edge, 2026-10-14) showed the needle crossing the box when
 * the box sat above the pivot. media/speed-gauge-page.js and media/speed-gauge-page.css use the
 * same centre.
 */
const DIAL = {
  centerX: 160,
  centerY: 155,
  bandRadius: 130,
  tickOuter: 117,
  minorTickInner: 112,
  majorTickInner: 106,
  labelRadius: 94,
  needleLength: 110,
  needleHalfWidth: 4,
  hubRadius: 8,
  defaultMarkInner: 140,
  defaultMarkOuter: 151,
  defaultMarkHalfWidth: 5,
};

/** What hovering over the dial says; the page's hint says the same, when there is room for it. */
const HOVER_HELP =
  "Claude's typing speed: drag the needle, scroll over the dial (Shift: 10 at a time), or click " +
  'it and use the arrow keys';

/** The scale: a tick every 10 characters a second, a longer one every 20, a number every 40. */
const MINOR_TICK_EVERY = 10;
const MAJOR_TICK_EVERY = 20;
const LABEL_EVERY = 40;

// ---- 3. What this file keeps track of -----------------------------------------------------------

/** The dial's view while VS Code shows it, else null. */
let gaugeView = null;

/** True while a speed is being saved. */
let saving = false;

/** The newest speed waiting to be saved, or null. */
let speedToSave = null;

// ---- 4. Drawing the dial ------------------------------------------------------------------------

/**
 * Works out how far the needle is turned, in degrees clockwise from pointing at 0 (left) to
 * pointing at the fastest speed (right, 180). Instant is shown at the fastest end. The page's
 * script works it out the same way.
 * @param {number} speed characters a second; 0 means instant
 * @returns {number} rounded to 0.1 degree
 */
function needleAngle(speed) {
  const shown = speed === 0 ? typing.FASTEST_SPEED : speed;
  const angle = (180 * shown) / typing.FASTEST_SPEED;
  return Math.round(angle * 10) / 10;
}

/**
 * Finds the point `radius` units from the dial's centre, in the direction of `value` on its scale.
 * @param {number} value from 0 (the left end) to the fastest speed (the right end)
 * @param {number} radius
 * @returns {{x: number, y: number}} rounded to 0.1 unit
 */
function dialPoint(value, radius) {
  const angle = (Math.PI * value) / typing.FASTEST_SPEED; // 0 at the left end, π at the right end
  const x = DIAL.centerX - radius * Math.cos(angle);
  const y = DIAL.centerY - radius * Math.sin(angle);
  return { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 };
}

/**
 * Words the unit under the number: "characters a second", "character a second" for 1, or "no
 * typing effect" for instant. The page's script words it the same way.
 * @param {number} speed
 * @returns {string}
 */
function unitWords(speed) {
  if (speed === 0) {
    return 'no typing effect';
  }
  if (speed === 1) {
    return 'character a second';
  }
  return 'characters a second';
}

/**
 * Draws the dial as SVG: the band, its coloured part, the ticks and numbers, the default speed's
 * mark and the needle. Only SVG attributes are used here, because the page's content security
 * policy blocks style attributes; pageHtml turns the needle and sets the coloured part's length in
 * a style element that carries the nonce.
 * @param {number} speed characters a second; 0 means instant
 * @returns {string}
 */
function dialSvg(speed) {
  // Step 1: the band, over the top from the left end (0) to the right end (the fastest speed).
  // pathLength makes the band FASTEST_SPEED long, so the coloured part is `speed` long.
  const left = dialPoint(0, DIAL.bandRadius);
  const right = dialPoint(typing.FASTEST_SPEED, DIAL.bandRadius);
  const r = DIAL.bandRadius;
  const band = `M ${left.x} ${left.y} A ${r} ${r} 0 0 1 ${right.x} ${right.y}`;
  const length = typing.FASTEST_SPEED;

  // Step 2: the ticks, and the numbers.
  const marks = [];
  for (let value = 0; value <= typing.FASTEST_SPEED; value += MINOR_TICK_EVERY) {
    const major = value % MAJOR_TICK_EVERY === 0;
    const inner = dialPoint(value, major ? DIAL.majorTickInner : DIAL.minorTickInner);
    const outer = dialPoint(value, DIAL.tickOuter);
    const kind = major ? 'tick major' : 'tick';
    marks.push(
      `<line class="${kind}" x1="${inner.x}" y1="${inner.y}" x2="${outer.x}" y2="${outer.y}"/>`,
    );
    if (value % LABEL_EVERY === 0) {
      const at = dialPoint(value, DIAL.labelRadius);
      marks.push(`<text class="label" x="${at.x}" y="${at.y}">${value}</text>`);
    }
  }

  // Step 3: the default speed's mark: a small triangle outside the band, pointing at it. It is
  // drawn at the left end and turned into place with an SVG transform attribute, which the page's
  // content security policy allows (it blocks only style attributes).
  const cx = DIAL.centerX;
  const cy = DIAL.centerY;
  const markTip = cx - DIAL.defaultMarkInner;
  const markBase = cx - DIAL.defaultMarkOuter;
  const markHalf = DIAL.defaultMarkHalfWidth;
  const markPoints = `${markTip},${cy} ${markBase},${cy - markHalf} ${markBase},${cy + markHalf}`;
  const markTurn = `rotate(${needleAngle(typing.DEFAULT_SPEED)} ${cx} ${cy})`;
  const defaultWords = `The default, ${typing.DEFAULT_SPEED} characters a second`;

  // Step 4: the needle, drawn pointing at 0; the page's styles turn it.
  const tipX = cx - DIAL.needleLength;
  const halfWidth = DIAL.needleHalfWidth;
  const needle = `${cx},${cy - halfWidth} ${tipX},${cy} ${cx},${cy + halfWidth}`;
  const instant = speed === 0;
  const valueNow = instant ? typing.FASTEST_SPEED : speed;
  const valueWords = instant ? 'Instant' : `${speed} ${unitWords(speed)}`;

  return [
    '<svg id="dial" class="dial" viewBox="0 0 320 170" role="slider" tabindex="0"',
    `    aria-label="Claude's typing speed" aria-valuemin="${typing.SLOWEST_SPEED}"`,
    `    aria-valuemax="${typing.FASTEST_SPEED}" aria-valuenow="${valueNow}"`,
    `    aria-valuetext="${valueWords}">`,
    `  <title>${HOVER_HELP}</title>`,
    '  <defs>',
    '    <linearGradient id="dial-colours" x1="0" y1="0" x2="1" y2="0">',
    '      <stop offset="0" class="stop-slow"/>',
    '      <stop offset="0.5" class="stop-middle"/>',
    '      <stop offset="1" class="stop-fast"/>',
    '    </linearGradient>',
    '  </defs>',
    `  <path class="band" d="${band}"/>`,
    `  <path id="dial-fill" class="fill" d="${band}" pathLength="${length}"`,
    `      stroke-dasharray="${length} ${length}"/>`,
    ...marks.map((mark) => '  ' + mark),
    `  <polygon class="default-mark" points="${markPoints}" transform="${markTurn}">`,
    `    <title>${defaultWords}</title>`,
    '  </polygon>',
    '  <g id="needle" class="needle">',
    `    <polygon points="${needle}"/>`,
    `    <circle class="hub" cx="${cx}" cy="${cy}" r="${DIAL.hubRadius}"/>`,
    '  </g>',
    '</svg>',
  ].join('\n');
}

/**
 * Indents every line of `block` by `spaces` spaces, to set it inside the page's HTML.
 * @param {string} block
 * @param {number} spaces
 * @returns {string}
 */
function indented(block, spaces) {
  const indent = ' '.repeat(spaces);
  return block
    .split('\n')
    .map((line) => indent + line)
    .join('\n');
}

// ---- 5. The page --------------------------------------------------------------------------------

/**
 * Builds the page for one showing of the dial, drawn for `speed`. As in Microsoft's sample, its
 * content security policy allows nothing by default, the extension's own files for styles, and
 * only the script and style element that carry a nonce made for this showing.
 * @param {vscode.Webview} webview
 * @param {vscode.Uri} mediaFolder the extension's media folder
 * @param {number} speed characters a second; 0 means instant
 * @returns {string}
 */
function pageHtml(webview, mediaFolder, speed) {
  // Step 1: the nonce, and the addresses VS Code gives the page's script and styles.
  const nonce = crypto.randomBytes(16).toString('hex');
  const scriptFile = vscode.Uri.joinPath(mediaFolder, 'speed-gauge-page.js');
  const styleFile = vscode.Uri.joinPath(mediaFolder, 'speed-gauge-page.css');
  const scriptUri = webview.asWebviewUri(scriptFile);
  const styleUri = webview.asWebviewUri(styleFile);
  const policy = [
    "default-src 'none'",
    `style-src ${webview.cspSource} 'nonce-${nonce}'`,
    `script-src 'nonce-${nonce}'`,
  ].join('; ');

  // Step 2: how this showing starts: the needle's turn, the band's uncoloured length, the words.
  const instant = speed === 0;
  const uncoloured = instant ? 0 : typing.FASTEST_SPEED - speed;
  const boxText = instant ? 'Instant' : String(speed);
  const bodyClass = instant ? 'instant-speed' : '';

  // Step 3: the page.
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta http-equiv="Content-Security-Policy" content="${policy};">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="${styleUri}" rel="stylesheet">
  <style nonce="${nonce}">
    #needle { transform: rotate(${needleAngle(speed)}deg); }
    #dial-fill { stroke-dashoffset: ${uncoloured}; }
  </style>
  <title>Claude's typing speed</title>
</head>
<body class="${bodyClass}" data-speed="${speed}" data-default-speed="${typing.DEFAULT_SPEED}"
    data-slowest-speed="${typing.SLOWEST_SPEED}" data-fastest-speed="${typing.FASTEST_SPEED}">
  <main class="gauge">
    <div class="dial-box">
${indented(dialSvg(speed), 6)}
      <div class="readout">
        <input id="speed-box" class="speed-box" type="text" inputmode="numeric" value="${boxText}"
            aria-label="Typing speed in characters a second" spellcheck="false" autocomplete="off">
        <div id="speed-unit" class="unit">${unitWords(speed)}</div>
      </div>
    </div>
    <div class="side">
      <div class="buttons">
        <button type="button" data-step="-10" aria-label="10 a second slower">−10</button>
        <button type="button" data-step="-1" aria-label="1 a second slower">−1</button>
        <button type="button" data-step="1" aria-label="1 a second faster">+1</button>
        <button type="button" data-step="10" aria-label="10 a second faster">+10</button>
        <button type="button" id="instant" class="instant-button" aria-pressed="${instant}">
          Instant
        </button>
      </div>
      <p class="hint">Drag the needle, scroll over the dial (Shift: 10 at a time), or type a
        number and press Enter. The small triangle outside the band marks the default,
        ${typing.DEFAULT_SPEED}.</p>
    </div>
  </main>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>
`;
}

// ---- 6. Showing the page, and the speeds it sends -----------------------------------------------

/**
 * Called by VS Code each time the dial's tab is shown. Lets the page run its script and read the
 * media folder only, draws it for the speed set now, and listens to it.
 * @param {vscode.WebviewView} webviewView
 * @param {vscode.Uri} extensionUri the extension's folder
 */
function showGauge(webviewView, extensionUri) {
  // Step 1: the page may run its script, and read nothing outside the media folder.
  const mediaFolder = vscode.Uri.joinPath(extensionUri, 'media');
  webviewView.webview.options = { enableScripts: true, localResourceRoots: [mediaFolder] };

  // Step 2: the page, drawn for the speed set now.
  webviewView.webview.html = pageHtml(webviewView.webview, mediaFolder, typing.typingSpeed());

  // Step 3: its messages, and forgetting the view once VS Code disposes of it.
  gaugeView = webviewView;
  webviewView.webview.onDidReceiveMessage(onPageMessage);
  webviewView.onDidDispose(() => {
    if (gaugeView === webviewView) {
      gaugeView = null;
    }
  });
}

/**
 * Called with each message from the page. Saves the speed of a { type: 'set', speed } message when
 * it is 0 (instant) or a whole number from SLOWEST_SPEED to FASTEST_SPEED, and ignores anything
 * else.
 * @param {*} message
 */
async function onPageMessage(message) {
  if (!message || message.type !== 'set') {
    return;
  }
  const speed = message.speed;
  const inRange = speed >= typing.SLOWEST_SPEED && speed <= typing.FASTEST_SPEED;
  if (Number.isInteger(speed) && (speed === 0 || inRange)) {
    await saveLatest(speed);
  }
}

/**
 * Saves `speed`, one save at a time. A speed that arrives while a save runs waits, and replaces any
 * speed still waiting, so only the newest is saved next.
 * @param {number} speed
 */
async function saveLatest(speed) {
  // Step 1: while a save runs, this speed waits its turn.
  speedToSave = speed;
  if (saving) {
    return;
  }

  // Step 2: save the waiting speed, until none is left.
  saving = true;
  try {
    while (speedToSave !== null) {
      const next = speedToSave;
      speedToSave = null;
      await typing.saveTypingSpeed(next);
    }
  } finally {
    saving = false;
  }
}

/**
 * Sends the page the speed set now, when the dial is shown. Not while the dial's own saves run: the
 * page shows that speed already, and an older speed arriving could pull a moving needle back.
 */
function tellPage() {
  if (!gaugeView || saving) {
    return;
  }
  gaugeView.webview.postMessage({ type: 'speed', speed: typing.typingSpeed() });
}

// ---- 7. Registering -----------------------------------------------------------------------------

/**
 * Registers the dial's view, the speedometer's command and a settings listener. Called by activate
 * in extension.js.
 * @param {vscode.ExtensionContext} context
 * @returns {vscode.Disposable[]} for context.subscriptions
 */
function registerSpeedGauge(context) {
  const provider = {
    resolveWebviewView: (webviewView) => showGauge(webviewView, context.extensionUri),
  };
  const openGauge = () => vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  const onSettingsChanged = (event) => {
    if (event.affectsConfiguration('liveEdit.typingSpeed')) {
      tellPage();
    }
  };
  return [
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider),
    vscode.commands.registerCommand(OPEN_COMMAND, openGauge),
    vscode.workspace.onDidChangeConfiguration(onSettingsChanged),
  ];
}

module.exports = {
  registerSpeedGauge,

  // For test/speed-gauge-test.js and the preview only.
  _test: { pageHtml, needleAngle, dialPoint },
};
