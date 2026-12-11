/**
 * @fileoverview Offline test of media/speed-gauge-page.js (added in 0.9.0), the script inside the
 * typing-speed dial's page: the needle, the wheel, the keys, the box and the buttons.
 *
 * WHY IT EXISTS
 * The dial is how the operator sets the typing speed. These checks prove, without VS Code or a
 * browser, that each control sets the speed it should and sends it once, that speeds stay between
 * 1 and 200 or Instant, and that a speed set elsewhere redraws the dial without being sent back.
 *
 * HOW TO USE IT
 *   node test/speed-gauge-page-test.js
 * Prints one PASS or FAIL line per check, and exits with status 1 if any check failed.
 *
 * HOW IT WORKS
 * 1. Builds a simulated page out of the elements the script looks up, each recording its
 *    listeners, attributes and styles. The simulated dial is drawn at twice its size, 10 px from
 *    the left and 20 px from the top, so pointer positions go through the same conversion into the
 *    dial's units as on screen.
 * 2. Each scenario opens a fresh page at a speed (given), fires one event (when), then checks what
 *    the page shows and what it sent (then), following "Software Engineering at Google",
 *    chapter 12.
 *
 * WHAT IT NEVER DOES
 * It writes no file.
 */
'use strict';
const gauge = require('../media/speed-gauge-page.js');

// ---- 1. A simulated page ------------------------------------------------------------------------

/**
 * On screen, the simulated dial is drawn at twice its size, 10 px from the left and 20 px from the
 * top.
 */
const DIAL_SCALE = 2;
const DIAL_LEFT = 10;
const DIAL_TOP = 20;

/** An element of the simulated page. It records its listeners, attributes, styles and classes. */
class FakeElement {
  constructor() {
    this.listeners = {};
    this.attributes = {};
    this.style = {};
    this.dataset = {};
    this.classes = new Set();
    this.classList = {
      add: (name) => this.classes.add(name),
      remove: (name) => this.classes.delete(name),
      toggle: (name, on) => (on ? this.classes.add(name) : this.classes.delete(name)),
    };
    this.value = '';
    this.textContent = '';
  }

  addEventListener(type, listener) {
    this.listeners[type] = listener;
  }

  setAttribute(name, value) {
    this.attributes[name] = value;
  }

  select() {}

  focus() {}

  /** Fires the event `type` at this element, as the browser would, and returns the event. */
  fire(type, details) {
    const event = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...details,
    };
    this.listeners[type](event);
    return event;
  }
}

/** The simulated dial: an element that can turn screen positions into the dial's units. */
function makeDial() {
  const dial = new FakeElement();
  dial.captured = [];
  dial.setPointerCapture = (pointerId) => dial.captured.push(pointerId);
  dial.createSVGPoint = () => ({
    x: 0,
    y: 0,
    matrixTransform(matrix) {
      return matrix.apply(this);
    },
  });
  dial.getScreenCTM = () => ({
    inverse: () => ({
      apply: (point) => ({
        x: (point.x - DIAL_LEFT) / DIAL_SCALE,
        y: (point.y - DIAL_TOP) / DIAL_SCALE,
      }),
    }),
  });
  return dial;
}

/** Where on screen the dial's point (x, y) is drawn, as a pointer event's clientX and clientY. */
function onScreen(x, y) {
  return { clientX: DIAL_LEFT + DIAL_SCALE * x, clientY: DIAL_TOP + DIAL_SCALE * y };
}

/**
 * Opens a fresh simulated page at `speed`, starts the page's script on it, and returns its parts
 * and the list of messages it sends.
 */
function openPage(speed) {
  const body = new FakeElement();
  body.dataset = {
    speed: String(speed),
    slowestSpeed: '1',
    fastestSpeed: '200',
    defaultSpeed: '40',
  };
  const elements = {
    'dial': makeDial(),
    'needle': new FakeElement(),
    'dial-fill': new FakeElement(),
    'speed-box': new FakeElement(),
    'speed-unit': new FakeElement(),
    'instant': new FakeElement(),
  };
  const stepButtons = ['-10', '-1', '1', '10'].map((step) => {
    const button = new FakeElement();
    button.dataset.step = step;
    return button;
  });
  const document = {
    body,
    activeElement: null,
    getElementById: (id) => elements[id],
    querySelectorAll: (selector) => (selector === '[data-step]' ? stepButtons : []),
  };
  const windowListeners = {};
  const window = {
    addEventListener: (type, listener) => {
      windowListeners[type] = listener;
    },
    requestAnimationFrame: (callback) => callback(),
  };
  const sent = [];
  gauge.startGauge({ document, window }, { postMessage: (message) => sent.push(message) });
  return {
    sent,
    body,
    document,
    dial: elements.dial,
    needle: elements.needle,
    fill: elements['dial-fill'],
    box: elements['speed-box'],
    unit: elements['speed-unit'],
    instant: elements.instant,
    button: (step) => stepButtons.find((button) => button.dataset.step === step),
    receive: (message) => windowListeners.message({ data: message }),
  };
}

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

