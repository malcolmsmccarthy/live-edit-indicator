/**
 * @fileoverview Runs inside the typing-speed dial's page in VS Code's bottom panel (0.9.0). It
 * turns dragging, scrolling, keys, buttons and typing into a typing speed, redraws the dial, and
 * sends each new speed to speed-gauge.js.
 *
 * WHY IT EXISTS
 * The operator asked on 2026-10-14 for a speed selector that is good to look at. speed-gauge.js
 * says why the dial is the homelab's own.
 *
 * WHAT YOU CAN DO ON THE PAGE
 * - Drag the needle, or press anywhere on the dial: the needle follows the pointer.
 * - Scroll over the dial: 1 character a second for each wheel step, 10 with Shift. As in the
 *   established dial controls (roundSlider, webaudio-controls), each wheel event is one step,
 *   whatever its size, so a trackpad moves it faster than a mouse wheel.
 * - With the dial focused (a click or Tab): ↑ or → 1 faster, ↓ or ← 1 slower, Page Up and Page
 *   Down 10, Home the slowest, End the fastest: the keys of the WAI-ARIA slider pattern.
 * - Type into the box under the dial and press Enter, or click away: 1 to 200, or 0 or "instant".
 *   In the box, ↑ and ↓ step by 1, and by 10 with Shift; Escape puts the number back.
 * - −10, −1, +1, +10, and Instant, which goes back to the speed before when pressed again.
 *
 * HOW IT WORKS
 * 1. The page arrives drawn for the current speed, which it also carries in data-speed.
 * 2. Every control calls choose(), which redraws the dial (show) and sends { type: 'set', speed }.
 *    While the needle is dragged, at most one speed is sent every DRAG_SEND_MS, and the speed it
 *    is let go at is always sent.
 * 3. A { type: 'speed', speed } message from speed-gauge.js, sent when the setting changed some
 *    other way, redraws the dial without sending anything back. It is ignored while the needle is
 *    dragged or a number is being typed.
 *
 * WHAT IT NEVER DOES
 * It sends nothing but speeds, and only to speed-gauge.js, through VS Code's postMessage.
 *
 * The WAI-ARIA slider pattern (W3C): https://www.w3.org/WAI/ARIA/apg/patterns/slider/
 * Turning a pointer's place on screen into the dial's units, with getScreenCTM (MDN):
 * https://developer.mozilla.org/en-US/docs/Web/API/SVGGraphicsElement/getScreenCTM
 *
 * CHANGE LOG (newest last)
 * 0.9.0  2026-10-14 16:24 CDT (21:24 UTC)  First version (his ask).
 */
'use strict';

// ---- 1. Numbers this file depends on ------------------------------------------------------------

/** The dial's centre, in its SVG units (DIAL.centerX and DIAL.centerY in speed-gauge.js). */
const CENTER_X = 160;
const CENTER_Y = 155;

/**
 * While the needle is dragged, at most one speed is sent this often, in ms. An estimate, not
 * measured: often enough that typing follows the needle, rarely enough to save few times.
 */
const DRAG_SEND_MS = 150;

/** The small and large steps, in characters a second. */
const SMALL_STEP = 1;
const LARGE_STEP = 10;

/** What the dial's keys do (the WAI-ARIA slider pattern): a step, or 'slowest' or 'fastest'. */
const DIAL_KEYS = new Map([
  ['ArrowUp', SMALL_STEP],
  ['ArrowRight', SMALL_STEP],
  ['ArrowDown', -SMALL_STEP],
  ['ArrowLeft', -SMALL_STEP],
  ['PageUp', LARGE_STEP],
  ['PageDown', -LARGE_STEP],
  ['Home', 'slowest'],
  ['End', 'fastest'],
]);

// ---- 2. Working out speeds ----------------------------------------------------------------------

/**
 * Rounds `value` to a whole number of characters a second, kept between the slowest and fastest.
 * @param {number} value
 * @param {{slowest: number, fastest: number}} limits
 * @returns {number}
 */
function clampSpeed(value, limits) {
  const whole = Math.round(value);
  return Math.min(limits.fastest, Math.max(limits.slowest, whole));
}

/**
 * Works out the speed one step from `speed`, kept between the slowest and fastest. Instant stays
 * instant when made faster, and becomes the fastest speed when made slower, as in 0.8.0.
 * @param {number} speed characters a second; 0 means instant
 * @param {number} step characters a second to add; negative to take away
 * @param {{slowest: number, fastest: number}} limits
 * @returns {number}
 */
function steppedSpeed(speed, step, limits) {
  if (speed === 0) {
    return step > 0 ? 0 : limits.fastest;
  }
  return clampSpeed(speed + step, limits);
}