/** The message the page sends for `speed`. */
function setTo(speed) {
  return { type: 'set', speed };
}

// ---- 2. Scenarios -------------------------------------------------------------------------------

/** The page starts drawn for its speed, and sends nothing. */
function checkStartsAtItsSpeed() {
  // Given and when: a page at 40 (180 × 40 / 200 = 36 degrees; 200 - 40 = 160 uncoloured).
  const page = openPage(40);

  // Then:
  ok('start: the needle points at 40', page.needle.style.transform === 'rotate(36deg)');
  ok('start: the band is coloured up to 40', page.fill.style.strokeDashoffset === '160');
  ok('start: the box shows 40', page.box.value === '40');
  ok('start: the unit', page.unit.textContent === 'characters a second');
  ok('start: the dial tells a screen reader 40', page.dial.attributes['aria-valuenow'] === '40');
  ok('start: Instant is not pressed', page.instant.attributes['aria-pressed'] === 'false');
  ok('start: nothing is sent', same(page.sent, []));
  ok('start: the needle moves smoothly from now on', page.body.classes.has('animated'));
}

/** +10 makes it 10 faster, and sends the new speed. */
function checkPlusTen() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: +10 is clicked.
  page.button('10').fire('click', {});

  // Then:
  ok('+10: 50 is sent', same(page.sent, [setTo(50)]));
  ok('+10: the box shows 50', page.box.value === '50');
  ok('+10: the needle points at 50', page.needle.style.transform === 'rotate(45deg)');
}

/** −1 at 1 stays at 1, and sends nothing. */
function checkMinusOneStopsAtOne() {
  // Given: a page at 1.
  const page = openPage(1);

  // When: −1 is clicked.
  page.button('-1').fire('click', {});

  // Then:
  ok('-1 at 1: nothing is sent', same(page.sent, []));
  ok('-1 at 1: the box still shows 1', page.box.value === '1');
  ok('-1 at 1: the unit is singular', page.unit.textContent === 'character a second');
}

/** +10 at 195 stops at 200. */
function checkPlusTenStopsAt200() {
  // Given: a page at 195.
  const page = openPage(195);

  // When: +10 is clicked.
  page.button('10').fire('click', {});

  // Then:
  ok('+10 at 195: 200 is sent', same(page.sent, [setTo(200)]));
}

/** One wheel step up over the dial is 1 faster, and the panel does not scroll. */
function checkWheelUp() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: one wheel step up.
  const event = page.dial.fire('wheel', { deltaX: 0, deltaY: -100, shiftKey: false });

  // Then:
  ok('wheel up: 41 is sent', same(page.sent, [setTo(41)]));
  ok('wheel up: the panel does not scroll', event.defaultPrevented === true);
}

/** One wheel step down is 1 slower. */
function checkWheelDown() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: one wheel step down.
  page.dial.fire('wheel', { deltaX: 0, deltaY: 100, shiftKey: false });

  // Then:
  ok('wheel down: 39 is sent', same(page.sent, [setTo(39)]));
}

/** With Shift, on a Mac, a wheel step arrives sideways, and is 10 faster. */
function checkShiftWheelOnAMac() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: a wheel step up with Shift, which a Mac reports as sideways movement.
  page.dial.fire('wheel', { deltaX: -100, deltaY: 0, shiftKey: true });

  // Then:
  ok('shift wheel: 50 is sent', same(page.sent, [setTo(50)]));
}

/** A tiny wheel event, as from a trackpad, is still one whole step. */
function checkTinyWheelEvent() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: a wheel event of 2 px.
  page.dial.fire('wheel', { deltaX: 0, deltaY: -2, shiftKey: false });

  // Then:
  ok('tiny wheel: 41 is sent', same(page.sent, [setTo(41)]));
}

/** The dial's keys follow the WAI-ARIA slider pattern. */
function checkDialKeys() {
  // Given: five pages at 40.
  const up = openPage(40);
  const left = openPage(40);
  const pageDown = openPage(40);
  const home = openPage(40);
  const end = openPage(40);

  // When: one key on each.
  up.dial.fire('keydown', { key: 'ArrowUp' });
  left.dial.fire('keydown', { key: 'ArrowLeft' });
  pageDown.dial.fire('keydown', { key: 'PageDown' });
  home.dial.fire('keydown', { key: 'Home' });
  end.dial.fire('keydown', { key: 'End' });

  // Then:
  ok('keys: ↑ is 1 faster', same(up.sent, [setTo(41)]));
  ok('keys: ← is 1 slower', same(left.sent, [setTo(39)]));
  ok('keys: Page Down is 10 slower', same(pageDown.sent, [setTo(30)]));
  ok('keys: Home is the slowest', same(home.sent, [setTo(1)]));
  ok('keys: End is the fastest', same(end.sent, [setTo(200)]));
}