/**
 * Works out the speed the dial shows at the point (x, y), in the dial's SVG units, by the point's
 * direction from the centre: the left end is 0, the right end the fastest speed. Below the centre
 * line, the nearer end counts.
 * @param {number} x
 * @param {number} y
 * @param {{slowest: number, fastest: number}} limits
 * @returns {number}
 */
function speedAtPoint(x, y, limits) {
  // Step 1: the direction from the centre. SVG's y grows downwards, so up is CENTER_Y - y.
  const right = x - CENTER_X;
  const up = CENTER_Y - y;

  // Step 2: below the centre line, the nearer end.
  if (up < 0) {
    return right < 0 ? limits.slowest : limits.fastest;
  }

  // Step 3: the angle runs from π at the left end to 0 at the right end.
  const angle = Math.atan2(up, right);
  const value = limits.fastest * (1 - angle / Math.PI);
  return clampSpeed(value, limits);
}

/**
 * Reads what was typed into the box: 0 for "0" or "instant", a whole number kept between the
 * slowest and fastest, or null for anything else.
 * @param {string} text
 * @param {{slowest: number, fastest: number}} limits
 * @returns {?number}
 */
function readTypedSpeed(text, limits) {
  const typed = text.trim().toLowerCase();
  if (typed === 'instant' || typed === '0') {
    return 0;
  }
  if (!/^\d+$/.test(typed)) {
    return null;
  }
  return clampSpeed(Number(typed), limits);
}

/**
 * Works out the step one wheel event makes: SMALL_STEP, or LARGE_STEP with Shift; up or away is
 * faster. On a Mac, Shift turns a mouse wheel's movement sideways, so sideways movement counts when
 * there is none up or down.
 * @param {{deltaX: number, deltaY: number, shiftKey: boolean}} event
 * @returns {number} 0 when the event did not move
 */
function wheelStep(event) {
  const movement = event.deltaY !== 0 ? event.deltaY : event.deltaX;
  if (movement === 0) {
    return 0;
  }
  const size = event.shiftKey ? LARGE_STEP : SMALL_STEP;
  return movement < 0 ? size : -size;
}

/**
 * Works out how far the needle is turned, in degrees clockwise from 0 (left) to 180 (the fastest
 * speed, right). Instant is shown at the fastest end. speed-gauge.js works it out the same way.
 * @param {number} speed characters a second; 0 means instant
 * @param {{fastest: number}} limits
 * @returns {number} rounded to 0.1 degree
 */
function needleAngle(speed, limits) {
  const shown = speed === 0 ? limits.fastest : speed;
  const angle = (180 * shown) / limits.fastest;
  return Math.round(angle * 10) / 10;
}

/**
 * Words the unit under the number, as speed-gauge.js does.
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

// ---- 3. The page --------------------------------------------------------------------------------

/**
 * Connects the page's controls: reads the speed the page arrived with, redraws the dial for every
 * new speed, and sends each new speed through `vscodeApi`.
 * @param {{document: Document, window: Window}} page
 * @param {{postMessage: function(*)}} vscodeApi what acquireVsCodeApi() gives the page
 */