/** Any other key on the dial does nothing, and is left to the browser. */
function checkOtherKeysOnTheDial() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: the key a.
  const event = page.dial.fire('keydown', { key: 'a' });

  // Then:
  ok('other key: nothing is sent', same(page.sent, []));
  ok('other key: left to the browser', event.defaultPrevented === false);
}

/** A number typed into the box and Enter sets it. */
function checkTypingANumber() {
  // Given: a page at 40, and 137 typed into the box.
  const page = openPage(40);
  page.box.value = '137';

  // When: Enter.
  page.box.fire('keydown', { key: 'Enter' });

  // Then:
  ok('typed 137: 137 is sent', same(page.sent, [setTo(137)]));
  ok('typed 137: the box shows 137', page.box.value === '137');
}

/** A number over 200 becomes 200. */
function checkTypingTooMuch() {
  // Given: a page at 40, and 999 typed.
  const page = openPage(40);
  page.box.value = '999';

  // When: Enter.
  page.box.fire('keydown', { key: 'Enter' });

  // Then:
  ok('typed 999: 200 is sent', same(page.sent, [setTo(200)]));
}

/** Words that are not a speed change nothing, and the box shows the speed again. */
function checkTypingNonsense() {
  // Given: a page at 40, and "fast" typed.
  const page = openPage(40);
  page.box.value = 'fast';

  // When: Enter.
  page.box.fire('keydown', { key: 'Enter' });

  // Then:
  ok('typed "fast": nothing is sent', same(page.sent, []));
  ok('typed "fast": the box shows 40 again', page.box.value === '40');
}

/** "instant" typed into the box sets instant. */
function checkTypingInstant() {
  // Given: a page at 40, and "instant" typed.
  const page = openPage(40);
  page.box.value = 'instant';

  // When: Enter.
  page.box.fire('keydown', { key: 'Enter' });

  // Then:
  ok('typed "instant": 0 is sent', same(page.sent, [setTo(0)]));
  ok('typed "instant": the box says Instant', page.box.value === 'Instant');
  ok('typed "instant": the unit says so', page.unit.textContent === 'no typing effect');
  ok('typed "instant": the needle sits at the fast end',
    page.needle.style.transform === 'rotate(180deg)');
  ok('typed "instant": the band is coloured all the way', page.fill.style.strokeDashoffset === '0');
  ok('typed "instant": Instant is pressed', page.instant.attributes['aria-pressed'] === 'true');
  ok('typed "instant": the dial is dimmed', page.body.classes.has('instant-speed'));
}

/** Leaving the box after typing takes the number too. */
function checkLeavingTheBox() {
  // Given: a page at 40, and 75 typed.
  const page = openPage(40);
  page.box.value = '75';

  // When: the box is left, which the browser reports as a change.
  page.box.fire('change', {});

  // Then:
  ok('left the box: 75 is sent', same(page.sent, [setTo(75)]));
}

/** Escape in the box puts the speed back. */
function checkEscapeInTheBox() {
  // Given: a page at 40, and 12 typed.
  const page = openPage(40);
  page.box.value = '12';

  // When: Escape.
  page.box.fire('keydown', { key: 'Escape' });

  // Then:
  ok('escape: the box shows 40 again', page.box.value === '40');
  ok('escape: nothing is sent', same(page.sent, []));
}

/** ↑ and ↓ in the box step by 1, and by 10 with Shift. */
function checkArrowsInTheBox() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: ↑, then Shift and ↓.
  page.box.fire('keydown', { key: 'ArrowUp', shiftKey: false });
  page.box.fire('keydown', { key: 'ArrowDown', shiftKey: true });

  // Then: 41, then 31.
  ok('box arrows: 41, then 31', same(page.sent, [setTo(41), setTo(31)]));
}

/** Instant, and Instant again to go back to the speed before. */
function checkInstantButton() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: Instant, twice.
  page.instant.fire('click', {});
  page.instant.fire('click', {});

  // Then: 0, then 40 again.
  ok('instant button: 0, then back to 40', same(page.sent, [setTo(0), setTo(40)]));
}

/** Slower than instant is the fastest speed, as in 0.8.0. */
function checkSlowerThanInstant() {
  // Given: a page at instant.
  const page = openPage(0);

  // When: −1.
  page.button('-1').fire('click', {});

  // Then:
  ok('-1 at instant: 200 is sent', same(page.sent, [setTo(200)]));
}