function startGauge(page, vscodeApi) {
  // Step 1: the page's parts, its limits, and the speed it arrived with.
  const document = page.document;
  const body = document.body;
  const dial = document.getElementById('dial');
  const needle = document.getElementById('needle');
  const fill = document.getElementById('dial-fill');
  const box = document.getElementById('speed-box');
  const unit = document.getElementById('speed-unit');
  const instantButton = document.getElementById('instant');
  const limits = {
    slowest: Number(body.dataset.slowestSpeed),
    fastest: Number(body.dataset.fastestSpeed),
    defaultSpeed: Number(body.dataset.defaultSpeed),
  };
  let speed = Number(body.dataset.speed);
  let speedBeforeInstant = speed === 0 ? limits.defaultSpeed : speed;
  let sentSpeed = speed; // the speed speed-gauge.js last heard of
  let lastSentAt = 0;
  let dragging = false;

  // Step 2: drawing a speed (show), sending it (send), and choosing it, which does both.
  const boxText = (value) => (value === 0 ? 'Instant' : String(value));
  const show = (newSpeed) => {
    speed = newSpeed;
    const instant = speed === 0;
    if (!instant) {
      speedBeforeInstant = speed;
    }
    needle.style.transform = `rotate(${needleAngle(speed, limits)}deg)`;
    fill.style.strokeDashoffset = String(instant ? 0 : limits.fastest - speed);
    box.value = boxText(speed);
    unit.textContent = unitWords(speed);
    dial.setAttribute('aria-valuenow', String(instant ? limits.fastest : speed));
    dial.setAttribute('aria-valuetext', instant ? 'Instant' : `${speed} ${unitWords(speed)}`);
    instantButton.setAttribute('aria-pressed', String(instant));
    body.classList.toggle('instant-speed', instant);
  };
  const send = () => {
    if (speed === sentSpeed) {
      return;
    }
    sentSpeed = speed;
    lastSentAt = Date.now();
    vscodeApi.postMessage({ type: 'set', speed });
  };
  const choose = (newSpeed) => {
    if (newSpeed !== speed) {
      show(newSpeed);
    }
    if (!dragging || Date.now() - lastSentAt >= DRAG_SEND_MS) {
      send();
    }
  };

  // Step 3: dragging the needle, or pressing anywhere on the dial. getScreenCTM turns the
  // pointer's place on screen into the dial's units, however large VS Code draws the dial.
  const speedAtPointer = (event) => {
    const point = dial.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const onDial = point.matrixTransform(dial.getScreenCTM().inverse());
    return speedAtPoint(onDial.x, onDial.y, limits);
  };
  const stopDragging = () => {
    if (!dragging) {
      return;
    }
    dragging = false;
    body.classList.remove('dragging');
    send();
  };
  dial.addEventListener('pointerdown', (event) => {
    dragging = true;
    dial.setPointerCapture(event.pointerId);
    dial.focus();
    body.classList.add('dragging');
    choose(speedAtPointer(event));
  });
  dial.addEventListener('pointermove', (event) => {
    if (dragging) {
      choose(speedAtPointer(event));
    }
  });
  dial.addEventListener('pointerup', stopDragging);
  dial.addEventListener('pointercancel', stopDragging);

  // Step 4: the wheel over the dial. The panel must not scroll instead, hence passive: false.
  const onWheel = (event) => {
    event.preventDefault();
    const step = wheelStep(event);
    if (step !== 0) {
      choose(steppedSpeed(speed, step, limits));
    }
  };
  dial.addEventListener('wheel', onWheel, { passive: false });

  // Step 5: the dial's keys.
  dial.addEventListener('keydown', (event) => {
    const action = DIAL_KEYS.get(event.key);
    if (action === undefined) {
      return;
    }
    event.preventDefault();
    if (action === 'slowest') {
      choose(limits.slowest);
    } else if (action === 'fastest') {
      choose(limits.fastest);
    } else {
      choose(steppedSpeed(speed, action, limits));
    }
  });

  // Step 6: the box. Enter, or leaving the box, takes what was typed; Escape puts the speed back;
  // ↑ and ↓ step.
  const takeTyped = () => {
    const typed = readTypedSpeed(box.value, limits);
    if (typed !== null) {
      choose(typed);
    }
    box.value = boxText(speed);
  };
  box.addEventListener('focus', () => box.select());
  box.addEventListener('change', takeTyped);
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      takeTyped();
      box.select();
    } else if (event.key === 'Escape') {
      box.value = boxText(speed);
      box.select();
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const size = event.shiftKey ? LARGE_STEP : SMALL_STEP;
      const step = event.key === 'ArrowUp' ? size : -size;
      choose(steppedSpeed(speed, step, limits));
    }
  });

  // Step 7: the buttons. Instant, pressed again, goes back to the speed before it.
  for (const button of document.querySelectorAll('[data-step]')) {
    const step = Number(button.dataset.step);
    button.addEventListener('click', () => choose(steppedSpeed(speed, step, limits)));
  }
  instantButton.addEventListener('click', () => choose(speed === 0 ? speedBeforeInstant : 0));

  // Step 8: a speed set some other way, from speed-gauge.js. It is not sent back, and is ignored
  // while the needle is dragged or a number is being typed in the box.
  page.window.addEventListener('message', (event) => {
    const message = event.data;
    const typingInBox = document.activeElement === box;
    if (!message || message.type !== 'speed' || !Number.isFinite(message.speed)) {
      return;
    }
    if (dragging || typingInBox) {
      return;
    }
    sentSpeed = message.speed;
    show(message.speed);
  });

  // Step 9: draw the speed the page arrived with, then let the needle move smoothly from the next
  // frame on, so that the first drawing does not swing in from 0.
  show(speed);
  page.window.requestAnimationFrame(() => body.classList.add('animated'));
}

// ---- 4. Starting --------------------------------------------------------------------------------

// In the page, VS Code supplies acquireVsCodeApi. The tests load this file in Node instead, and use
// its parts (test/speed-gauge-page-test.js).
if (typeof module === 'object' && module.exports) {
  module.exports = {
    startGauge,
    clampSpeed,
    steppedSpeed,
    speedAtPoint,
    readTypedSpeed,
    wheelStep,
    needleAngle,
  };
} else {
  startGauge({ document, window }, acquireVsCodeApi());
}