/** Dragging the needle sends the first speed, then the one it is let go at. */
function checkDragging() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: pressed straight above the centre, moved at once to the right end, and let go.
  page.dial.fire('pointerdown', { pointerId: 7, ...onScreen(160, 35) });
  const sentWhilePressed = [...page.sent];
  page.dial.fire('pointermove', onScreen(290, 155));
  const sentAfterQuickMove = [...page.sent];
  const needleBeforeLettingGo = page.needle.style.transform;
  page.dial.fire('pointerup', {});

  // Then: 100 at once; the quick move draws 200 but waits; letting go sends 200.
  ok('drag: straight up is 100, sent at once', same(sentWhilePressed, [setTo(100)]));
  ok('drag: the pointer is followed until let go', same(page.dial.captured, [7]));
  ok('drag: a quick move is drawn at once', needleBeforeLettingGo === 'rotate(180deg)');
  ok('drag: a quick move is not sent yet', same(sentAfterQuickMove, [setTo(100)]));
  ok('drag: letting go sends where it stopped', same(page.sent, [setTo(100), setTo(200)]));
  ok('drag: the page knows the drag ended', !page.body.classes.has('dragging'));
}

/** A click without moving sends its speed once. */
function checkClickOnTheDial() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: pressed and let go straight above the centre.
  page.dial.fire('pointerdown', { pointerId: 1, ...onScreen(160, 35) });
  page.dial.fire('pointerup', {});

  // Then:
  ok('click: 100 is sent once', same(page.sent, [setTo(100)]));
}

/** Below the centre line, the nearer end counts. */
function checkBelowTheCentreLine() {
  // Given: two pages at 40.
  const leftSide = openPage(40);
  const rightSide = openPage(40);

  // When: each is pressed below the centre line, one left of the centre and one right.
  leftSide.dial.fire('pointerdown', { pointerId: 1, ...onScreen(100, 180) });
  rightSide.dial.fire('pointerdown', { pointerId: 1, ...onScreen(220, 180) });

  // Then:
  ok('below the line, left: the slowest', same(leftSide.sent, [setTo(1)]));
  ok('below the line, right: the fastest', same(rightSide.sent, [setTo(200)]));
}

/** A speed set elsewhere redraws the dial, and is not sent back. */
function checkSpeedFromElsewhere() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: speed-gauge.js says 80.
  page.receive({ type: 'speed', speed: 80 });

  // Then:
  ok('from elsewhere: the box shows 80', page.box.value === '80');
  ok('from elsewhere: the needle points at 80', page.needle.style.transform === 'rotate(72deg)');
  ok('from elsewhere: nothing is sent back', same(page.sent, []));
}

/** While the needle is dragged, a speed from elsewhere is ignored. */
function checkSpeedFromElsewhereWhileDragging() {
  // Given: a page at 40, pressed straight above the centre (100).
  const page = openPage(40);
  page.dial.fire('pointerdown', { pointerId: 1, ...onScreen(160, 35) });

  // When: speed-gauge.js says 80.
  page.receive({ type: 'speed', speed: 80 });

  // Then:
  ok('while dragging: the box still shows 100', page.box.value === '100');
}

/** While a number is being typed, a speed from elsewhere is ignored. */
function checkSpeedFromElsewhereWhileTyping() {
  // Given: a page at 40, with 13 being typed in the box.
  const page = openPage(40);
  page.document.activeElement = page.box;
  page.box.value = '13';

  // When: speed-gauge.js says 80.
  page.receive({ type: 'speed', speed: 80 });

  // Then:
  ok('while typing: what is being typed stays', page.box.value === '13');
}

/** Other messages are ignored. */
function checkOtherMessages() {
  // Given: a page at 40.
  const page = openPage(40);

  // When: a message of another kind, and one without a number.
  page.receive({ type: 'other', speed: 80 });
  page.receive({ type: 'speed', speed: 'fast' });

  // Then:
  ok('other messages: the box still shows 40', page.box.value === '40');
}

// ---- 3. Running them ----------------------------------------------------------------------------

checkStartsAtItsSpeed();
checkPlusTen();
checkMinusOneStopsAtOne();
checkPlusTenStopsAt200();
checkWheelUp();
checkWheelDown();
checkShiftWheelOnAMac();
checkTinyWheelEvent();
checkDialKeys();
checkOtherKeysOnTheDial();
checkTypingANumber();
checkTypingTooMuch();
checkTypingNonsense();
checkTypingInstant();
checkLeavingTheBox();
checkEscapeInTheBox();
checkArrowsInTheBox();
checkInstantButton();
checkSlowerThanInstant();
checkDragging();
checkClickOnTheDial();
checkBelowTheCentreLine();
checkSpeedFromElsewhere();
checkSpeedFromElsewhereWhileDragging();
checkSpeedFromElsewhereWhileTyping();
checkOtherMessages();
console.log(`${passed} passed, ${failed} failed`);
