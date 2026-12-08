/*!
 * nspanel-cards - Lovelace cards built for the Sonoff NSPanel Pro:
 * the Pro 86 (3.95" 480x480, PX30) and the Pro 120 (4.7" 750x1334, RK3326S).
 * Same Mali-G31, same 2 GB, same Android 8.1 - so every performance rule below
 * holds on both. The 120 is bigger in every direction once density is taken
 * into account, and it rotates.
 *
 * Cards in this bundle:
 *   custom:nspanel-light-card    brightness, drag anywhere, long-press for more
 *   custom:nspanel-cover-card    position, drag anywhere, long-press for more
 *   custom:nspanel-climate-card  target temperature, same gestures, modes in the sheet
 *   custom:nspanel-media-card    volume on the drag, transport on the face
 *   custom:nspanel-button-card   scenes/scripts/automations, with real press feedback
 *   custom:nspanel-sensor-card   one reading, large
 *   custom:nspanel-sensors-card  two to four readings side by side
 *   custom:nspanel-status-card   doors/windows/locks; quiet unless something is wrong
 *   custom:nspanel-weather-card  current conditions and a short forecast
 *   custom:nspanel-clock-card    time, date, and an optional line from any entity
 *   custom:nspanel-probe-card    diagnostics - viewport, WebView, CSS support
 *
 * Why this exists: HA's stock sliders and the usual card packs are built for
 * phones with a fast WebView. The NSPanel Pro 86 is a 2018-class Rockchip PX30
 * with 2 GB of RAM and a Mali-G31, so this bundle is written to a strict budget:
 *
 *   - no framework, no LitElement, no dependencies
 *   - the DOM is built once; updates only touch CSS custom properties,
 *     transforms and textContent
 *   - during a drag NO service calls are sent and NO transitions run, so the
 *     fill tracks your finger at compositor speed
 *   - hass updates are diffed down to the attributes each card actually uses
 *   - nothing animates except transform and opacity; no blur, no box-shadow
 *     transitions, no continuous animation
 *
 * Browser baseline: Chromium 108 (the minimum the HA Companion app needs on
 * Android 8.1). That rules out color-mix() and CSS nesting; everything else -
 * flex gap, aspect-ratio, :has, container queries, dvh - is fair game, but this
 * file avoids them where a cheaper construct does the same job.
 *
 * Gestures, and why they are what they are:
 *   tap          toggle
 *   drag up/down adjust, relative to the current value
 *   long-press   full-screen control surface
 *
 * Horizontal drags are deliberately released back to the page on the first
 * move, so a swipe card wrapping these cards keeps working. See _onMove.
 * A light or media card with fill_direction: horizontal swaps the two: it
 * adjusts on a sideways drag and releases the vertical one, so a page has to be
 * swiped from somewhere other than that card.
 */

const NSPANEL_VERSION = '0.31.0';

console.info(
  `%c NSPANEL-CARDS %c v${NSPANEL_VERSION} `,
  'color:#0b0d10;background:#ffb74a;font-weight:700;border-radius:3px 0 0 3px;padding:2px 6px',
  'color:#ffb74a;background:#0b0d10;border-radius:0 3px 3px 0;padding:2px 6px'
);

/* ================================================================== *
 * helpers
 * ================================================================== */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

function fireEvent(node, type, detail, options) {
  const o = options || {};
  const event = new Event(type, {
    bubbles: o.bubbles === undefined ? true : o.bubbles,
    cancelable: !!o.cancelable,
    composed: o.composed === undefined ? true : o.composed,
  });
  event.detail = detail === undefined ? {} : detail;
  node.dispatchEvent(event);
  return event;
}

/* The companion app turns this into a real vibration. Silent no-op elsewhere. */
function haptic(node, kind) {
  fireEvent(node, 'haptic', kind || 'light');
}

/* One accent in, two translucent stops out. Kept in JS rather than color-mix()
   because the Chromium 108 baseline predates it. */
function tintStops(hex) {
  const h = String(hex).trim().replace('#', '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  const r = parseInt(full.slice(0, 2), 16) || 255;
  const g = parseInt(full.slice(2, 4), 16) || 183;
  const b = parseInt(full.slice(4, 6), 16) || 74;
  return {
    strong: `rgba(${r},${g},${b},.62)`,
    weak: `rgba(${r},${g},${b},.34)`,
  };
}

/* A light's own colour, made safe to put white text on.
 *
 * The fill is a tint over a dark card, and the card's text sits on top of it.
 * Raw bulb colours break that at both ends: a white or pale light washes the
 * fill out until the text disappears into it, and a saturated blue or deep red
 * is so dark it vanishes against the card instead. So the colour is pulled
 * into a usable luminance band - scaled down when it is too bright, mixed
 * toward white when it is too dark. Hue survives, which is the part that
 * matters: a blue lamp still reads blue.
 */
function readableTint(rgb) {
  let r = clamp(rgb[0], 0, 255);
  let g = clamp(rgb[1], 0, 255);
  let b = clamp(rgb[2], 0, 255);
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (lum > 170) {
    const k = 170 / lum;
    r *= k; g *= k; b *= k;
  } else if (lum < 70) {
    // Scaling up cannot help a colour that is already at full channel, so lift
    // it toward white instead. That desaturates, which is the right trade for
    // a deep blue on a near-black card.
    const k = (70 - lum) / (255 - lum);
    r += (255 - r) * k; g += (255 - g) * k; b += (255 - b) * k;
  }
  return [Math.round(r), Math.round(g), Math.round(b)];
}

function isOn(stateObj) {
  return !!stateObj && stateObj.state !== 'off' && stateObj.state !== 'closed' &&
    stateObj.state !== 'unavailable' && stateObj.state !== 'unknown';
}

function isBroken(stateObj) {
  return !stateObj || stateObj.state === 'unavailable' || stateObj.state === 'unknown';
}

function friendly(stateObj, entityId) {
  return (stateObj && stateObj.attributes && stateObj.attributes.friendly_name) ||
    (entityId ? entityId.split('.')[1].replace(/_/g, ' ') : '');
}

/* Shared design tokens. One string, injected into every shadow root, so the
   browser parses it once per card rather than once per rule. */
/* `radius`: the card's corner, 0-40 px (22 is the design's). The rounded
   things inside a card - icon box, plates, chips, buttons, album art - scale
   with it through --ns-rk, so a button never ends up rounder than the card
   around it. Set on the host, where an inline style outranks :host. */
function applyRadius(host, cfg) {
  const n = Number(cfg.radius);
  const r = cfg.radius == null || cfg.radius === '' || isNaN(n) ? 22 : clamp(n, 0, 40);
  host.style.setProperty('--ns-radius', r + 'px');
  host.style.setProperty('--ns-rk', String(r / 22));
}

const BASE_CSS = `
:host {
  --ns-ground: #0b0d10;
  --ns-surface: #16191f;
  --ns-surface-2: #1e232b;
  --ns-line: rgba(255,255,255,.09);
  --ns-text: #f2f4f7;
  --ns-muted: #98a1b0;
  --ns-accent: #ffb74a;
  --ns-accent-dim: rgba(255,183,74,.16);
  --ns-radius: 22px;
  --ns-danger: #f87171;
  display: block;
}
* { box-sizing: border-box; }
/* Every block below sets display, and a class rule outranks the UA sheet's
   [hidden] { display: none } - so without this, setting .hidden on a flex
   element does nothing at all. */
[hidden] { display: none !important; }
.card {
  position: relative;
  display: block;
  width: 100%;
  height: var(--ns-height, 200px);
  border-radius: var(--ns-radius);
  overflow: hidden;
  background: var(--ns-surface);
  color: var(--ns-text);
  font-family: Roboto, system-ui, -apple-system, "Segoe UI", sans-serif;
  -webkit-tap-highlight-color: transparent;
  user-select: none;
  -webkit-user-select: none;
  /* the browser keeps horizontal panning (swipe cards); we take the vertical */
  touch-action: pan-x;
  cursor: pointer;
}
.card.unavailable { opacity: .45; }

/* the fill is a solid block that slides - compositor only, never repainted */
.fillwrap {
  position: absolute;
  inset: 0;
  overflow: hidden;
  border-radius: inherit;
}
.fill {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 100%;
  /* A tint, not a floodlight. A solid accent block forces the text above and
     below the boundary into opposite contrast requirements and one of them
     always loses; a tint keeps light text readable across the whole card. */
  background: linear-gradient(180deg,
    var(--ns-fill-strong, rgba(255,183,74,.62)) 0%,
    var(--ns-fill-weak, rgba(255,183,74,.34)) 100%);
  opacity: var(--ns-fill-opacity, 1);
  transform: translate3d(0, calc((1 - var(--ns-fill, 0)) * 100%), 0);
  transition: transform .18s cubic-bezier(.22,.61,.36,1), opacity .18s linear;
  will-change: transform;
}
/* the level itself, unmistakable at arm's length */
.fill::after {
  content: '';
  position: absolute;
  left: 0; right: 0; top: 0;
  height: 3px;
  background: var(--ns-accent);
}
.fill.from-top::after { top: auto; bottom: 0; }
.card.dragging .fill { transition: none; }
.fill.from-top {
  transform: translate3d(0, calc(var(--ns-fill, 0) * -100%), 0);
}
/* fill_direction: horizontal (light card). The same block, sliding in from the
   left, with the level line on its right edge and the strong end of the tint
   at that edge, as the vertical fill has it at its top. The card takes the
   horizontal drag, so the browser may only pan vertically over it. */
.card.horizontal { touch-action: pan-y; }
.card.horizontal .fill {
  background: linear-gradient(270deg,
    var(--ns-fill-strong, rgba(255,183,74,.62)) 0%,
    var(--ns-fill-weak, rgba(255,183,74,.34)) 100%);
  transform: translate3d(calc((var(--ns-fill, 0) - 1) * 100%), 0, 0);
}
.card.horizontal .fill::after {
  left: auto; right: 0; top: 0; bottom: 0;
  width: 3px;
  height: auto;
}
/* the cover's blind, sideways: it comes in from the left and covers 1 - value
   of the card, so at 62% open the left 38% is blind */
.card.horizontal .fill.from-top {
  transform: translate3d(calc(var(--ns-fill, 0) * -100%), 0, 0);
}
/* fill_style: solid (light card). The accent as it was given, fully opaque.
   The tint above is translucent over the dark card, which shifts a chosen
   colour - a yellow comes out olive - so this is for someone who picked the
   colour and wants exactly it, readability of the text on top being theirs. */
.card.solid .fill { background: var(--ns-accent); }

.content {
  position: relative;
  height: 100%;
  padding: 18px 20px;
  text-shadow: 0 1px 3px rgba(0,0,0,.45);
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  pointer-events: none;
}
.row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.icon {
  width: 52px;
  height: 52px;
  border-radius: calc(var(--ns-rk, 1) * 16px);
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255,255,255,.10);
  color: var(--ns-text);
  flex: none;
}
.card.on .icon { background: rgba(255,255,255,.16); }
.icon ha-icon { --mdc-icon-size: 30px; }
.value {
  font-size: 40px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  padding-top: 4px;
}
.value small { font-size: 20px; font-weight: 600; opacity: .65; margin-left: 2px; }
.name {
  font-size: 22px;
  font-weight: 600;
  line-height: 28px;
  letter-spacing: -0.01em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub {
  font-size: 15px;
  font-weight: 500;
  line-height: 20px;
  color: rgba(255,255,255,.72);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* A horizontal fill sweeps through the text from the side, so the name sits
   beside the icon instead of under it, and the row is centred in the height
   the presets leave over. */
.card.horizontal .row { flex: 1; min-height: 0; align-items: center; }
/* min-height: 0 lets the row be smaller than its plates. On a low card (height
   80 leaves 44px inside the padding for a 56px plate) the row then stays put
   and the plates overflow it evenly up and down, so they sit on the card's
   centre line instead of hanging off the top padding. A card too low for the
   presets as well leaves them out (see _build). */
.hlabel { min-width: 0; }
/* Plates in the card's own colour, sized to their content, under the icon +
   name and under the value: the fill runs straight through this text, and with
   a solid fill in a light colour white text on it is unreadable. Over the empty
   part of the card they match it and cannot be seen. */
.hplate {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 8px 16px 8px 8px;
  border-radius: calc(var(--ns-rk, 1) * 20px);
  background: var(--ns-surface);
}
.card.horizontal .value {
  flex: none;
  padding: 8px 12px;
  border-radius: calc(var(--ns-rk, 1) * 16px);
  background: var(--ns-surface);
}
.card.horizontal .value:empty { display: none; }

/* The light card's look options. show_icon: false drops the icon box (the
   value keeps its corner); text_background: false drops the plates, so the
   text sits on the fill with only its shadow; text_color recolours the name,
   state and value - not the icon, which says on or off. */
.card.noicon .icon { display: none; }
.card.noicon .row > .value { margin-left: auto; }
.card.noicon .hplate { padding-left: 16px; }
.card.noplates .hplate,
.card.noplates.horizontal .value { background: none; }
.card.noplates .hplate { padding-left: 0; }
.card.noplates.horizontal .value { padding-right: 0; }
.card.tcol .name, .card.tcol .value { color: var(--ns-tc); }
.card.tcol .sub { color: var(--ns-tc); opacity: .72; }
/* show_state: false - no state line under the name; the fill says the level */
.card.nostate .sub { display: none; }

/* text_color: auto. The text is drawn twice: white as always, and a dark copy
   inside a box that covers exactly what the fill covers, so the text turns
   dark where it crosses the fill and stays white over the empty card. Both
   move by transform alone - the box slides like the fill, the copy inside it
   slides back by the same amount so the letters stay put - so a drag costs
   two compositor transforms and no repaint, as the fill itself does. */
.mclip {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
  opacity: var(--ns-fill-opacity, 1);
  transform: translate3d(0, calc((1 - var(--ns-fill, 0)) * 100%), 0);
  transition: transform .18s cubic-bezier(.22,.61,.36,1), opacity .18s linear;
  will-change: transform;
}
.mclip > .content {
  position: absolute;
  inset: 0;
  color: var(--ns-dark, #141414);
  text-shadow: none;
  transform: translate3d(0, calc((var(--ns-fill, 0) - 1) * 100%), 0);
  transition: transform .18s cubic-bezier(.22,.61,.36,1);
  will-change: transform;
}
.mclip.from-top { transform: translate3d(0, calc(var(--ns-fill, 0) * -100%), 0); }
.mclip.from-top > .content { transform: translate3d(0, calc(var(--ns-fill, 0) * 100%), 0); }
.card.horizontal .mclip { transform: translate3d(calc((var(--ns-fill, 0) - 1) * 100%), 0, 0); }
.card.horizontal .mclip > .content { transform: translate3d(calc((1 - var(--ns-fill, 0)) * 100%), 0, 0); }
.card.horizontal .mclip.from-top { transform: translate3d(calc(var(--ns-fill, 0) * -100%), 0, 0); }
.card.horizontal .mclip.from-top > .content { transform: translate3d(calc(var(--ns-fill, 0) * 100%), 0, 0); }
.card.dragging .mclip, .card.dragging .mclip > .content { transition: none; }
/* the white text's shadow would show as a dark halo round the dark letters;
   over the empty card it is not needed */
.card.tsplit .content { text-shadow: none; }
/* only the words: icons, art, buttons and plates are the white layer's */
.mclip .icon, .mclip .art, .mclip .presets, .mclip .chip, .mclip button { visibility: hidden; }
.mclip .hplate, .mclip .value { background: none; }
.mclip .name, .mclip .value { color: inherit; }
.mclip .sub { color: inherit; opacity: .72; }

.presets {
  display: flex;
  gap: 8px;
  margin-top: 12px;
  pointer-events: auto;
}
.chip {
  flex: 1 1 0;
  min-width: 0;
  height: 56px;
  border: 0;
  border-radius: calc(var(--ns-rk, 1) * 14px);
  background: rgba(0,0,0,.28);
  color: #fff;
  font-family: inherit;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 6px;
  transition: transform .1s ease-out;
}
.chip:active { transform: scale(.94); }
.chip { background: rgba(0,0,0,.34); }
.card:not(.on) .chip { background: rgba(255,255,255,.10); }

.badge {
  position: absolute;
  top: 12px;
  right: 14px;
  font-size: 13px;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
  color: var(--ns-danger);
  pointer-events: none;
}
`;

/* ================================================================== *
 * Full-screen control sheet
 *
 * Lives on document.body, not inside the card, so no ancestor overflow or
 * transform can clip it. One instance is reused for every card on the panel.
 * ================================================================== */

const SHEET_CSS = `
:host {
  position: fixed;
  inset: 0;
  z-index: 10000;
  overflow: hidden;
  display: block;
  font-family: Roboto, system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #f2f4f7;
  --ns-accent: #ffb74a;
}
* { box-sizing: border-box; }
.scrim {
  position: absolute;
  inset: 0;
  background: #0b0d10;
  opacity: 0;
  transition: opacity .16s linear;
}
.scrim.in { opacity: 1; }
.wrap {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  padding: 16px;
  gap: 14px;
  opacity: 0;
  transform: translate3d(0, 12px, 0);
  transition: opacity .18s linear, transform .18s cubic-bezier(.22,.61,.36,1);
}
.wrap.in { opacity: 1; transform: none; }
.head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: none;
}
.title { font-size: 22px; font-weight: 700; letter-spacing: -0.01em; flex: 1; min-width: 0;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.state { font-size: 15px; color: #98a1b0; font-weight: 500; }
.x {
  width: 56px; height: 56px; flex: none;
  border: 0; border-radius: 18px;
  background: rgba(255,255,255,.10);
  color: #fff;
  font-size: 26px; line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
}
.x:active { transform: scale(.94); }

.body { flex: 1; display: flex; gap: 14px; min-height: 0; }
[hidden] { display: none !important; }
.track {
  position: relative;
  flex: 1;
  border-radius: 24px;
  overflow: hidden;
  background: rgba(255,255,255,.08);
  touch-action: none;
  cursor: pointer;
}
.tfill {
  position: absolute;
  left: 0; right: 0; top: 0;
  height: 100%;
  background: var(--ns-accent);
  opacity: .8;
  transform: translate3d(0, calc((1 - var(--ns-fill, 0)) * 100%), 0);
  transition: transform .16s cubic-bezier(.22,.61,.36,1);
}
.track.dragging .tfill { transition: none; }
.tfill.from-top { transform: translate3d(0, calc(var(--ns-fill, 0) * -100%), 0); }
/* with two tracks (a cover's position and tilt) each says which it is */
.tlab {
  position: absolute;
  left: 0; right: 0; top: 14px;
  text-align: center;
  font-size: 15px;
  font-weight: 600;
  color: rgba(255,255,255,.78);
  text-shadow: 0 1px 4px rgba(0,0,0,.55);
  pointer-events: none;
}
.tlab:empty { display: none; }
.tval {
  position: absolute;
  left: 0; right: 0; bottom: 18px;
  text-align: center;
  font-size: 46px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  pointer-events: none;
  color: #ffffff;
  text-shadow: 0 2px 8px rgba(0,0,0,.55);
}
/* a muted player: the volume is still shown, in grey */
:host(.muted) .tval { color: #8e939b; }
.steps { display: flex; flex-direction: column; gap: 14px; flex: none; width: 96px; }
.step.on { background: var(--ns-accent); color: #0b0d10; }
.step {
  flex: 1;
  border: 0;
  border-radius: 22px;
  background: rgba(255,255,255,.10);
  color: #fff;
  font-size: 34px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  transition: transform .1s ease-out;
}
.step:active { transform: scale(.95); }
.step ha-icon { --mdc-icon-size: 40px; }

.actions { display: flex; gap: 10px; flex: none; }
.act {
  flex: 1 1 0;
  min-width: 0;
  height: 76px;
  border: 0;
  border-radius: 20px;
  background: rgba(255,255,255,.10);
  color: #fff;
  font-family: inherit;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: -0.01em;
  cursor: pointer;
  touch-action: manipulation;
  -webkit-tap-highlight-color: transparent;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  overflow: hidden;
  padding: 0 6px;
  transition: transform .1s ease-out;
}
.act:active { transform: scale(.95); }
.act.primary { background: var(--ns-accent); color: #14161a; }
.act ha-icon { --mdc-icon-size: 28px; }
`;

class NsSheet extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>${SHEET_CSS}</style>
      <div class="scrim"></div>
      <div class="wrap">
        <div class="head">
          <div style="flex:1;min-width:0">
            <div class="title"></div>
            <div class="state"></div>
          </div>
          <button class="x" aria-label="Close">&#10005;</button>
        </div>
        <div class="body">
          <div class="track main">
            <div class="tfill"></div><div class="tlab"></div><div class="tval"></div>
          </div>
          <div class="track tilt" hidden>
            <div class="tfill"></div><div class="tlab"></div><div class="tval"></div>
          </div>
          <div class="steps">
            <button class="step top" hidden></button>
            <button class="step up" aria-label="Increase">+</button>
            <button class="step down" aria-label="Decrease">&minus;</button>
          </div>
        </div>
        <div class="actions"></div>
      </div>
    `;
    this._scrim = this.shadowRoot.querySelector('.scrim');
    this._wrap = this.shadowRoot.querySelector('.wrap');
    this._title = this.shadowRoot.querySelector('.title');
    this._state = this.shadowRoot.querySelector('.state');
    this._track = this.shadowRoot.querySelector('.track.main');
    this._tfill = this._track.querySelector('.tfill');
    this._tval = this._track.querySelector('.tval');
    this._tlab = this._track.querySelector('.tlab');
    this._tilt = this.shadowRoot.querySelector('.track.tilt');
    this._tiltVal = this._tilt.querySelector('.tval');
    this._tiltFill = this._tilt.querySelector('.tfill');
    this._tiltLab = this._tilt.querySelector('.tlab');
    this._top = this.shadowRoot.querySelector('.step.top');
    this._up = this.shadowRoot.querySelector('.up');
    this._down = this.shadowRoot.querySelector('.down');
    this._active = { main: false, tilt: false };
    this._actions = this.shadowRoot.querySelector('.actions');

    this.shadowRoot.querySelector('.x').addEventListener('click', () => this.close());
    this._scrim.addEventListener('click', () => this.close());
    // The two side buttons are +/- steps unless the card hands over actions for
    // them (stepUp / stepDown): a cover with tilt makes them tilt open / close.
    const side = (key, sign) => () => {
      const a = this._opts[key];
      if (a) { haptic(this, 'light'); a.run(); } else this._step(sign * this._opts.step);
    };
    this._up.addEventListener('click', side('stepUp', +1));
    // A third, above them, only when the card hands one over: the media card's
    // mute, which lights up while the player is muted.
    this._top.addEventListener('click', () => {
      const a = this._opts.stepTop;
      if (a) { haptic(this, 'light'); a.run(); }
    });
    this._down.addEventListener('click', side('stepDown', -1));

    this._bindTrack(this._track, 'main');
    this._bindTrack(this._tilt, 'tilt');
  }

  /* opts: {title, state, value 0..1, fromTop, step, accent, onInput(v), onCommit(v),
            onTap(), muted, owner, label, actions:[{label, icon, primary, run}],
            stepUp / stepDown: {icon, label, run} in place of the +/- steps,
            stepTop: {icon, label, run, on} - a third button above them,
            tilt: {value 0..1, label, fromTop, onInput(v), onCommit(v)} - a second track } */
  open(opts) {
    this._opts = Object.assign({ step: 5, fromTop: false, accent: '#ffb74a' }, opts);
    this._owner = opts.owner || null;
    this._tfill.classList.toggle('from-top', !!this._opts.fromTop);
    this._actionsShown = null;
    this._sideShown = null;
    this._show(this._opts, true);

    const host = (window.NsPanelCards && window.NsPanelCards.sheetHost) || document.body;
    if (this.parentNode !== host) {
      this.style.position = host === document.body ? 'fixed' : 'absolute';
      host.appendChild(this);
    }
    // one frame so the transition has a starting point to run from
    requestAnimationFrame(() => {
      this._scrim.classList.add('in');
      this._wrap.classList.add('in');
    });
  }

  ownedBy(card) { return !!this._owner && this._owner === card && !!this.parentNode; }

  /* The owning card's fresh options, on every render of that card while the
     sheet is open. The value is left alone under a finger on the track, so an
     incoming state can never pull it away mid-drag. */
  update(opts) {
    Object.assign(this._opts, opts);
    this._show(this._opts, !this._active.main);
  }

  _show(opts, withValue) {
    if (opts.accent !== this._accentShown) {
      this._accentShown = opts.accent;
      this.style.setProperty('--ns-accent', opts.accent);
    }
    this._title.textContent = opts.title || '';
    this._state.textContent = opts.state || '';
    this.classList.toggle('muted', !!opts.muted);
    if (withValue) this.setValue(opts.value);

    const tilt = opts.tilt || null;
    this._tilt.hidden = !tilt;
    this._tiltFill.classList.toggle('from-top', !!(tilt && tilt.fromTop));
    this._tlab.textContent = tilt ? (opts.label || '') : '';
    this._tiltLab.textContent = tilt ? (tilt.label || '') : '';
    if (tilt && !this._active.tilt) this._setTilt(tilt.value);

    const sideStamp = [opts.stepUp, opts.stepDown, opts.stepTop]
      .map((a) => (a ? `${a.icon}|${a.label || ''}|${a.on ? 1 : 0}` : '')).join(';');
    if (sideStamp !== this._sideShown) {
      this._sideShown = sideStamp;
      [[this._up, opts.stepUp, '+', 'Increase'], [this._down, opts.stepDown, '\u2212', 'Decrease']]
        .forEach(([el, a, text, label]) => {
          el.innerHTML = a ? `<ha-icon icon="${a.icon}"></ha-icon>` : text;
          el.setAttribute('aria-label', a ? (a.label || label) : label);
        });
      const top = opts.stepTop;
      this._top.hidden = !top;
      this._top.classList.toggle('on', !!(top && top.on));
      if (top) {
        this._top.innerHTML = `<ha-icon icon="${top.icon}"></ha-icon>`;
        this._top.setAttribute('aria-label', top.label || '');
      }
    }

    // Rebuilt only when what they say changes (play -> pause), not per render.
    const acts = opts.actions || [];
    const stamp = acts.map((a) => `${a.label}|${a.icon}|${a.primary ? 1 : 0}`).join(';');
    if (stamp === this._actionsShown) return;
    this._actionsShown = stamp;
    this._actions.innerHTML = '';
    acts.forEach((a) => {
      const b = document.createElement('button');
      b.className = 'act' + (a.primary ? ' primary' : '');
      b.innerHTML = (a.icon ? `<ha-icon icon="${a.icon}"></ha-icon>` : '') +
        `<span>${a.label}</span>`;
      b.addEventListener('click', () => {
        haptic(this, 'light');
        // No action closes the sheet: it updates in place, so the result of a
        // tap shows here, and a wrong tap is one more tap to undo - not a
        // long-press to come back. The X and the scrim close it.
        a.run();
      });
      this._actions.appendChild(b);
    });
    this._actions.style.display = acts.length ? '' : 'none';
  }

  setValue(v) {
    this._value = clamp(v, 0, 1);
    this.style.setProperty('--ns-fill', String(this._value));
    this._tval.textContent = Math.round(this._value * 100) + '%';
  }

  // the second track keeps its value on its own element, so it does not
  // inherit the first one's --ns-fill
  _setTilt(v) {
    this._tiltValue = clamp(v, 0, 1);
    this._tilt.style.setProperty('--ns-fill', String(this._tiltValue));
    this._tiltVal.textContent = Math.round(this._tiltValue * 100) + '%';
  }

  close() {
    this._owner = null;
    this._scrim.classList.remove('in');
    this._wrap.classList.remove('in');
    const done = () => { if (this.parentNode) this.parentNode.removeChild(this); };
    setTimeout(done, 200);
  }

  _step(delta) {
    haptic(this, 'light');
    const v = clamp(this._value + delta / 100, 0, 1);
    this.setValue(v);
    if (this._opts.onInput) this._opts.onInput(v);
    if (this._opts.onCommit) this._opts.onCommit(v);
  }

  /* which: 'main' (this._opts) or 'tilt' (this._opts.tilt). */
  _bindTrack(t, which) {
    let active = false;
    const o = () => (which === 'tilt' ? (this._opts.tilt || {}) : this._opts);
    const put = (v) => (which === 'tilt' ? this._setTilt(v) : this.setValue(v));
    const now = () => (which === 'tilt' ? this._tiltValue : this._value);

    // the sheet's track is absolute: touch position IS the value. It is a
    // dedicated full-height surface, so there is nothing to be precise about.
    // fromTop only changes where the fill is anchored, never the mapping: the
    // top of the track is always "more", so your finger sits on the boundary.
    const valueAt = (clientY) => {
      const r = t.getBoundingClientRect();
      return clamp(1 - (clientY - r.top) / r.height, 0, 1);
    };

    // With an onTap (the media sheet: mute) a touch is not a value yet. It
    // becomes a drag after 8px of movement, and a release short of that is the
    // tap. Without one, the touch point is the value at once, as it always was.
    let dragging = false;
    let sx = 0;
    let sy = 0;
    const set = (clientY) => {
      const v = valueAt(clientY);
      put(v);
      if (o().onInput) o().onInput(v);
    };

    t.addEventListener('pointerdown', (e) => {
      active = true;
      this._active[which] = true;
      sx = e.clientX;
      sy = e.clientY;
      t.setPointerCapture(e.pointerId);
      t.classList.add('dragging');
      dragging = !o().onTap;
      if (dragging) {
        set(e.clientY);
        haptic(this, 'selection');
      }
    });
    t.addEventListener('pointermove', (e) => {
      if (!active) return;
      if (!dragging) {
        if (Math.abs(e.clientX - sx) < 8 && Math.abs(e.clientY - sy) < 8) return;
        dragging = true;
        haptic(this, 'selection');
      }
      set(e.clientY);
    });
    const end = (cancelled) => {
      if (!active) return;
      active = false;
      this._active[which] = false;
      t.classList.remove('dragging');
      if (dragging) {
        if (o().onCommit) o().onCommit(now());
      } else if (!cancelled && o().onTap) {
        haptic(this, 'light');
        o().onTap();
      }
      dragging = false;
    };
    t.addEventListener('pointerup', () => end(false));
    t.addEventListener('pointercancel', () => end(true));
  }
}
customElements.define('ns-sheet', NsSheet);

let _sheet = null;
function sheet() {
  if (!_sheet) _sheet = document.createElement('ns-sheet');
  return _sheet;
}

/* ================================================================== *
 * Base card - gestures, hass diffing, render scheduling
 * ================================================================== */

class NsBaseCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._built = false;
    this._local = null;          // value being dragged / just committed
    this._localUntil = 0;        // ignore incoming hass echoes until this time
    this._lastSent = 0;
    this._raf = null;
  }

  /* ---- config ---- */

  setConfig(config) {
    if (!config || !config.entity) {
      throw new Error(`${this.constructor.cardType}: an "entity" is required`);
    }
    const domain = config.entity.split('.')[0];
    if (domain !== this.constructor.domain) {
      throw new Error(
        `${this.constructor.cardType}: "${config.entity}" is a ${domain} entity, ` +
        `this card takes ${this.constructor.domain}.*`
      );
    }
    this._config = Object.assign({
      title: null,
      name: null,            // the original spelling of title; still honoured
      icon: null,
      height: 200,
      accent: null,
      step: 5,
      long_press_ms: 500,
      drag_travel: 0,          // px of travel for the full range; 0 = card height
                               // (card width when the fill runs horizontally)
      live: false,             // send updates mid-drag (off = quieter, snappier)
      echo_ms: 1500,
      haptics: true,
      swipe_safe: true,        // release drags across the fill back to the page
      show_presets: true,
      long_press: 'sheet',
      radius: 22,
    }, this.constructor.defaultOptions, config);
    applyRadius(this, this._config);
    // Presets have to be settled here, not in a subclass after super() returns:
    // _build() below reads them, so a config without a `presets` key - which is
    // what getStubConfig and the GUI editor both hand over - used to throw.
    if (!Array.isArray(this._config.presets)) {
      this._config.presets = this.constructor.defaultPresets;
    }
    this._built = false;
    if (this.shadowRoot) this._build();
    if (this._hass) this._sync(true);
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if (!this._config) return;
    // Diff down to the one entity we care about. HA pushes a new hass object on
    // every state change in the house; on this hardware that is the difference
    // between a smooth panel and a stuttering one.
    const id = this._config.entity;
    if (prev && prev.states[id] === hass.states[id]) return;
    this._sync(false);
  }

  get hass() { return this._hass; }

  /* HA asks the class for its GUI editor; each card registers one under its
     own tag. See the editor section near the bottom of this file. */
  static getConfigElement() { return document.createElement(this.cardType + '-editor'); }

  /* Overridden per card; the base has none so the subclass list is the only
     place a card's own defaults live. Same rule as defaultPresets: a card
     cannot set these after super.setConfig(), because _build() has run. */
  static get defaultPresets() { return []; }
  static get defaultOptions() { return {}; }

  getCardSize() { return Math.max(2, Math.round(this._config.height / 50)); }
  getLayoutOptions() { return { grid_rows: this.getCardSize(), grid_columns: 6 }; }

  connectedCallback() { this._build(); if (this._hass) this._sync(true); }
  disconnectedCallback() { this._cancelPress(); }

  /* ---- state helpers ---- */

  get _stateObj() {
    return this._hass && this._config ? this._hass.states[this._config.entity] : null;
  }

  _accent() {
    return this._config.accent || this.constructor.accent;
  }

  /* What the card calls the thing. `title` wins, `name` is the older spelling
     of the same option, and the entity's friendly_name is the fallback - which
     is why a card with no title says "Dining table" and not "dining lights". */
  _title() {
    const s = this._stateObj;
    return this._config.title || this._config.name || friendly(s, this._config.entity);
  }

  /* show_icon / text_background / text_color, as classes on .card (the rules
     are in BASE_CSS) and the colour in its own property, so the icon - which
     says on or off - keeps its colour. */
  _lookClasses() {
    const c = this._config;
    return (c.show_icon === false ? ' noicon' : '') +
      (c.text_background === false ? ' noplates' : '') +
      (c.text_color && c.text_color !== 'auto' ? ' tcol' : '') +
      (c.text_color === 'auto' ? ' tsplit' : '') +
      (c.show_state === false ? ' nostate' : '');
  }

  _applyLook() {
    // through setProperty, not the style attribute: it is the user's string
    const tc = this._config.text_color;
    if (tc && tc !== 'auto') this._card.style.setProperty('--ns-tc', String(tc));
    this._mirror = null;
  }

  /* text_color: auto - the dark copy of the text layer (CSS: .mclip). Made on
     the first render, once the card has laid itself out (preset buttons and
     all, so the copy's words land where the white ones are), then kept in
     step by copying the three bits of text that change. */
  _syncMirror() {
    if (this._config.text_color !== 'auto' || !this._card) return;
    if (!this._mirror) {
      const content = this._card.querySelector('.content');
      if (!content) return;
      const clip = document.createElement('div');
      const fill = this._card.querySelector('.fill');
      clip.className = 'mclip' + (fill && fill.classList.contains('from-top') ? ' from-top' : '');
      const copy = content.cloneNode(true);
      // the album art is the one bitmap this bundle decodes; never twice
      copy.querySelectorAll('img').forEach((img) => img.removeAttribute('src'));
      clip.appendChild(copy);
      content.after(clip);
      this._mirror = ['.name', '.sub', '.value']
        .map((sel) => [content.querySelector(sel), copy.querySelector(sel)])
        .filter((p) => p[0] && p[1]);
    }
    this._mirror.forEach(([from, to]) => {
      if (to.innerHTML !== from.innerHTML) to.innerHTML = from.innerHTML;
      if (to.hidden !== from.hidden) to.hidden = from.hidden;
    });
  }

  /* Value currently on screen: the local drag value wins while it is fresh,
     so a slow HA round-trip can never yank the fill back under your finger. */
  _displayValue() {
    if (this._local !== null && Date.now() < this._localUntil) return this._local;
    if (this._local !== null && this._dragging) return this._local;
    this._local = null;
    return this._entityValue();
  }

  /* ---- rendering ---- */

  _scheduleRender() {
    if (this._raf !== null) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this._render();
      this._syncMirror();
      // An open sheet is live: whatever changed on the card - the next track,
      // play turning to pause, a volume set from elsewhere - goes into it too.
      if (_sheet && _sheet.ownedBy(this)) _sheet.update(this._sheetOpts());
    });
  }

  _sync() { this._scheduleRender(); }

  /* The long-press sheet. Each card states what goes in it in _sheetOpts();
     the sheet keeps the card as its owner so _scheduleRender can refresh it. */
  _openSheet() { sheet().open(Object.assign(this._sheetOpts(), { owner: this })); }

  /* ---- service calls ---- */

  _call(domain, service, data) {
    if (!this._hass) return;
    this._hass.callService(domain, service, Object.assign({
      entity_id: this._config.entity,
    }, data || {}));
  }

  _haptic(kind) {
    if (this._config.haptics) haptic(this, kind);
  }

  /* ---- gesture engine ---- */

  _bindGestures(surface) {
    this._surface = surface;
    surface.addEventListener('pointerdown', (e) => this._onDown(e));
    surface.addEventListener('pointermove', (e) => this._onMove(e));
    surface.addEventListener('pointerup', (e) => this._onUp(e));
    surface.addEventListener('pointercancel', () => this._onCancel());
    // A long-press on Android otherwise pops the text-selection / context menu
    surface.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  _onDown(e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (isBroken(this._stateObj)) return;
    this._p = {
      id: e.pointerId,
      x: e.clientX,
      y: e.clientY,
      t: Date.now(),
      axis: null,
      startValue: this._displayValue(),
    };
    this._dragging = false;
    if (this._config.long_press !== 'none') {
      this._pressTimer = setTimeout(() => {
        this._pressTimer = null;
        if (!this._p || this._p.axis) return;
        this._p.consumed = true;
        this._haptic('medium');
        this._openSheet();
      }, this._config.long_press_ms);
    }
  }

  _onMove(e) {
    const p = this._p;
    if (!p || e.pointerId !== p.id || p.consumed) return;
    const horizontal = this._horizontal();
    // `along` is the drag in the direction the fill grows, `across` the other one.
    const along = horizontal ? e.clientX - p.x : p.y - e.clientY;
    const across = horizontal ? e.clientY - p.y : e.clientX - p.x;

    if (!p.axis) {
      const aal = Math.abs(along);
      const aac = Math.abs(across);
      if (aal < 8 && aac < 8) return;
      // Axis lock. A gesture that starts across the fill is somebody swiping
      // between pages in a swipe card, so we let go of it entirely rather than
      // fighting for it. Which way that is follows fill_direction.
      if (this._config.swipe_safe && aac >= aal) {
        p.axis = 'pass';
        this._cancelPress();
        return;
      }
      p.axis = 'drag';
      // The scale the fill is drawn on holds for the whole drag; it is only
      // worked out again on release (see _span).
      this._spanLock = this._fillSpan();
      this._cancelPress();
      this._dragging = true;
      this._card.classList.add('dragging');
      try { this._surface.setPointerCapture(p.id); } catch (err) { /* ignore */ }
      this._haptic('selection');
    }
    if (p.axis !== 'drag') return;

    const travel = this._config.drag_travel
      || (horizontal ? this._card.clientWidth : this._card.clientHeight) || 200;
    const span = this._span();
    const next = clamp(p.startValue + this._dragSign() * (along / travel) * span, 0, span);
    this._local = next;
    this._scheduleRender();

    if (this._config.live && Date.now() - this._lastSent > 400) {
      this._lastSent = Date.now();
      this._commit(next, true);
    }
  }

  _onUp(e) {
    const p = this._p;
    this._cancelPress();
    if (!p || (e && e.pointerId !== p.id)) { this._reset(); return; }

    if (p.consumed) { this._reset(); return; }

    if (p.axis === 'drag') {
      this._localUntil = Date.now() + this._config.echo_ms;
      this._commit(this._local, false);
      this._haptic('light');
    } else if (!p.axis && Date.now() - p.t < this._config.long_press_ms) {
      this._haptic('light');
      this._onTap();
    }
    this._reset();
  }

  _onCancel() { this._cancelPress(); this._reset(); }

  /* Only the light, cover and media cards have fill_direction; on every other
     card the key is absent and this is false. */
  _horizontal() { return this._config.fill_direction === 'horizontal'; }

  /* How much of the value the whole card stands for: 1 everywhere except the
     media card's volume_zoom, where a quiet player is drawn on 0-30 instead of
     0-100. A drag pins it in _spanLock, so the scale cannot change under the
     finger when the value crosses the threshold - it changes on release. */
  _span() { return this._spanLock || this._fillSpan(); }
  _fillSpan() { return 1; }

  /* +1: a drag the way the fill grows raises the value. The cover turns this
     round when it runs sideways - its fill is the blind, and dragging right
     brings the blind down. */
  _dragSign() { return 1; }

  _cancelPress() {
    if (this._pressTimer) { clearTimeout(this._pressTimer); this._pressTimer = null; }
  }

  _reset() {
    if (this._p && this._surface) {
      try { this._surface.releasePointerCapture(this._p.id); } catch (err) { /* ignore */ }
    }
    this._p = null;
    this._spanLock = null;
    this._dragging = false;
    if (this._card) this._card.classList.remove('dragging');
    this._scheduleRender();
  }

  /* subclasses implement: _entityValue, _commit, _onTap, _sheetOpts, _render, _build */
}

/* ================================================================== *
 * Light
 * ================================================================== */

class NsPanelLightCard extends NsBaseCard {
  static get cardType() { return 'nspanel-light-card'; }
  static get domain() { return 'light'; }
  static get accent() { return '#ffb74a'; }
  static get defaultOptions() {
    return {
      follow_color: true, fill_direction: 'vertical', fill_style: 'tint', show_value: true,
      show_icon: true, text_background: true, text_color: null, show_state: true,
    };
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('light.') === 0)
      : null;
    return { entity: found || 'light.example', height: 200 };
  }

  static get defaultPresets() {
    return [
      { name: 'Low', brightness_pct: 15 },
      { name: 'Mid', brightness_pct: 50 },
      { name: 'Full', brightness_pct: 100 },
    ];
  }

  _entityValue() {
    const s = this._stateObj;
    if (!s || s.state !== 'on') return 0;
    const b = s.attributes.brightness;
    return typeof b === 'number' ? clamp(b / 255, 0, 1) : 1;
  }

  /* The colour to paint the card in: the bulb's own when it has one and is on,
     otherwise the configured accent. An explicit `accent:` always wins - if
     someone picked a colour, the card is not going to argue.
     HA reports rgb_color for colour-temperature lights too, computed from the
     kelvin, so a warm white lamp tints the card warm without any special case
     here. A brightness-only or on/off light reports none, and keeps the amber. */
  _tint() {
    const cfg = this._config;
    if (cfg.accent || cfg.follow_color === false) return null;
    const s = this._stateObj;
    if (!s || s.state !== 'on') return null;
    const rgb = s.attributes.rgb_color;
    if (!Array.isArray(rgb) || rgb.length < 3) return null;
    if (rgb.some((c) => typeof c !== 'number')) return null;
    return readableTint(rgb);
  }

  /* What the sheet and the fill should use right now. */
  _liveAccent() {
    const t = this._tint();
    return t ? `rgb(${t[0]},${t[1]},${t[2]})` : this._accent();
  }

  /* Push the colour into the custom properties, but only when it has actually
     changed - this runs on every frame of a drag. */
  _paintTint() {
    const t = this._tint();
    const stamp = t ? t.join(',') : '';
    if (stamp === this._tintShown) return;
    this._tintShown = stamp;
    const stops = t
      ? { strong: `rgba(${t[0]},${t[1]},${t[2]},.62)`, weak: `rgba(${t[0]},${t[1]},${t[2]},.34)` }
      : tintStops(this._accent());
    this._card.style.setProperty('--ns-accent', t ? `rgb(${t[0]},${t[1]},${t[2]})` : this._accent());
    this._card.style.setProperty('--ns-fill-strong', stops.strong);
    this._card.style.setProperty('--ns-fill-weak', stops.weak);
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    const cfg = this._config;
    const horizontal = this._horizontal();
    const classes = 'card' + (horizontal ? ' horizontal' : '')
      + (cfg.fill_style === 'solid' ? ' solid' : '') + this._lookClasses();
    // Same elements either way, so everything below finds them by class.
    const content = horizontal ? `
          <div class="row">
            <div class="hplate">
              <div class="icon"><ha-icon></ha-icon></div>
              <div class="hlabel">
                <div class="name"></div>
                <div class="sub"></div>
              </div>
            </div>
            <div class="value">0<small>%</small></div>
          </div>
          <div class="presets" hidden></div>` : `
          <div class="row">
            <div class="icon"><ha-icon></ha-icon></div>
            <div class="value">0<small>%</small></div>
          </div>
          <div>
            <div class="name"></div>
            <div class="sub"></div>
            <div class="presets" hidden></div>
          </div>`;

    this.shadowRoot.innerHTML = `
      <style>${BASE_CSS}</style>
      <div class="${classes}"
        style="--ns-height:${cfg.height}px;--ns-accent:${this._accent()};
        --ns-fill-strong:${tintStops(this._accent()).strong};
        --ns-fill-weak:${tintStops(this._accent()).weak}">
        <div class="fillwrap"><div class="fill"></div></div>
        <div class="badge" hidden>Offline</div>
        <div class="content">${content}
        </div>
      </div>
    `;

    this._card = this.shadowRoot.querySelector('.card');
    this._applyLook();
    this._elIcon = this.shadowRoot.querySelector('.icon ha-icon');
    this._elValue = this.shadowRoot.querySelector('.value');
    this._elName = this.shadowRoot.querySelector('.name');
    this._elSub = this.shadowRoot.querySelector('.sub');
    this._elBadge = this.shadowRoot.querySelector('.badge');
    this._elPresets = this.shadowRoot.querySelector('.presets');

    // A horizontal card puts the row and the chips one above the other; below
    // this height there is no room for both, and the chips would push the name
    // off the card's centre or out of it. The name wins.
    const chipsFit = !horizontal || cfg.height >= 160;
    if (cfg.show_presets && cfg.presets.length && chipsFit) {
      this._elPresets.hidden = false;
      cfg.presets.slice(0, 4).forEach((p) => {
        const b = document.createElement('button');
        b.className = 'chip';
        b.type = 'button';
        b.textContent = p.name || `${p.brightness_pct}%`;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this._haptic('light');
          this._applyPreset(p);
        });
        // keep chip touches out of the card's drag engine entirely
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        this._elPresets.appendChild(b);
      });
    }

    this._bindGestures(this._card);
  }

  _applyPreset(p) {
    const data = {};
    if (p.brightness_pct !== undefined) data.brightness_pct = p.brightness_pct;
    if (p.color_temp_kelvin !== undefined) data.color_temp_kelvin = p.color_temp_kelvin;
    if (p.rgb_color !== undefined) data.rgb_color = p.rgb_color;
    if (p.effect !== undefined) data.effect = p.effect;
    if (p.scene) {
      this._hass.callService('scene', 'turn_on', { entity_id: p.scene });
      return;
    }
    if (p.brightness_pct === 0) { this._call('light', 'turn_off'); return; }
    this._local = (data.brightness_pct || 100) / 100;
    this._localUntil = Date.now() + this._config.echo_ms;
    this._scheduleRender();
    this._call('light', 'turn_on', data);
  }

  _onTap() { this._call('light', 'toggle'); }

  _commit(v) {
    const pct = Math.round(v * 100);
    if (pct <= 0) this._call('light', 'turn_off');
    else this._call('light', 'turn_on', { brightness_pct: pct });
  }

  _sheetOpts() {
    const s = this._stateObj;
    const acts = (this._config.presets || []).slice(0, 3).map((p) => ({
      label: p.name || `${p.brightness_pct}%`,
      icon: p.icon || 'mdi:lightbulb-on-outline',
      run: () => this._applyPreset(p),
    }));
    acts.push({
      label: isOn(s) ? 'Turn off' : 'Turn on',
      icon: isOn(s) ? 'mdi:lightbulb-off' : 'mdi:lightbulb-on',
      primary: true,
      run: () => this._call('light', 'toggle'),
    });
    return {
      title: this._title(),
      state: isOn(s) ? 'On' : 'Off',
      value: this._displayValue(),
      accent: this._liveAccent(),
      step: this._config.step,
      actions: acts,
      onInput: (v) => {
        this._local = v;
        this._localUntil = Date.now() + this._config.echo_ms;
        this._scheduleRender();
      },
      onCommit: (v) => this._commit(v),
    };
  }

  _render() {
    if (!this._card) return;
    const cfg = this._config;
    const s = this._stateObj;
    const broken = isBroken(s);
    const on = isOn(s);
    const v = this._displayValue();
    const pct = Math.round(v * 100);

    this._card.classList.toggle('unavailable', broken);
    this._card.classList.toggle('on', on && !broken);
    this._elBadge.hidden = !broken;

    this._card.style.setProperty('--ns-fill', String(on && !broken ? v : 0));
    this._card.style.setProperty('--ns-fill-opacity', on && !broken ? '1' : '0');
    this._paintTint();

    this._elIcon.setAttribute('icon',
      cfg.icon || (s && s.attributes.icon) || (on ? 'mdi:lightbulb-on' : 'mdi:lightbulb-outline'));
    this._elName.textContent = this._title();

    if (this._valueShown !== pct || this._onShown !== on) {
      this._valueShown = pct;
      this._onShown = on;
      // show_value: false leaves the big number out (its plate goes with it,
      // through .value:empty); the state line under the name keeps the level.
      this._elValue.innerHTML = on && this._config.show_value ? `${pct}<small>%</small>` : '';
      this._elSub.textContent = broken ? 'Unavailable' : (on ? `On · ${pct}%` : 'Off');
    }
  }
}

/* ================================================================== *
 * Cover
 * ================================================================== */

class NsPanelCoverCard extends NsBaseCard {
  static get cardType() { return 'nspanel-cover-card'; }
  static get domain() { return 'cover'; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() {
    return {
      fill_direction: 'vertical', fill_style: 'tint',
      show_icon: true, text_background: true, text_color: null, show_value: true,
      show_state: true,
    };
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('cover.') === 0)
      : null;
    return { entity: found || 'cover.example', height: 200 };
  }

  static get defaultPresets() {
    return [
      { name: 'Open', position: 100 },
      { name: 'Half', position: 50 },
      { name: 'Shut', position: 0 },
    ];
  }

  _supports(bit) {
    const s = this._stateObj;
    const f = s && s.attributes ? (s.attributes.supported_features || 0) : 0;
    return (f & bit) !== 0;
  }

  /* value = how OPEN it is, 0..1 */
  _entityValue() {
    const s = this._stateObj;
    if (!s) return 0;
    const p = s.attributes.current_position;
    if (typeof p === 'number') return clamp(p / 100, 0, 1);
    return s.state === 'open' ? 1 : 0;
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    const cfg = this._config;
    const horizontal = this._horizontal();
    const classes = 'card' + (horizontal ? ' horizontal' : '')
      + (cfg.fill_style === 'solid' ? ' solid' : '') + this._lookClasses();
    // the light card's layouts, element for element
    const content = horizontal ? `
          <div class="row">
            <div class="hplate">
              <div class="icon"><ha-icon></ha-icon></div>
              <div class="hlabel">
                <div class="name"></div>
                <div class="sub"></div>
              </div>
            </div>
            <div class="value">0<small>%</small></div>
          </div>
          <div class="presets" hidden></div>` : `
          <div class="row">
            <div class="icon"><ha-icon></ha-icon></div>
            <div class="value">0<small>%</small></div>
          </div>
          <div>
            <div class="name"></div>
            <div class="sub"></div>
            <div class="presets" hidden></div>
          </div>`;

    this.shadowRoot.innerHTML = `
      <style>${BASE_CSS}
        /* the fill descends from the top, the way a blind actually does */
        .slats {
          position: absolute;
          left: 0; right: 0; top: 0;
          height: 100%;
          background-image: repeating-linear-gradient(
            to bottom,
            rgba(0,0,0,.16) 0px,
            rgba(0,0,0,.16) 1px,
            rgba(0,0,0,0) 1px,
            rgba(0,0,0,0) 14px);
          pointer-events: none;
        }
        /* sideways the blind is one solid area, no slat lines */
        .card.horizontal .slats { display: none; }
      </style>
      <div class="${classes}" style="--ns-height:${cfg.height}px;--ns-accent:${this._accent()};
        --ns-fill-strong:${tintStops(this._accent()).strong};
        --ns-fill-weak:${tintStops(this._accent()).weak}">
        <div class="fillwrap">
          <div class="fill from-top"><div class="slats"></div></div>
        </div>
        <div class="badge" hidden>Offline</div>
        <div class="content">${content}
        </div>
      </div>
    `;

    this._card = this.shadowRoot.querySelector('.card');
    this._applyLook();
    this._elIcon = this.shadowRoot.querySelector('.icon ha-icon');
    this._elValue = this.shadowRoot.querySelector('.value');
    this._elName = this.shadowRoot.querySelector('.name');
    this._elSub = this.shadowRoot.querySelector('.sub');
    this._elBadge = this.shadowRoot.querySelector('.badge');
    this._elPresets = this.shadowRoot.querySelector('.presets');

    // as on the light card: a horizontal card too low for the chips leaves them out
    if (cfg.show_presets && cfg.presets.length && (!horizontal || cfg.height >= 160)) {
      this._elPresets.hidden = false;
      cfg.presets.slice(0, 4).forEach((p) => {
        const b = document.createElement('button');
        b.className = 'chip';
        b.type = 'button';
        b.textContent = p.name || `${p.position}%`;
        b.addEventListener('click', (e) => {
          e.stopPropagation();
          this._haptic('light');
          this._local = clamp(p.position / 100, 0, 1);
          this._localUntil = Date.now() + this._config.echo_ms;
          this._scheduleRender();
          this._commit(this._local);
        });
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        this._elPresets.appendChild(b);
      });
    }

    this._bindGestures(this._card);
  }

  /* A moving blind should stop, not reverse. That is what the button does on
     every physical remote, and it is what people reach for mid-travel. */
  _onTap() {
    const s = this._stateObj;
    if (s && (s.state === 'opening' || s.state === 'closing')) {
      this._call('cover', 'stop_cover');
      return;
    }
    this._call('cover', 'toggle');
  }

  _dragSign() { return this._horizontal() ? -1 : 1; }

  /* Tilt has its own echo window, like _local / _localUntil for position, so a
     released tilt track does not snap back before the cover reports in. */
  _tiltValue() {
    if (this._tiltLocal !== null && this._tiltLocal !== undefined && Date.now() < this._tiltUntil) {
      return this._tiltLocal;
    }
    const s = this._stateObj;
    const t = s && s.attributes ? s.attributes.current_tilt_position : null;
    return typeof t === 'number' ? clamp(t / 100, 0, 1) : 0;
  }

  _commit(v) {
    const pct = Math.round(v * 100);
    if (this._supports(4)) this._call('cover', 'set_cover_position', { position: pct });
    else if (pct > 50) this._call('cover', 'open_cover');
    else this._call('cover', 'close_cover');
  }

  _sheetOpts() {
    const s = this._stateObj;
    // cover supported_features: OPEN_TILT 16, CLOSE_TILT 32, SET_TILT_POSITION 128
    const tilt = this._supports(128) ? {
      label: 'Tilt',
      // like position: the fill comes down from the top, covering what is shut
      fromTop: true,
      value: this._tiltValue(),
      onInput: (v) => {
        this._tiltLocal = v;
        this._tiltUntil = Date.now() + this._config.echo_ms;
      },
      onCommit: (v) => {
        this._tiltLocal = v;
        this._tiltUntil = Date.now() + this._config.echo_ms;
        this._call('cover', 'set_cover_tilt_position', { tilt_position: Math.round(v * 100) });
      },
    } : null;
    // HA's tilt buttons: open / close the tilt fully, in place of the +/- steps
    const tiltButtons = this._supports(16) && this._supports(32);
    return {
      title: this._title(),
      state: this._stateText(s, Math.round(this._displayValue() * 100)),
      value: this._displayValue(),
      label: 'Position',
      tilt,
      stepUp: tiltButtons ? { icon: 'mdi:rotate-left', label: 'Tilt open',
        run: () => this._call('cover', 'open_cover_tilt') } : null,
      stepDown: tiltButtons ? { icon: 'mdi:rotate-right', label: 'Tilt close',
        run: () => this._call('cover', 'close_cover_tilt') } : null,
      fromTop: true,
      accent: this._accent(),
      step: this._config.step,
      actions: [
        { label: 'Open', icon: 'mdi:arrow-up',
          run: () => this._call('cover', 'open_cover') },
        { label: 'Stop', icon: 'mdi:stop', primary: true,
          run: () => this._call('cover', 'stop_cover') },
        { label: 'Close', icon: 'mdi:arrow-down',
          run: () => this._call('cover', 'close_cover') },
      ],
      onInput: (v) => {
        this._local = v;
        this._localUntil = Date.now() + this._config.echo_ms;
        this._scheduleRender();
      },
      onCommit: (v) => this._commit(v),
    };
  }

  _stateText(s, pct) {
    if (!s) return '';
    if (s.state === 'opening') return 'Opening';
    if (s.state === 'closing') return 'Closing';
    const p = pct === undefined ? s.attributes.current_position : pct;
    if (typeof p === 'number') return p >= 99 ? 'Open' : (p <= 0 ? 'Closed' : `${p}% open`);
    return s.state === 'open' ? 'Open' : 'Closed';
  }

  _render() {
    if (!this._card) return;
    const cfg = this._config;
    const s = this._stateObj;
    const broken = isBroken(s);
    const v = this._displayValue();
    const pct = Math.round(v * 100);
    const moving = s && (s.state === 'opening' || s.state === 'closing');

    this._card.classList.toggle('unavailable', broken);
    this._card.classList.toggle('on', !broken && pct < 55);
    this._elBadge.hidden = !broken;

    // --ns-fill is the value, always; .fill.from-top turns it into coverage,
    // so at 62% open the blind covers the top 38%.
    this._card.style.setProperty('--ns-fill', String(broken ? 1 : v));
    this._card.style.setProperty('--ns-fill-opacity', broken ? '0' : '1');

    this._elIcon.setAttribute('icon', cfg.icon || (s && s.attributes.icon) ||
      (pct >= 99 ? 'mdi:blinds-open' : pct <= 0 ? 'mdi:blinds' : 'mdi:blinds-horizontal'));
    this._elName.textContent = this._title();

    if (this._valueShown !== pct || this._movingShown !== moving) {
      this._valueShown = pct;
      this._movingShown = moving;
      // show_value: false leaves the number and its box out; the state line
      // says "62% open" anyway
      this._elValue.innerHTML = this._config.show_value === false ? ''
        : (broken ? '&mdash;' : `${pct}<small>%</small>`);
      this._elSub.textContent = broken ? 'Unavailable' : this._stateText(s, pct);
    }
  }
}

/* ================================================================== *
 * Info cards - read-only, and deliberately not NsBaseCard
 *
 * A control card carries a gesture engine, a local-value echo window and a
 * hass diff pinned to one entity. A sensor card needs none of that and often
 * watches several entities at once, so it gets its own smaller base rather
 * than inheriting machinery it would have to switch off.
 *
 * What it does share: the diff (widened to a list), the rAF-coalesced render,
 * build-once DOM, and BASE_CSS.
 * ================================================================== */

const INFO_CSS = `
.card.info { cursor: default; }

/* one number, read from across the room */
.big {
  font-size: 64px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}
.big small { font-size: 26px; font-weight: 600; opacity: .7; margin-left: 3px; }

/* the sensor card: the icon, and the number, name and second line beside it,
   centred in the height - the way the sideways control cards read */
.content.beside {
  flex-direction: row;
  align-items: center;
  justify-content: flex-start;
  gap: 16px;
}
.btext { min-width: 0; }

/* a row of 2-4 readings: no box each, the icon beside its number and name.
   Numbers are the control cards' 40px; four readings with icons do not fit a
   Pro 86 across, and show_icons: false is the answer to that, not a smaller
   number. */
.strip { display: flex; gap: 16px; height: 100%; align-items: stretch; pointer-events: auto; }
.cell {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  cursor: pointer;
}
.cell ha-icon { --mdc-icon-size: 28px; color: var(--ns-muted); flex: none; }
.cell .ctext { min-width: 0; overflow: hidden; }
.cell .cv {
  font-size: 40px;
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.cell .cv small { font-size: 20px; font-weight: 600; opacity: .65; margin-left: 2px; }
.cell .cl {
  font-size: 13px;
  color: var(--ns-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* the status grid */
.grid {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-content: flex-start;
  overflow: hidden;
  pointer-events: auto;
}
.tile {
  /* (100% - the gaps) / columns. One rule for 1, 2 or 3 across, rather than a
     class per width. shrink 0 or the tiles squeeze onto one row instead of
     wrapping, and a 90px target is not a target on a wall panel. */
  flex: 1 0 calc((100% - (var(--ns-cols, 2) - 1) * 10px) / var(--ns-cols, 2));
  min-width: 0;
  height: 62px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 12px;
  border: 0;
  border-radius: calc(var(--ns-rk, 1) * 14px);
  background: rgba(255,255,255,.06);
  color: var(--ns-text);
  font-family: inherit;
  text-align: left;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
  transition: transform .1s ease-out;
}
.tile:active { transform: scale(.97); }
.tile.alert { background: var(--ns-accent-dim); }
.tile ha-icon { --mdc-icon-size: 24px; color: var(--ns-muted); flex: none; }
.tile.alert ha-icon { color: var(--ns-accent); }
.tile .tt { min-width: 0; }
.tile .tn {
  font-size: 15px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tile .ts {
  font-size: 12px;
  line-height: 16px;
  color: var(--ns-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tile.alert .ts { color: var(--ns-accent); }
.grid[data-cols="3"] .tile { padding: 0 8px; gap: 8px; }
.grid[data-cols="3"] .tile ha-icon { --mdc-icon-size: 20px; }
.grid[data-cols="3"] .tile .tn { font-size: 14px; }

/* nothing is wrong, and that is the whole message */
.clear {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  color: var(--ns-muted);
}
.clear ha-icon { --mdc-icon-size: 44px; color: var(--ns-accent); }
.clear div { font-size: 18px; font-weight: 600; }

/* clock. --ns-clock is clock_size, the digits' font size; am/pm and the date
   scale with it, so 64 and 120 look like the same clock at two sizes - the
   way the app's screensaver clock does it */
.clock-t {
  font-size: calc(var(--ns-clock, 88) * 1px);
  font-weight: 700;
  line-height: 1;
  letter-spacing: -0.04em;
  font-variant-numeric: tabular-nums;
}
.clock-t small {
  font-size: calc(var(--ns-clock, 88) * 34px / 88);
  font-weight: 600; opacity: .55; margin-left: 4px;
}
.clock-d {
  font-size: calc(var(--ns-clock, 88) * 20px / 88);
  font-weight: 600; color: var(--ns-muted);
  margin-top: calc(var(--ns-clock, 88) * 10px / 88);
}

/* weather forecast strip */
.fc { display: flex; gap: 8px; margin-top: 14px; }
.fc .d {
  flex: 1 1 0;
  min-width: 0;
  background: rgba(255,255,255,.06);
  border-radius: calc(var(--ns-rk, 1) * 12px);
  padding: 8px 2px 10px;
  text-align: center;
}
.fc .dd { font-size: 12px; color: var(--ns-muted); }
.fc ha-icon { --mdc-icon-size: 22px; margin: 2px 0; }
.fc .dt { font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; }
.fc .dt span { font-weight: 500; opacity: .55; margin-left: 2px; }
`;

/* Icons by device_class, so a sensor card with no icon still looks like the
   thing it measures. */
const CLASS_ICONS = {
  temperature: 'mdi:thermometer',
  humidity: 'mdi:water-percent',
  pressure: 'mdi:gauge',
  power: 'mdi:flash',
  energy: 'mdi:lightning-bolt',
  battery: 'mdi:battery',
  illuminance: 'mdi:brightness-5',
  carbon_dioxide: 'mdi:molecule-co2',
  wind_speed: 'mdi:weather-windy',
  moisture: 'mdi:water-alert',
  door: 'mdi:door-open',
  window: 'mdi:window-open',
  garage_door: 'mdi:garage-open',
  motion: 'mdi:motion-sensor',
  smoke: 'mdi:smoke-detector',
  problem: 'mdi:alert',
  occupancy: 'mdi:account',
};

function deviceClass(stateObj) {
  return (stateObj && stateObj.attributes && stateObj.attributes.device_class) || null;
}

/* Openable things get an icon per state - a door-open glyph next to the word
   "Closed" is the kind of detail that makes a panel feel wrong at a glance. */
const STATE_ICONS = {
  door: ['mdi:door-closed', 'mdi:door-open'],
  window: ['mdi:window-closed', 'mdi:window-open'],
  garage_door: ['mdi:garage', 'mdi:garage-open'],
  opening: ['mdi:door-closed', 'mdi:door-open'],
  motion: ['mdi:motion-sensor-off', 'mdi:motion-sensor'],
};

function classIcon(stateObj, entityId) {
  const c = deviceClass(stateObj);
  const state = stateObj ? stateObj.state : '';
  const open = state === 'on' || state === 'open' || state === 'opening';
  if (c && STATE_ICONS[c]) return STATE_ICONS[c][open ? 1 : 0];
  if (c && CLASS_ICONS[c]) return CLASS_ICONS[c];
  const domain = entityId ? entityId.split('.')[0] : '';
  if (domain === 'lock') return state === 'locked' ? 'mdi:lock' : 'mdi:lock-open';
  if (domain === 'cover') {
    return c === 'garage' || c === 'garage_door'
      ? (open ? 'mdi:garage-open' : 'mdi:garage')
      : 'mdi:window-shutter';
  }
  if (domain === 'person' || domain === 'device_tracker') return 'mdi:account';
  return 'mdi:eye-outline';
}

/* A number if the state is one, otherwise null - which is the difference
   between "22.4" and "unavailable" everywhere below. */
function numeric(stateObj) {
  if (!stateObj) return null;
  const n = parseFloat(stateObj.state);
  return isNaN(n) ? null : n;
}

function unitOf(stateObj) {
  return (stateObj && stateObj.attributes &&
    stateObj.attributes.unit_of_measurement) || '';
}

/* Round for display. Default: one decimal below 100, none above, because
   three decimals of humidity is noise at arm's length. */
function fmt(n, decimals) {
  if (n === null || n === undefined) return '—';
  const d = decimals === null || decimals === undefined
    ? (Math.abs(n) >= 100 || Math.round(n) === n ? 0 : 1)
    : decimals;
  return n.toFixed(d);
}

function moreInfo(node, entityId) {
  fireEvent(node, 'hass-more-info', { entityId });
}

class NsInfoCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._built = false;
    this._raf = null;
  }

  /* Cards that need an entity say so; the clock does not. */
  static get requiresEntity() { return true; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() { return {}; }
  static getConfigElement() { return document.createElement(this.cardType + '-editor'); }

  setConfig(config) {
    if (this.constructor.requiresEntity && (!config || !config.entity)) {
      throw new Error(`${this.constructor.cardType}: an "entity" is required`);
    }
    this._config = Object.assign({
      title: null,
      name: null,
      icon: null,
      height: 200,
      accent: null,
      more_info: true,
      radius: 22,
    }, this.constructor.defaultOptions, config || {});
    applyRadius(this, this._config);
    this._built = false;
    this._teardown();
    if (this.shadowRoot) this._build();
    if (this._hass) this._sync();
  }

  /* Every entity this card draws. The base diff walks the list, so a card that
     reads several entities overrides this and not the diff itself. */
  _entityIds() {
    return this._config && this._config.entity ? [this._config.entity] : [];
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if (_graphView && _graphView.ownedBy(this)) _graphView.hass = hass;
    if (!this._config) return;
    this._afterHass(prev);
    if (prev) {
      const ids = this._entityIds();
      let changed = false;
      for (let i = 0; i < ids.length; i++) {
        if (prev.states[ids[i]] !== hass.states[ids[i]]) { changed = true; break; }
      }
      if (!changed) return;
    }
    this._sync();
  }

  get hass() { return this._hass; }

  /* For cards that want the connection rather than the states - the weather
     forecast subscription. Runs on every hass, changed entities or not. */
  _afterHass() {}

  getCardSize() { return Math.max(2, Math.round(this._config.height / 50)); }
  getLayoutOptions() { return { grid_rows: this.getCardSize(), grid_columns: 6 }; }

  connectedCallback() { this._build(); if (this._hass) this._sync(); }
  disconnectedCallback() { this._teardown(); }

  /* Timers and subscriptions are released here, so no card leaks one. */
  _teardown() {}

  get _stateObj() {
    return this._hass && this._config ? this._hass.states[this._config.entity] : null;
  }

  _state(id) { return this._hass ? this._hass.states[id] : null; }

  _accent() { return this._config.accent || this.constructor.accent; }

  _title() {
    const s = this._stateObj;
    return this._config.title || this._config.name ||
      friendly(s, this._config && this._config.entity);
  }

  _scheduleRender() {
    if (this._raf !== null) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      this._render();
    });
  }

  _sync() { this._scheduleRender(); }

  /* Tap on a read-only card opens HA's own more-info dialog, which is where
     history and settings already live. Nothing worth reimplementing. */
  _bindMoreInfo(surface, entityIdFn) {
    surface.addEventListener('click', () => {
      if (this._longPressed()) return;
      if (!this._config.more_info) return;
      const id = entityIdFn ? entityIdFn() : this._config.entity;
      if (id) moreInfo(this, id);
    });
  }

  /* A press held for 500 ms without moving: the full-screen graph on the
     sensor, sensors and graph cards. Ten pixels of movement cancel it, so a
     swipe to the next page or a scroll never turns into one. The click that
     ends a long-press is swallowed (_longPressed), or it would also open
     more-info underneath. */
  _bindLongPress(surface, fn) {
    let timer = null;
    let x0 = 0;
    let y0 = 0;
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    surface.addEventListener('pointerdown', (e) => {
      if (e.button) return;
      cancel();
      x0 = e.clientX;
      y0 = e.clientY;
      timer = setTimeout(() => {
        timer = null;
        this._longAt = Date.now();
        haptic(this, 'medium');
        fn();
      }, 500);
    });
    surface.addEventListener('pointermove', (e) => {
      if (timer && Math.abs(e.clientX - x0) + Math.abs(e.clientY - y0) > 10) cancel();
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach((t) => surface.addEventListener(t, cancel));
    surface.addEventListener('contextmenu', (e) => { if (this._longPressed()) e.preventDefault(); });
  }

  _longPressed() { return !!this._longAt && Date.now() - this._longAt < 800; }

  /* items: [{entity, name, unit, decimals, color}] */
  _openGraph(items, hours, title, band) {
    graphView().open({
      items,
      title: title || (items.length === 1 ? items[0].name : ''),
      hours: hours || 24,
      band,
      accent: this._accent(),
      owner: this,
      hass: this._hass,
    });
  }

  /* The opening of every info card's shadow DOM: tokens, height, accent. */
  /* A card with CSS of its own returns it here; _shell puts it after INFO_CSS
     so it can override. Forgetting this leaves a card's markup completely
     unstyled, which looks like a layout bug rather than a missing stylesheet. */
  static get extraCss() { return ''; }

  _shell(extraClass) {
    const tint = tintStops(this._accent());
    return `
      <style>${BASE_CSS}${INFO_CSS}${this.constructor.extraCss}</style>
      <div class="card info ${extraClass || ''}"
        style="--ns-height:${this._config.height}px;--ns-accent:${this._accent()};
          --ns-accent-dim:${tint.weak};
          --ns-fill-strong:${tint.strong};--ns-fill-weak:${tint.weak}">
    `;
  }
}

/* ================================================================== *
 * Sensor card - one reading, as large as the card allows
 * ================================================================== */

class NsPanelSensorCard extends NsInfoCard {
  static get cardType() { return 'nspanel-sensor-card'; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() {
    return {
      decimals: null, unit: null, min: null, max: null, bar: null,
      severity: null, secondary: null, long_press: 'graph',
    };
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('sensor.') === 0)
      : null;
    return { entity: found || 'sensor.example', height: 160 };
  }

  _entityIds() {
    const ids = [this._config.entity];
    if (this._config.secondary) ids.push(this._config.secondary);
    return ids;
  }

  /* A bar needs both ends of a range; asking for one without them is a config
     mistake worth ignoring rather than crashing over. */
  _hasBar() {
    const c = this._config;
    if (c.bar === false) return false;
    return typeof c.min === 'number' && typeof c.max === 'number';
  }

  /* severity: [{above: 800, color: '#f87171'}, ...]. Last match wins, so the
     list reads top to bottom the way a person would say it. */
  _severityColour(n) {
    const list = this._config.severity;
    if (!Array.isArray(list) || n === null) return null;
    let hit = null;
    list.forEach((s) => {
      if (typeof s.above === 'number' && n > s.above) hit = s.color || s.colour || null;
    });
    return hit;
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="fillwrap"><div class="fill"></div></div>
        <div class="badge" hidden>Offline</div>
        <div class="content beside">
          <div class="icon"><ha-icon></ha-icon></div>
          <div class="btext">
            <div class="big"></div>
            <div class="name"></div>
            <div class="sub"></div>
          </div>
        </div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._elIcon = this.shadowRoot.querySelector('ha-icon');
    this._elValue = this.shadowRoot.querySelector('.big');
    this._elName = this.shadowRoot.querySelector('.name');
    this._elSub = this.shadowRoot.querySelector('.sub');
    this._elBadge = this.shadowRoot.querySelector('.badge');
    if (!this._hasBar()) this.shadowRoot.querySelector('.fillwrap').hidden = true;
    this._bindMoreInfo(this._card);
    if (this._config.long_press !== 'none') {
      this._bindLongPress(this._card, () => this._openGraph([{
        entity: this._config.entity, name: this._title(),
        unit: this._config.unit, decimals: this._config.decimals,
      }], 24));
    }
  }

  _render() {
    if (!this._card) return;
    const cfg = this._config;
    const s = this._stateObj;
    const broken = isBroken(s);
    const n = numeric(s);

    this._card.classList.toggle('unavailable', broken);
    this._elBadge.hidden = !broken;

    const sev = this._severityColour(n);
    if (sev !== this._sevShown) {
      this._sevShown = sev;
      const accent = sev || this._accent();
      const tint = tintStops(accent);
      this._card.style.setProperty('--ns-accent', accent);
      this._card.style.setProperty('--ns-fill-strong', tint.strong);
      this._card.style.setProperty('--ns-fill-weak', tint.weak);
    }

    if (this._hasBar()) {
      const v = clamp((n - cfg.min) / (cfg.max - cfg.min), 0, 1);
      this._card.style.setProperty('--ns-fill', String(broken || n === null ? 0 : v));
      this._card.style.setProperty('--ns-fill-opacity', broken || n === null ? '0' : '1');
    }

    this._elIcon.setAttribute('icon',
      cfg.icon || (s && s.attributes.icon) || classIcon(s, cfg.entity));
    this._elName.textContent = this._title();

    const unit = cfg.unit === null || cfg.unit === undefined ? unitOf(s) : cfg.unit;
    const text = broken ? '—' : (n === null ? (s ? s.state : '—') : fmt(n, cfg.decimals));
    const stamp = text + '|' + unit;
    if (this._textShown !== stamp) {
      this._textShown = stamp;
      this._elValue.innerHTML = unit && !broken ? `${text}<small>${unit}</small>` : text;
    }

    const sec = cfg.secondary ? this._state(cfg.secondary) : null;
    const subText = broken ? 'Unavailable'
      : (sec ? `${friendly(sec, cfg.secondary)} ${fmt(numeric(sec), null)}${unitOf(sec)}` : '');
    if (this._subShown !== subText) {
      this._subShown = subText;
      this._elSub.textContent = subText;
      this._elSub.hidden = !subText;
    }
  }
}

/* ================================================================== *
 * Sensors card - two to four readings side by side
 *
 * The density card. Four separate sensor cards do not fit a Pro 86 page; one
 * of these does, without shrinking any of the numbers below legible.
 * ================================================================== */

class NsPanelSensorsCard extends NsInfoCard {
  static get cardType() { return 'nspanel-sensors-card'; }
  static get requiresEntity() { return false; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() { return { entities: [], show_icons: true, long_press: 'graph' }; }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).filter((e) => e.indexOf('sensor.') === 0).slice(0, 3)
      : [];
    return { entities: found.length ? found : ['sensor.example'], height: 130 };
  }

  setConfig(config) {
    super.setConfig(config);
    if (!this._items.length) {
      throw new Error(`${this.constructor.cardType}: "entities" needs at least one entity`);
    }
  }

  /* Each item is either "sensor.x" or {entity, name, icon, unit, decimals} -
     or {clock: true, name, icon, hour_24, show_seconds}: the time on this
     panel's own clock, as the clock card shows it, rather than a sensor.time
     that only moves when HA gets round to telling the panel. */
  get _items() {
    const list = Array.isArray(this._config.entities) ? this._config.entities : [];
    return list
      .map((it) => (typeof it === 'string' ? { entity: it } : it))
      .filter((it) => it && (it.entity || it.clock === true))
      .slice(0, 4);
  }

  _entityIds() { return this._items.filter((i) => !i.clock).map((i) => i.entity); }

  connectedCallback() {
    super.connectedCallback();
    this._startTimer();
  }

  _teardown() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  }

  /* Only with a clock item: re-armed each tick against the wall clock, as the
     clock card's is, every minute - or every second when an item shows them.
     A tick renders the strip; the sensors in it are diffed text, so the cost
     is one textContent a minute. */
  _startTimer() {
    this._teardown();
    if (!this.isConnected || !this._config) return;
    const clocks = this._items.filter((i) => i.clock);
    if (!clocks.length) return;
    const period = clocks.some((i) => i.show_seconds) ? 1000 : 60000;
    const tick = () => {
      this._scheduleRender();
      this._timer = setTimeout(tick, period - (Date.now() % period) + 20);
    };
    tick();
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="content"><div class="strip"></div></div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    const strip = this.shadowRoot.querySelector('.strip');

    this._cells = this._items.map((item) => {
      const cell = document.createElement('div');
      cell.className = 'cell';
      cell.innerHTML = (this._config.show_icons ? '<ha-icon></ha-icon>' : '') +
        '<div class="ctext"><div class="cv"></div><div class="cl"></div></div>';
      cell.addEventListener('click', () => {
        if (this._longPressed()) return;
        if (this._config.more_info && item.entity) moreInfo(this, item.entity);
      });
      if (item.entity && this._config.long_press !== 'none') {
        this._bindLongPress(cell, () => this._openGraph([Object.assign({}, item, {
          name: item.name || friendly(this._state(item.entity), item.entity),
        })], 24));
      }
      strip.appendChild(cell);
      return {
        item,
        icon: cell.querySelector('ha-icon'),
        value: cell.querySelector('.cv'),
        label: cell.querySelector('.cl'),
      };
    });
    this._startTimer();
  }

  _renderClock(c) {
    const it = c.item;
    const now = new Date();
    const h24 = it.hour_24 !== false;
    let h = now.getHours();
    let suffix = '';
    if (!h24) {
      suffix = h < 12 ? 'am' : 'pm';
      h = h % 12 || 12;
    }
    const text = (h24 ? String(h).padStart(2, '0') : String(h)) + ':' +
      String(now.getMinutes()).padStart(2, '0') +
      (it.show_seconds ? ':' + String(now.getSeconds()).padStart(2, '0') : '');
    c.value.innerHTML = suffix ? `${text}<small>${suffix}</small>` : text;
    c.label.textContent = it.name != null ? it.name : 'Time';
    if (c.icon) c.icon.setAttribute('icon', it.icon || 'mdi:clock-outline');
  }

  _render() {
    if (!this._cells) return;
    this._cells.forEach((c) => {
      if (c.item.clock) { this._renderClock(c); return; }
      const s = this._state(c.item.entity);
      const broken = isBroken(s);
      const n = numeric(s);
      const unit = c.item.unit === undefined || c.item.unit === null
        ? unitOf(s) : c.item.unit;
      const text = broken ? '—'
        : (n === null ? (s ? s.state : '—') : fmt(n, c.item.decimals));
      c.value.innerHTML = unit && !broken ? `${text}<small>${unit}</small>` : text;
      c.label.textContent = c.item.name || friendly(s, c.item.entity);
      if (c.icon) {
        c.icon.setAttribute('icon',
          c.item.icon || (s && s.attributes.icon) || classIcon(s, c.item.entity));
      }
    });
  }
}

/* ================================================================== *
 * Button card - scenes, scripts, automations
 *
 * Every other card in this bundle reflects a state. A script or a scene has
 * none: you press "Goodnight", the house does fifteen things over the next
 * minute, and the entity you pressed looks exactly as it did before. So this
 * card's whole design problem is feedback - the panel has to say "yes, that
 * landed" itself, because the state will not say it.
 *
 * It does that three ways: the press scales the button (transform, so it is
 * free), a haptic fires, and the button holds an accent tick for a second and
 * a bit afterwards. A script that does report `on` while it runs keeps the
 * accent for as long as it is running.
 *
 * The other half of the problem is misfires. "Goodnight" at four in the
 * afternoon is a genuinely annoying thing to do to a household, and a wall
 * panel is exactly the sort of thing people brush past. `confirm: true` makes
 * a button ask for a second tap.
 * ================================================================== */

const BUTTON_CSS = `
.pad {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  flex: 1 1 auto;
  min-height: 0;
  align-content: stretch;
  pointer-events: auto;
}
.btn {
  /* (100% - the gaps) / columns, and shrink 0 - otherwise four buttons squeeze
     onto one row instead of wrapping, and a 60px-wide target is not a target
     on a wall panel. */
  flex: 1 0 calc((100% - (var(--ns-cols, 2) - 1) * 10px) / var(--ns-cols, 2));
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 8px;
  border: 0;
  border-radius: calc(var(--ns-rk, 1) * 18px);
  background: var(--ns-surface-2);
  color: var(--ns-text);
  font-family: inherit;
  cursor: pointer;
  -webkit-tap-highlight-color: transparent;
  touch-action: manipulation;
  transition: transform .1s ease-out;
}
.btn:active { transform: scale(.96); }
.btn ha-icon {
  --mdc-icon-size: calc(40px * var(--ns-icon-scale, 1));
  color: var(--ns-muted);
  flex: none;
}
.btn .bl {
  font-size: 18px;
  font-weight: 600;
  line-height: 22px;
  letter-spacing: -0.01em;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* fired, running, or waiting for the second tap - all three are "this button
   is what you are dealing with right now" */
.btn.hot { background: var(--ns-accent-dim); }
.btn.hot ha-icon, .btn.hot .bl { color: var(--ns-accent); }
.btn.ask .bl { color: var(--ns-accent); }
/* three across is narrow; shrink to stay readable rather than clipped */
.pad[data-cols="3"] .btn ha-icon { --mdc-icon-size: calc(32px * var(--ns-icon-scale, 1)); }
.pad[data-cols="3"] .btn .bl { font-size: 15px; line-height: 19px; }
/* four across: narrower still */
.pad[data-cols="4"] .btn { padding: 6px; gap: 6px; }
.pad[data-cols="4"] .btn ha-icon { --mdc-icon-size: calc(28px * var(--ns-icon-scale, 1)); }
.pad[data-cols="4"] .btn .bl { font-size: 13px; line-height: 17px; }
/* icon only: the icon is sized to the button - 60% of its shorter side - so a
   tall button gets a big icon at any column count. cqmin is the button's own
   box; icon_scale (--ns-icon-scale) enlarges it further for icon sets drawn
   with a margin inside their frame. */
.btn.nolabel .bl { display: none; }
.btn.nolabel { container-type: size; }
.btn.nolabel ha-icon,
.pad[data-cols] .btn.nolabel ha-icon { --mdc-icon-size: calc(60cqmin * var(--ns-icon-scale, 1)); }
/* painted from an attribute (color_attribute): the colour is the whole
   button, and the icon and name pick black or white to stay readable on it.
   After .hot on purpose - the attribute is the state, and it wins. */
.btn.painted { background: var(--ns-btn-bg); }
/* the button card's icons are white, lit or not; the switch card shares this
   sheet and keeps its grey, which is what says "off" there */
.bpad .btn ha-icon, .bpad .btn.hot ha-icon { color: var(--ns-text); }
.btn.painted ha-icon, .btn.painted .bl { color: var(--ns-btn-fg); }
.btn[disabled] { opacity: .45; }
`;

/* The control card whose sheet a button's long_press: sheet borrows, by domain. */
const SHEET_CARDS = {
  light: 'nspanel-light-card',
  cover: 'nspanel-cover-card',
  media_player: 'nspanel-media-card',
};

/* What to call for a bare entity, by domain. Anything not listed toggles,
   which is the right answer for lights, switches, fans and input_booleans. */
const BUTTON_SERVICE = {
  script: ['script', 'turn_on'],
  scene: ['scene', 'turn_on'],
  automation: ['automation', 'trigger'],
  button: ['button', 'press'],
  input_button: ['input_button', 'press'],
  vacuum: ['vacuum', 'start'],
};

/* Any CSS colour - a name like 'Purple', hex, rgb() - as [r, g, b], or null if
   the browser does not know it. A 2D context normalises whatever it is given,
   so there is no table of colour names to keep here. Cached: a button asks on
   every render. */
const _colourCache = new Map();
let _colourCtx = null;
function parseColour(c) {
  if (_colourCache.has(c)) return _colourCache.get(c);
  if (!_colourCtx) _colourCtx = document.createElement('canvas').getContext('2d');
  let rgb = null;
  if (_colourCtx) {
    // Two sentinels: an unknown colour leaves fillStyle as it was, so it reads
    // back as the sentinel - and the two sentinels differ.
    const probe = (sentinel) => {
      _colourCtx.fillStyle = sentinel;
      _colourCtx.fillStyle = c;
      return _colourCtx.fillStyle;
    };
    const a = probe('#010203');
    const b = probe('#040506');
    if (a === b) {
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(a);
      const n = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(a);
      if (m) rgb = [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
      else if (n) rgb = [Number(n[1]), Number(n[2]), Number(n[3])];
    }
  }
  _colourCache.set(c, rgb);
  return rgb;
}

/* An action the way a button states it: `service` (domain.service) with
   optional `data`, else the service the entity's domain implies, else
   homeassistant.toggle. The entity goes in as entity_id unless data names one.
   The media card's favourites and tap use the same keys, so they read the same. */
function fireAction(hass, item) {
  const parts = item.service ? item.service.split('.') : null;
  const byDomain = item.entity ? BUTTON_SERVICE[item.entity.split('.')[0]] : null;
  const domain = parts ? parts[0] : (byDomain ? byDomain[0] : 'homeassistant');
  const service = parts ? parts[1] : (byDomain ? byDomain[1] : 'toggle');
  const data = Object.assign({}, item.data || {});
  if (item.entity && !data.entity_id) data.entity_id = item.entity;
  if (hass) hass.callService(domain, service, data);
}

const BUTTON_ICONS = {
  script: 'mdi:script-text-outline',
  scene: 'mdi:palette-outline',
  automation: 'mdi:robot-outline',
};

class NsPanelButtonCard extends NsInfoCard {
  static get cardType() { return 'nspanel-button-card'; }
  static get extraCss() { return BUTTON_CSS; }
  static get requiresEntity() { return false; }
  static get accent() { return '#8ddba4'; }
  static get defaultOptions() {
    return {
      buttons: [], columns: 2, haptics: true, confirm: false,
      confirm_text: 'Tap again', feedback_ms: 1200, more_info: true, show_name: true,
      icon_scale: 1, colors: null, long_press: null, long_press_ms: 500,
    };
  }

  /* 1 to 4 across, and never more than there are buttons: a half-width
     button with empty space beside it just looks like a mistake, and the
     compact styling belongs to three and four across. Four is for icon rows -
     open / stop / close / one more - at about 105px a button on a Pro 86. */
  get _columns() {
    const cols = clamp(Math.round(this._config.columns) || 2, 1, 4);
    return Math.max(1, Math.min(cols, this._items.length));
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('script.') === 0 ||
          e.indexOf('scene.') === 0)
      : null;
    return { entity: found || 'script.example', height: 140 };
  }

  setConfig(config) {
    super.setConfig(config);
    if (!this._items.length) {
      throw new Error(
        `${this.constructor.cardType}: needs an "entity", or "buttons" with at least one`);
    }
  }

  /* One button from `entity`, or a list from `buttons`. The shorthand exists
     because a single big button is the common case and should not need a
     list to say so. */
  get _items() {
    const cfg = this._config;
    const list = Array.isArray(cfg.buttons) && cfg.buttons.length
      ? cfg.buttons
      : (cfg.entity ? [{ entity: cfg.entity, name: cfg.title || cfg.name, icon: cfg.icon }] : []);
    return list
      .map((it) => (typeof it === 'string' ? { entity: it } : it))
      .filter((it) => it && (it.entity || it.service))
      .slice(0, 6);
  }

  _entityIds() {
    const ids = [];
    this._items.forEach((i) => {
      if (i.entity) ids.push(i.entity);
      if (i.state_entity) ids.push(i.state_entity);
      if (i.color_entity) ids.push(i.color_entity);
    });
    return ids;
  }

  /* What lights the button: `state_entity` when given, else the button's own
     entity - a running script, a switch or boolean that is on. */
  _lit(item) {
    const id = item.state_entity || item.entity;
    const s = id ? this._state(id) : null;
    return !!s && s.state === 'on';
  }

  _showName(item) {
    return item.show_name === undefined ? !!this._config.show_name : !!item.show_name;
  }

  /* color_attribute: the button's colour, read from an attribute of
     color_entity (default: the button's own entity). Black, none or empty
     mean "not painted" - the normal button - since a black button on this
     card reads as a hole. `colors` on the card maps names to your palette
     (CSS purple is a dark #800080); a name it does not map is used as is.
     Returns { bg, fg } or null. */
  _paint(item) {
    if (!item.color_attribute) return null;
    const id = item.color_entity || item.entity;
    const s = id ? this._state(id) : null;
    const raw = s && s.attributes ? s.attributes[item.color_attribute] : null;
    const name = raw === null || raw === undefined ? '' : String(raw).trim();
    const low = name.toLowerCase();
    if (!name || low === 'black' || low === 'none') return null;
    const map = this._config.colors || {};
    const key = Object.keys(map).find((k) => k.toLowerCase() === low);
    const bg = key ? String(map[key]) : name;
    const rgb = parseColour(bg);
    if (!rgb) return null;
    const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
    return { bg, fg: lum > 150 ? '#14161a' : '#ffffff' };
  }

  _teardown() {
    (this._timers || []).forEach((t) => clearTimeout(t));
    this._timers = [];
  }

  _later(fn, ms) {
    this._timers = this._timers || [];
    const t = setTimeout(fn, ms);
    this._timers.push(t);
    return t;
  }

  _label(item) {
    const s = item.entity ? this._state(item.entity) : null;
    return item.name || friendly(s, item.entity) || 'Run';
  }

  _icon(item) {
    const s = item.entity ? this._state(item.entity) : null;
    if (item.icon) return item.icon;
    if (s && s.attributes && s.attributes.icon) return s.attributes.icon;
    const domain = item.entity ? item.entity.split('.')[0] : '';
    return BUTTON_ICONS[domain] || 'mdi:gesture-tap-button';
  }

  _fire(item) { fireAction(this._hass, item); }

  _press(b) {
    if (this._config.haptics) haptic(this, 'light');

    // confirm: the first tap arms, the second fires. The armed state times out
    // on its own so a half-pressed button never sits there waiting.
    const wants = b.item.confirm === undefined ? this._config.confirm : b.item.confirm;
    if (wants && !b.armed) {
      b.armed = true;
      b.el.classList.add('ask');
      b.label.textContent = b.item.confirm_text || this._config.confirm_text;
      this._later(() => {
        b.armed = false;
        b.el.classList.remove('ask');
        this._scheduleRender();
      }, 3000);
      return;
    }
    b.armed = false;
    b.el.classList.remove('ask');

    this._fire(b.item);

    // The acknowledgement. Nothing in the state will confirm this for us.
    b.fired = true;
    b.el.classList.add('hot');
    this._later(() => {
      b.fired = false;
      this._scheduleRender();
    }, this._config.feedback_ms);
    this._scheduleRender();
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="content"><div class="pad bpad"></div></div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    const pad = this.shadowRoot.querySelector('.pad');
    const items = this._items;
    pad.style.setProperty('--ns-cols', String(this._columns));
    pad.setAttribute('data-cols', String(this._columns));

    this._btns = items.map((item) => {
      const el = document.createElement('button');
      el.className = 'btn' + (this._showName(item) ? '' : ' nolabel');
      const scale = Number(item.icon_scale !== undefined ? item.icon_scale : this._config.icon_scale);
      if (scale && scale !== 1) el.style.setProperty('--ns-icon-scale', String(scale));
      // a colour of its own: the lit state uses it instead of the card's accent
      if (item.color) {
        el.style.setProperty('--ns-accent', String(item.color));
        el.style.setProperty('--ns-accent-dim', tintStops(item.color).weak);
      }
      el.innerHTML = '<ha-icon></ha-icon><div class="bl"></div>';
      const b = {
        item, el,
        icon: el.querySelector('ha-icon'),
        label: el.querySelector('.bl'),
        armed: false,
        fired: false,
      };
      el.addEventListener('click', () => {
        // the release after a long-press is not also a press
        if (b.longFired) { b.longFired = false; return; }
        this._press(b);
      });
      this._bindLongPress(b);
      pad.appendChild(el);
      return b;
    });
  }

  /* A long-press, timed here rather than left to the browser's contextmenu:
     a mouse never sends one for a held button, and the companion app's WebView
     often swallows it. Movement past 8px is a scroll or a swipe, not a press. */
  _bindLongPress(b) {
    const el = b.el;
    let timer = null;
    let sx = 0;
    let sy = 0;
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      b.longFired = false;
      sx = e.clientX;
      sy = e.clientY;
      cancel();
      if (this._longPressFor(b.item) === 'none') return;
      timer = setTimeout(() => {
        timer = null;
        b.longFired = true;
        if (this._config.haptics) haptic(this, 'medium');
        this._longPress(b.item);
      }, this._config.long_press_ms);
    });
    el.addEventListener('pointermove', (e) => {
      if (timer && (Math.abs(e.clientX - sx) > 8 || Math.abs(e.clientY - sy) > 8)) cancel();
    });
    el.addEventListener('pointerup', cancel);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('pointerleave', cancel);
    // the browser's own long-press menu has nothing to offer here
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  /* long_press, per button or for the card: 'sheet' (our full-screen control
     for the button's entity), 'more-info' (HA's dialog) or 'none'. Unset, it
     is what more_info always meant: HA's dialog, or nothing with more_info off. */
  _longPressFor(item) {
    if (!item.entity) return 'none';
    const lp = item.long_press || this._config.long_press;
    if (lp) return lp;
    return this._config.more_info ? 'more-info' : 'none';
  }

  _longPress(item) {
    const mode = this._longPressFor(item);
    if (mode === 'sheet') {
      const tag = SHEET_CARDS[item.entity.split('.')[0]];
      if (tag) { this._sheetCard(item.entity, tag)._openSheet(); return; }
    }
    if (mode !== 'none') moreInfo(this, item.entity);
  }

  /* The sheet belongs to a control card, so a button borrows one: a light,
     cover or media card for its entity that is never put on the page. It owns
     the sheet while it is open, and _render below hands it every new hass, so
     the sheet stays as live as it is from the card itself. */
  _sheetCard(entity, tag) {
    this._sheetCards = this._sheetCards || {};
    let c = this._sheetCards[entity];
    if (!c) {
      c = document.createElement(tag);
      c.setConfig({ entity, accent: this._config.accent || undefined });
      this._sheetCards[entity] = c;
    }
    if (this._hass) c.hass = this._hass;
    return c;
  }

  _render() {
    if (!this._btns) return;
    Object.keys(this._sheetCards || {}).forEach((id) => {
      if (this._hass) this._sheetCards[id].hass = this._hass;
    });
    this._btns.forEach((b) => {
      const s = b.item.entity ? this._state(b.item.entity) : null;
      // Not isBroken(): that counts `unknown` as broken, which is the normal
      // resting state of a scene or a button that has never been fired. Only a
      // missing or unavailable entity is actually a dead button.
      const broken = b.item.entity ? (!s || s.state === 'unavailable') : false;

      b.el.classList.toggle('hot', b.fired || this._lit(b.item));
      // only written when it changes: this runs on every state change
      const paint = broken ? null : this._paint(b.item);
      const stamp = paint ? `${paint.bg}|${paint.fg}` : '';
      if (stamp !== b.painted) {
        b.painted = stamp;
        b.el.classList.toggle('painted', !!paint);
        if (paint) {
          b.el.style.setProperty('--ns-btn-bg', paint.bg);
          b.el.style.setProperty('--ns-btn-fg', paint.fg);
        }
      }
      if (broken) b.el.setAttribute('disabled', ''); else b.el.removeAttribute('disabled');

      const icon = broken ? 'mdi:alert-circle-outline'
        : (b.fired ? 'mdi:check' : this._icon(b.item));
      b.icon.setAttribute('icon', icon);
      if (!b.armed) b.label.textContent = this._label(b.item);
    });
  }
}

/* ================================================================== *
 * Switch card - things that are on or off
 *
 * The button card fires and forgets; this one reflects. A tile per
 * switch, lit in the accent while it is on, and the tap is echoed at once
 * so a slow round-trip never shows the old state under a finger.
 * ================================================================== */

const SWITCH_CSS = `
.btn .st { font-size: 14px; line-height: 18px; color: var(--ns-muted); }
.btn.nostate .st { display: none; }
.btn.on { background: var(--ns-accent-dim); }
.btn.on ha-icon, .btn.on .bl { color: var(--ns-accent); }
.pad[data-cols="3"] .btn .st { font-size: 13px; line-height: 16px; }
`;

/* What the entity picker offers, and what the card is for: anything whose
   whole story is on or off. Lights have their own card. */
const SWITCH_DOMAINS = ['switch', 'input_boolean', 'fan', 'automation', 'humidifier', 'siren', 'remote'];

/* [on, off] icons by domain, for entities that carry none of their own */
const SWITCH_ICONS = {
  switch: ['mdi:toggle-switch-variant', 'mdi:toggle-switch-variant-off'],
  input_boolean: ['mdi:toggle-switch-variant', 'mdi:toggle-switch-variant-off'],
  fan: ['mdi:fan', 'mdi:fan-off'],
  automation: ['mdi:robot', 'mdi:robot-off'],
  humidifier: ['mdi:air-humidifier', 'mdi:air-humidifier-off'],
  siren: ['mdi:bullhorn', 'mdi:bullhorn-outline'],
  remote: ['mdi:remote', 'mdi:remote-off'],
};

class NsPanelSwitchCard extends NsInfoCard {
  static get cardType() { return 'nspanel-switch-card'; }
  static get extraCss() { return BUTTON_CSS + SWITCH_CSS; }
  static get requiresEntity() { return false; }
  static get accent() { return '#ffb74a'; }
  static get defaultOptions() {
    return {
      switches: [], columns: 2, haptics: true, echo_ms: 1500,
      on_text: 'On', off_text: 'Off', more_info: true, show_name: true, show_state: true,
    };
  }

  get _columns() {
    const cols = clamp(Math.round(this._config.columns) || 2, 1, 3);
    return Math.max(1, Math.min(cols, this._items.length));
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('switch.') === 0 ||
          e.indexOf('input_boolean.') === 0)
      : null;
    return { entity: found || 'switch.example', height: 140 };
  }

  setConfig(config) {
    super.setConfig(config);
    if (!this._items.length) {
      throw new Error(
        `${this.constructor.cardType}: needs an "entity", or "switches" with at least one`);
    }
  }

  /* One switch from `entity`, or a list from `switches`, like the button card. */
  get _items() {
    const cfg = this._config;
    const list = Array.isArray(cfg.switches) && cfg.switches.length
      ? cfg.switches
      : (cfg.entity ? [{ entity: cfg.entity, name: cfg.title || cfg.name, icon: cfg.icon }] : []);
    return list
      .map((it) => (typeof it === 'string' ? { entity: it } : it))
      .filter((it) => it && it.entity)
      .slice(0, 6);
  }

  _entityIds() { return this._items.map((i) => i.entity); }

  _teardown() {
    (this._timers || []).forEach((t) => clearTimeout(t));
    this._timers = [];
  }

  _later(fn, ms) {
    this._timers = this._timers || [];
    const t = setTimeout(fn, ms);
    this._timers.push(t);
    return t;
  }

  /* The state as shown: the tap's for echo_ms after it, then HA's. */
  _isOn(b) {
    if (b.local !== null && Date.now() < b.localUntil) return b.local;
    b.local = null;
    const s = this._state(b.item.entity);
    return !!s && s.state === 'on';
  }

  _icon(b, on) {
    if (b.item.icon) return b.item.icon;
    const s = this._state(b.item.entity);
    if (s && s.attributes && s.attributes.icon) return s.attributes.icon;
    const pair = SWITCH_ICONS[b.item.entity.split('.')[0]] || SWITCH_ICONS.switch;
    return on ? pair[0] : pair[1];
  }

  /* turn_on / turn_off rather than toggle: with the echo, the tap says what it
     wants, and two quick taps cannot race the round-trip into the wrong state. */
  _press(b) {
    if (this._config.haptics) haptic(this, 'light');
    const on = !this._isOn(b);
    b.local = on;
    b.localUntil = Date.now() + this._config.echo_ms;
    if (this._hass) {
      this._hass.callService('homeassistant', on ? 'turn_on' : 'turn_off',
        { entity_id: b.item.entity });
    }
    this._scheduleRender();
    this._later(() => this._scheduleRender(), this._config.echo_ms + 20);
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="content"><div class="pad"></div></div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    const pad = this.shadowRoot.querySelector('.pad');
    pad.style.setProperty('--ns-cols', String(this._columns));
    pad.setAttribute('data-cols', String(this._columns));

    const flag = (item, key) => (item[key] === undefined ? !!this._config[key] : !!item[key]);
    this._btns = this._items.map((item) => {
      const el = document.createElement('button');
      // without the name the icon takes its room; without both the tile is
      // the icon alone, and the lit colour is the state
      el.className = 'btn' + (flag(item, 'show_name') ? '' : ' nolabel') +
        (flag(item, 'show_state') ? '' : ' nostate');
      el.innerHTML = '<ha-icon></ha-icon><div class="bl"></div><div class="st"></div>';
      const b = {
        item, el,
        icon: el.querySelector('ha-icon'),
        label: el.querySelector('.bl'),
        state: el.querySelector('.st'),
        local: null,
        localUntil: 0,
      };
      el.addEventListener('click', () => this._press(b));
      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        if (this._config.more_info) moreInfo(this, item.entity);
      });
      pad.appendChild(el);
      return b;
    });
  }

  _render() {
    if (!this._btns) return;
    this._btns.forEach((b) => {
      const s = this._state(b.item.entity);
      const broken = !s || s.state === 'unavailable';
      const on = !broken && this._isOn(b);
      b.el.classList.toggle('on', on);
      if (broken) b.el.setAttribute('disabled', ''); else b.el.removeAttribute('disabled');
      b.icon.setAttribute('icon', broken ? 'mdi:alert-circle-outline' : this._icon(b, on));
      b.label.textContent = b.item.name || friendly(s, b.item.entity);
      b.state.textContent = broken ? 'Unavailable'
        : (on ? this._config.on_text : this._config.off_text);
    });
  }
}

/* ================================================================== *
 * Alarm card - arm and disarm, with the keypad when HA wants a code
 *
 * Disarmed shows a button per mode; anything else shows Disarm. The state
 * line is the whole point: red when armed, amber while it is thinking,
 * the card itself tinted when it has gone off.
 * ================================================================== */

/* key, label, service, supported_features bit, icon */
const ALARM_MODES = [
  ['home', 'Home', 'alarm_arm_home', 1, 'mdi:shield-home'],
  ['away', 'Away', 'alarm_arm_away', 2, 'mdi:shield-lock'],
  ['night', 'Night', 'alarm_arm_night', 4, 'mdi:shield-moon'],
  ['custom_bypass', 'Bypass', 'alarm_arm_custom_bypass', 16, 'mdi:shield-half-full'],
  ['vacation', 'Vacation', 'alarm_arm_vacation', 32, 'mdi:shield-airplane'],
];

/* label, colour (null = the card's accent), icon */
const ALARM_LOOK = {
  disarmed: ['Disarmed', null, 'mdi:shield-off-outline'],
  armed_home: ['Armed home', '#f87171', 'mdi:shield-home'],
  armed_away: ['Armed away', '#f87171', 'mdi:shield-lock'],
  armed_night: ['Armed night', '#f87171', 'mdi:shield-moon'],
  armed_vacation: ['Armed vacation', '#f87171', 'mdi:shield-airplane'],
  armed_custom_bypass: ['Armed (bypass)', '#f87171', 'mdi:shield-half-full'],
  arming: ['Arming\u2026', '#ffb74a', 'mdi:shield-sync'],
  pending: ['Pending\u2026', '#ffb74a', 'mdi:shield-alert'],
  triggered: ['TRIGGERED', '#f87171', 'mdi:bell-ring'],
};

const ALARM_CSS = `
.al { display: flex; flex-direction: column; height: 100%; gap: 10px; pointer-events: auto; }
.al .head { flex: 1 1 auto; min-height: 0; display: flex; align-items: center; gap: 14px; cursor: pointer; }
.al .head ha-icon { --mdc-icon-size: 46px; color: var(--al-color); flex: none; }
.al .who { flex: 1; min-width: 0; }
.al .st {
  font-size: 24px; font-weight: 700; line-height: 1.15; letter-spacing: -0.01em;
  color: var(--al-color);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.al .sub {
  font-size: 14px; font-weight: 500; color: var(--ns-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.al .arow { display: flex; gap: 10px; height: 60px; flex: none; }
.al .ab {
  flex: 1 1 0; min-width: 0;
  display: flex; align-items: center; justify-content: center; gap: 10px;
  padding: 0 12px; border: 0; border-radius: calc(var(--ns-rk, 1) * 16px);
  background: var(--ns-surface-2); color: var(--ns-text);
  font-family: inherit; font-size: 17px; font-weight: 600;
  cursor: pointer; -webkit-tap-highlight-color: transparent; touch-action: manipulation;
  transition: transform .1s ease-out;
}
.al .ab:active { transform: scale(.96); }
.al .ab ha-icon { --mdc-icon-size: 24px; color: var(--ns-accent); flex: none; }
.al .ab span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.al .arow[data-n="3"] .ab, .al .arow[data-n="4"] .ab, .al .arow[data-n="5"] .ab
  { font-size: 15px; gap: 6px; padding: 0 6px; }
.al .arow[data-n="3"] .ab ha-icon, .al .arow[data-n="4"] .ab ha-icon, .al .arow[data-n="5"] .ab ha-icon
  { --mdc-icon-size: 20px; }
/* gone off: the whole card says so, once, without pulsing */
.card.info.triggered { background: rgba(248,113,113,.22); }
.card.info.triggered .ab ha-icon { color: var(--ns-text); }
`;

class NsPanelAlarmCard extends NsInfoCard {
  static get cardType() { return 'nspanel-alarm-card'; }
  static get extraCss() { return ALARM_CSS; }
  static get accent() { return '#8ddba4'; }
  static get defaultOptions() {
    return { modes: ['home', 'away'], sounds: true, haptics: true, more_info: true };
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('alarm_control_panel.') === 0)
      : null;
    return { entity: found || 'alarm_control_panel.home', height: 200 };
  }

  _teardown() {
    (this._timers || []).forEach((t) => clearTimeout(t));
    this._timers = [];
  }

  _later(fn, ms) {
    this._timers = this._timers || [];
    const t = setTimeout(fn, ms);
    this._timers.push(t);
    return t;
  }

  /* The config's list, in its order, minus what the entity says it cannot
     do. No supported_features at all: take the config's word for it. */
  _modes() {
    const s = this._stateObj;
    const a = (s && s.attributes) || {};
    const sup = typeof a.supported_features === 'number' ? a.supported_features : null;
    const cfg = this._config.modes;
    const wanted = Array.isArray(cfg) && cfg.length ? cfg : ['home', 'away'];
    return wanted
      .map((k) => ALARM_MODES.find((m) => m[0] === String(k)))
      .filter((m) => m && (sup === null || (sup & m[3]) !== 0));
  }

  /* Never without a code_format; always to disarm; to arm only when
     code_arm_required, which defaults to true. */
  _needsCode(arming) {
    const a = (this._stateObj && this._stateObj.attributes) || {};
    if (!a.code_format) return false;
    if (!arming) return true;
    return a.code_arm_required === undefined ? true : !!a.code_arm_required;
  }

  _act(service, label, arming) {
    if (this._config.haptics) haptic(this, 'light');
    if (!this._needsCode(arming)) { this._send(service, null); return; }
    const a = (this._stateObj && this._stateObj.attributes) || {};
    keypad().open({
      title: label,
      accent: this._accent(),
      text: a.code_format === 'text',
      onSubmit: (code) => this._send(service, code),
    });
  }

  /* Resolves to whether HA accepted it. hass.callService rejects on a
     refused code; a mock that returns nothing counts as accepted.
     The label is optimistic from the tap: HA sends the state_changed
     before it answers the call, so a label set on the answer would outlive
     the state. The state clears it, a refusal clears it, and so does twice
     echo_ms without either. */
  _send(service, code) {
    if (!this._hass) return Promise.resolve(false);
    const data = { entity_id: this._config.entity };
    if (code !== null && code !== undefined) data.code = code;
    this._pendingLabel = service === 'alarm_disarm' ? 'Disarming…' : 'Arming…';
    this._scheduleRender();
    this._later(() => { this._pendingLabel = null; this._scheduleRender(); },
      2 * (this._config.echo_ms || 1500));
    const refused = () => { this._pendingLabel = null; this._scheduleRender(); return false; };
    let p;
    try { p = this._hass.callService('alarm_control_panel', service, data); }
    catch (e) { return Promise.resolve(refused()); }
    if (!p || typeof p.then !== 'function') return Promise.resolve(true);
    return p.then(() => true, refused);
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="content"><div class="al">
          <div class="head">
            <ha-icon></ha-icon>
            <div class="who"><div class="st"></div><div class="sub"></div></div>
          </div>
          <div class="arow"></div>
        </div></div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._icon = this.shadowRoot.querySelector('.head ha-icon');
    this._st = this.shadowRoot.querySelector('.st');
    this._sub = this.shadowRoot.querySelector('.sub');
    this._row = this.shadowRoot.querySelector('.arow');
    this._rowKey = null;
    this._lastState = null;
    this._bindMoreInfo(this.shadowRoot.querySelector('.head'));
  }

  /* The button row is rebuilt only when what it should hold changes -
     disarmed vs not, and which modes - so a state tick never touches it. */
  _buttons(disarmed, modes, broken) {
    const key = broken ? 'none' : (disarmed ? 'arm:' + modes.map((m) => m[0]).join(',') : 'disarm');
    if (key === this._rowKey) return;
    this._rowKey = key;
    this._row.innerHTML = '';
    if (broken) { this._row.removeAttribute('data-n'); return; }
    const items = disarmed
      ? modes.map((m) => ({ icon: m[4], label: m[1], service: m[2], arming: true,
        title: 'Arm ' + m[1].toLowerCase() }))
      : [{ icon: 'mdi:shield-off-outline', label: 'Disarm', service: 'alarm_disarm',
        arming: false, title: 'Disarm' }];
    this._row.setAttribute('data-n', String(items.length));
    items.forEach((it) => {
      const b = document.createElement('button');
      b.className = 'ab';
      b.innerHTML = `<ha-icon icon="${it.icon}"></ha-icon><span>${it.label}</span>`;
      b.addEventListener('click', () => this._act(it.service, it.title, it.arming));
      this._row.appendChild(b);
    });
  }

  _render() {
    if (!this._card) return;
    const s = this._stateObj;
    const broken = !s || s.state === 'unavailable' || s.state === 'unknown';
    const look = (!broken && ALARM_LOOK[s.state]) || ['Unavailable', '#98a1b0', 'mdi:alert-circle-outline'];
    const color = look[1] || this._accent();
    if (s && s.state !== this._lastState) { this._lastState = s.state; this._pendingLabel = null; }

    this._card.style.setProperty('--al-color', color);
    this._card.classList.toggle('triggered', !broken && s.state === 'triggered');
    this._card.classList.toggle('broken', broken);
    // `icon` is the resting (disarmed) icon; the armed and alarm states keep their own
    this._icon.setAttribute('icon', (!broken && s.state === 'disarmed' && this._config.icon) || look[2]);
    this._st.textContent = this._pendingLabel || look[0];
    const by = s && s.attributes && s.attributes.changed_by;
    this._sub.textContent = this._title() + (by ? ' \u00b7 by ' + by : '');
    this._buttons(!broken && s.state === 'disarmed', this._modes(), broken);
  }
}

/* ---- the keypad: masked dots, 3x4 keys, one confirm ---- */

const KEYPAD_CSS = `
:host {
  position: fixed; inset: 0; z-index: 10000; overflow: hidden; display: block;
  font-family: Roboto, system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #f2f4f7; --ns-accent: #8ddba4;
}
* { box-sizing: border-box; }
.scrim { position: absolute; inset: 0; background: #0b0d10; opacity: 0; transition: opacity .16s linear; }
.scrim.in { opacity: .92; }
.wrap {
  position: absolute; inset: 0; display: flex; flex-direction: column; padding: 16px; gap: 12px;
  opacity: 0; transform: translate3d(0, 12px, 0);
  transition: opacity .18s linear, transform .18s cubic-bezier(.22,.61,.36,1);
}
.wrap.in { opacity: 1; transform: none; }
.head { display: flex; align-items: center; gap: 12px; flex: none; }
.title { font-size: 22px; font-weight: 700; letter-spacing: -0.01em; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.hint { font-size: 15px; color: #98a1b0; font-weight: 500; }
.hint.wrong { color: #f87171; }
.x {
  width: 56px; height: 56px; flex: none; border: 0; border-radius: 16px;
  background: rgba(255,255,255,.10); color: #fff; font-size: 24px; line-height: 1;
  cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent;
}
.dots { height: 28px; display: flex; justify-content: center; align-items: center; gap: 12px; flex: none; }
.dot { width: 14px; height: 14px; border-radius: 50%; background: rgba(255,255,255,.18); }
.dot.on { background: var(--ns-accent); }
.dots.wrong .dot.on { background: #f87171; }
.keys { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); grid-auto-rows: 1fr; gap: 10px; min-height: 0; }
.k {
  border: 0; border-radius: 16px; background: rgba(255,255,255,.10); color: #f2f4f7;
  font-family: inherit; font-size: 26px; font-weight: 600; font-variant-numeric: tabular-nums;
  cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent;
}
.k.m { background: rgba(255,255,255,.06); color: #98a1b0; }
.k:active { transform: scale(.96); }
input.t {
  display: none; width: 100%; height: 56px; border: 0; border-radius: 14px; padding: 0 16px;
  background: rgba(255,255,255,.08); color: #f2f4f7; font-size: 22px; letter-spacing: 4px; outline: none;
}
.text input.t { display: block; }
.text .dots, .text .keys { display: none; }
.ok {
  height: 58px; flex: none; border: 0; border-radius: 16px;
  background: var(--ns-accent); color: #0b0d10; font-family: inherit; font-size: 18px; font-weight: 700;
  cursor: pointer; touch-action: manipulation; -webkit-tap-highlight-color: transparent;
}
.ok[disabled] { opacity: .35; }
`;

class NsKeypad extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>${KEYPAD_CSS}</style>
      <div class="scrim"></div>
      <div class="wrap">
        <div class="head">
          <div style="flex:1;min-width:0"><div class="title"></div><div class="hint"></div></div>
          <button class="x" aria-label="Close">&#10005;</button>
        </div>
        <input class="t" type="password" inputmode="text" autocomplete="off">
        <div class="dots"></div>
        <div class="keys"></div>
        <button class="ok"></button>
      </div>
    `;
    const q = (sel) => this.shadowRoot.querySelector(sel);
    this._scrim = q('.scrim'); this._wrap = q('.wrap'); this._title = q('.title');
    this._hint = q('.hint'); this._dots = q('.dots'); this._keys = q('.keys');
    this._ok = q('.ok'); this._input = q('.t');
    this._code = '';
    this._busy = false;
    q('.x').addEventListener('click', () => this.close());
    this._scrim.addEventListener('click', () => this.close());
    ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '<'].forEach((k) => {
      const b = document.createElement('button');
      b.className = 'k' + (k === 'C' || k === '<' ? ' m' : '');
      b.textContent = k === '<' ? '\u232b' : k;
      b.addEventListener('click', () => this._tap(k));
      this._keys.appendChild(b);
    });
    this._input.addEventListener('input', () => this._draw());
    this._input.addEventListener('keydown', (e) => { if (e.key === 'Enter') this._submit(); });
    this._ok.addEventListener('click', () => this._submit());
  }

  /* opts: {title, hint, accent, text, onSubmit(code) -> Promise<bool>} */
  open(opts) {
    this._opts = Object.assign({ hint: 'Enter the code', accent: '#8ddba4', text: false }, opts);
    this.style.setProperty('--ns-accent', this._opts.accent);
    this._title.textContent = this._opts.title || '';
    this._ok.textContent = this._opts.title || 'OK';
    this._wrap.classList.toggle('text', !!this._opts.text);
    this._code = '';
    this._input.value = '';
    this._busy = false;
    this._setHint(false);
    this._draw();
    const host = (window.NsPanelCards && window.NsPanelCards.sheetHost) || document.body;
    if (this.parentNode !== host) {
      this.style.position = host === document.body ? 'fixed' : 'absolute';
      host.appendChild(this);
    }
    requestAnimationFrame(() => {
      this._scrim.classList.add('in');
      this._wrap.classList.add('in');
      if (this._opts.text) this._input.focus();
    });
  }

  close() {
    this._scrim.classList.remove('in');
    this._wrap.classList.remove('in');
    setTimeout(() => { if (this.parentNode) this.parentNode.removeChild(this); }, 200);
  }

  get _entered() { return this._opts && this._opts.text ? this._input.value : this._code; }

  _setHint(wrong) {
    this._hint.textContent = wrong ? 'Wrong code' : this._opts.hint;
    this._hint.classList.toggle('wrong', wrong);
    this._dots.classList.toggle('wrong', wrong);
  }

  _tap(k) {
    haptic(this, 'light');
    this._setHint(false);
    if (k === 'C') this._code = '';
    else if (k === '<') this._code = this._code.slice(0, -1);
    else if (this._code.length < 12) this._code += k;
    this._draw();
  }

  _draw() {
    const n = Math.max(4, this._code.length);
    while (this._dots.children.length < n) {
      const d = document.createElement('div'); d.className = 'dot'; this._dots.appendChild(d);
    }
    while (this._dots.children.length > n) this._dots.removeChild(this._dots.lastChild);
    Array.prototype.forEach.call(this._dots.children, (d, i) => d.classList.toggle('on', i < this._code.length));
    const ready = this._entered.length > 0 && !this._busy;
    if (ready) this._ok.removeAttribute('disabled'); else this._ok.setAttribute('disabled', '');
  }

  _submit() {
    const code = this._entered;
    if (!code || this._busy) return;
    haptic(this, 'medium');
    this._busy = true;
    this._ok.textContent = '\u2026';
    this._draw();
    Promise.resolve(this._opts.onSubmit(code)).then((ok) => {
      this._busy = false;
      this._ok.textContent = this._opts.title || 'OK';
      if (ok) { this.close(); return; }
      this._code = '';
      this._input.value = '';
      this._setHint(true);
      this._draw();
      setTimeout(() => { if (this.parentNode) this._setHint(false); }, 2000);
    });
  }
}
customElements.define('ns-keypad', NsKeypad);

let _keypad = null;
function keypad() {
  if (!_keypad) _keypad = document.createElement('ns-keypad');
  return _keypad;
}

/* ================================================================== *
 * Status card - is the house alright?
 *
 * Quiet when everything is normal, loud when it is not. With only_problems
 * the usual state of this card is an empty one, which is the fastest thing
 * on the panel to read.
 * ================================================================== */

/* What counts as "not normal", by domain. Anything not listed here is never a
   problem unless the card config says so with problem_when. */
const PROBLEM_WHEN = {
  lock: ['unlocked', 'open', 'opening', 'jammed'],
  cover: ['open', 'opening'],
  binary_sensor: ['on'],
  input_boolean: ['on'],
  switch: ['on'],
  person: ['not_home'],
  device_tracker: ['not_home'],
};

class NsPanelStatusCard extends NsInfoCard {
  static get cardType() { return 'nspanel-status-card'; }
  static get requiresEntity() { return false; }
  static get accent() { return '#f0a03c'; }
  static get defaultOptions() {
    return { entities: [], only_problems: false, columns: 2, all_clear: 'All clear' };
  }

  /* 1, 2 or 3 across. More than 3 on a Pro 86's 480px page is a list of things
     you cannot read, let alone hit. A Pro 120 has the width to carry more, but
     the hitboxes are the point, not the pixels, so the ceiling stays. */
  get _columns() {
    return clamp(Math.round(this._config.columns) || 2, 1, 3);
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).filter((e) => e.indexOf('binary_sensor.') === 0).slice(0, 4)
      : [];
    return { entities: found.length ? found : ['binary_sensor.example'], height: 200 };
  }

  setConfig(config) {
    super.setConfig(config);
    if (!this._items.length) {
      throw new Error(`${this.constructor.cardType}: "entities" needs at least one entity`);
    }
  }

  get _items() {
    const list = Array.isArray(this._config.entities) ? this._config.entities : [];
    return list
      .map((it) => (typeof it === 'string' ? { entity: it } : it))
      .filter((it) => it && it.entity);
  }

  _entityIds() { return this._items.map((i) => i.entity); }

  _isProblem(item, s) {
    if (!s) return true;                    // a missing entity is itself a problem
    if (s.state === 'unavailable' || s.state === 'unknown') return true;
    if (Array.isArray(item.problem_when)) return item.problem_when.indexOf(s.state) !== -1;
    const list = PROBLEM_WHEN[item.entity.split('.')[0]];
    return list ? list.indexOf(s.state) !== -1 : false;
  }

  _stateLabel(item, s) {
    if (!s) return 'Missing';
    if (s.state === 'unavailable') return 'Unavailable';
    if (s.state === 'unknown') return 'Unknown';
    if (item.entity.split('.')[0] === 'binary_sensor') {
      const c = deviceClass(s);
      const on = s.state === 'on';
      if (c === 'door' || c === 'window' || c === 'garage_door' || c === 'opening') {
        return on ? 'Open' : 'Closed';
      }
      if (c === 'motion' || c === 'occupancy') return on ? 'Detected' : 'Clear';
      if (c === 'moisture') return on ? 'Wet' : 'Dry';
      if (c === 'problem') return on ? 'Problem' : 'OK';
      return on ? 'On' : 'Off';
    }
    return s.state.charAt(0).toUpperCase() + s.state.slice(1).replace(/_/g, ' ');
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="content">
          <div class="grid"></div>
          <div class="clear" hidden>
            <ha-icon icon="mdi:check-circle-outline"></ha-icon>
            <div></div>
          </div>
        </div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._grid = this.shadowRoot.querySelector('.grid');
    this._grid.style.setProperty('--ns-cols', String(this._columns));
    this._grid.setAttribute('data-cols', String(this._columns));
    this._clear = this.shadowRoot.querySelector('.clear');
    this._clear.querySelector('div').textContent = this._config.all_clear;

    // Every tile is built once and hidden when not shown. Rebuilding the grid
    // on each state change would be the one expensive thing this card could do.
    this._tiles = this._items.map((item) => {
      const el = document.createElement('button');
      el.className = 'tile';
      el.innerHTML = '<ha-icon></ha-icon><div class="tt">' +
        '<div class="tn"></div><div class="ts"></div></div>';
      el.addEventListener('click', () => {
        if (this._config.more_info) moreInfo(this, item.entity);
      });
      this._grid.appendChild(el);
      return {
        item,
        el,
        icon: el.querySelector('ha-icon'),
        name: el.querySelector('.tn'),
        sub: el.querySelector('.ts'),
      };
    });
  }

  _render() {
    if (!this._tiles) return;
    let problems = 0;
    this._tiles.forEach((t) => {
      const s = this._state(t.item.entity);
      const bad = this._isProblem(t.item, s);
      if (bad) problems++;
      const hidden = this._config.only_problems && !bad;
      t.el.hidden = hidden;
      if (hidden) return;
      t.el.classList.toggle('alert', bad);
      t.icon.setAttribute('icon',
        t.item.icon || (s && s.attributes.icon) || classIcon(s, t.item.entity));
      t.name.textContent = t.item.name || friendly(s, t.item.entity);
      t.sub.textContent = this._stateLabel(t.item, s);
    });
    const showClear = this._config.only_problems && problems === 0;
    this._clear.hidden = !showClear;
    this._grid.hidden = showClear;
  }
}

/* ================================================================== *
 * Climate card - the setpoint under the same thumb as everything else
 *
 * A control card, so it is an NsBaseCard: drag sets the target temperature
 * across the thermostat's own min/max, and the long-press sheet carries the
 * HVAC modes. Tap opens more-info rather than toggling - switching a heating
 * system off by brushing past the panel is a bad afternoon.
 * ================================================================== */

const HVAC_ICONS = {
  off: 'mdi:power',
  heat: 'mdi:fire',
  cool: 'mdi:snowflake',
  heat_cool: 'mdi:sun-snowflake-variant',
  auto: 'mdi:thermostat-auto',
  dry: 'mdi:water-percent',
  fan_only: 'mdi:fan',
};

const HVAC_LABELS = {
  off: 'Off',
  heat: 'Heat',
  cool: 'Cool',
  heat_cool: 'Auto',
  auto: 'Auto',
  dry: 'Dry',
  fan_only: 'Fan',
};

class NsPanelClimateCard extends NsBaseCard {
  static get cardType() { return 'nspanel-climate-card'; }
  static get domain() { return 'climate'; }
  static get accent() { return '#ff8a65'; }
  /* step in degrees, not percent - the base default of 5 would be absurd here.
     more_info because this card's tap opens the dialog instead of toggling. */
  static get defaultOptions() {
    return {
      step: 0.5, more_info: true, min: null, max: null,
      show_icon: true, text_color: null, show_value: true, show_state: true,
    };
  }
  static get defaultPresets() {
    return [
      { name: 'Eco', temperature: 17 },
      { name: 'Day', temperature: 20.5 },
      { name: 'Warm', temperature: 22 },
    ];
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('climate.') === 0)
      : null;
    return { entity: found || 'climate.example', height: 220 };
  }

  /* The thermostat's own limits unless the config narrows them, which is worth
     doing: 7-35 makes every drag a wild one. */
  _range() {
    const s = this._stateObj;
    const a = (s && s.attributes) || {};
    const min = typeof this._config.min === 'number' ? this._config.min
      : (typeof a.min_temp === 'number' ? a.min_temp : 7);
    const max = typeof this._config.max === 'number' ? this._config.max
      : (typeof a.max_temp === 'number' ? a.max_temp : 35);
    return { min, max: max > min ? max : min + 1 };
  }

  _target() {
    const s = this._stateObj;
    const a = (s && s.attributes) || {};
    if (typeof a.temperature === 'number') return a.temperature;
    // A heat_cool thermostat has no single target; the midpoint is the honest
    // thing to drag, and the sheet shows the real state text.
    if (typeof a.target_temp_low === 'number' && typeof a.target_temp_high === 'number') {
      return (a.target_temp_low + a.target_temp_high) / 2;
    }
    return this._range().min;
  }

  _entityValue() {
    const r = this._range();
    return clamp((this._target() - r.min) / (r.max - r.min), 0, 1);
  }

  /* Back from 0..1 to degrees, rounded to the configured step so the panel
     never sends 20.4999 to a thermostat that shows whole halves. */
  _degrees(v) {
    const r = this._range();
    const step = this._config.step || 0.5;
    const raw = r.min + v * (r.max - r.min);
    return clamp(Math.round(raw / step) * step, r.min, r.max);
  }

  _hvacModes() {
    const s = this._stateObj;
    const modes = (s && s.attributes && s.attributes.hvac_modes) || [];
    return modes.filter((m) => HVAC_LABELS[m]);
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    const cfg = this._config;
    const tint = tintStops(this._accent());
    this.shadowRoot.innerHTML = `
      <style>${BASE_CSS}</style>
      <div class="card${this._lookClasses()}" style="--ns-height:${cfg.height}px;--ns-accent:${this._accent()};
        --ns-fill-strong:${tint.strong};--ns-fill-weak:${tint.weak}">
        <div class="fillwrap"><div class="fill"></div></div>
        <div class="badge" hidden>Offline</div>
        <div class="content">
          <div class="row">
            <div class="icon"><ha-icon></ha-icon></div>
            <div class="value">0<small>&deg;</small></div>
          </div>
          <div>
            <div class="name"></div>
            <div class="sub"></div>
            <div class="presets"></div>
          </div>
        </div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._applyLook();
    this._elIcon = this.shadowRoot.querySelector('.icon ha-icon');
    this._elValue = this.shadowRoot.querySelector('.value');
    this._elName = this.shadowRoot.querySelector('.name');
    this._elSub = this.shadowRoot.querySelector('.sub');
    this._elBadge = this.shadowRoot.querySelector('.badge');
    this._elPresets = this.shadowRoot.querySelector('.presets');

    if (cfg.show_presets && cfg.presets.length) {
      cfg.presets.slice(0, 4).forEach((p) => {
        const b = document.createElement('button');
        b.className = 'chip';
        b.textContent = p.name;
        b.addEventListener('click', (e) => { e.stopPropagation(); this._applyPreset(p); });
        this._elPresets.appendChild(b);
      });
    } else {
      this._elPresets.hidden = true;
    }

    this._bindGestures(this._card);
  }

  _applyPreset(p) {
    this._haptic('light');
    if (p.hvac_mode) this._call('climate', 'set_hvac_mode', { hvac_mode: p.hvac_mode });
    if (p.preset_mode) this._call('climate', 'set_preset_mode', { preset_mode: p.preset_mode });
    if (typeof p.temperature === 'number') {
      this._call('climate', 'set_temperature', { temperature: p.temperature });
      const r = this._range();
      this._local = clamp((p.temperature - r.min) / (r.max - r.min), 0, 1);
      this._localUntil = Date.now() + this._config.echo_ms;
      this._scheduleRender();
    }
  }

  _onTap() {
    if (this._config.more_info === false) return;
    moreInfo(this, this._config.entity);
  }

  _commit(v) {
    this._call('climate', 'set_temperature', { temperature: this._degrees(v) });
  }

  _sheetOpts() {
    const s = this._stateObj;
    const acts = this._hvacModes().map((m) => ({
      label: HVAC_LABELS[m],
      icon: HVAC_ICONS[m],
      primary: s && s.state === m,
      run: () => this._call('climate', 'set_hvac_mode', { hvac_mode: m }),
    })).slice(0, 4);

    return {
      title: this._title(),
      state: this._stateText(s),
      value: this._displayValue(),
      accent: this._accent(),
      step: (this._config.step / (this._range().max - this._range().min)) * 100,
      actions: acts,
      onInput: (v) => {
        this._local = v;
        this._localUntil = Date.now() + this._config.echo_ms;
        this._scheduleRender();
      },
      onCommit: (v) => this._commit(v),
    };
  }

  _stateText(s) {
    if (!s) return '';
    const a = s.attributes || {};
    const now = typeof a.current_temperature === 'number'
      ? `Now ${fmt(a.current_temperature, 1)}°` : '';
    const action = a.hvac_action
      ? a.hvac_action.charAt(0).toUpperCase() + a.hvac_action.slice(1)
      : (HVAC_LABELS[s.state] || s.state);
    return now ? `${now} · ${action}` : action;
  }

  _render() {
    if (!this._card) return;
    const cfg = this._config;
    const s = this._stateObj;
    const broken = isBroken(s);
    const off = !s || s.state === 'off';
    const v = this._displayValue();
    const target = this._degrees(v);

    this._card.classList.toggle('unavailable', broken);
    this._card.classList.toggle('on', !off && !broken);
    this._elBadge.hidden = !broken;

    this._card.style.setProperty('--ns-fill', String(broken ? 0 : v));
    this._card.style.setProperty('--ns-fill-opacity', off || broken ? '0' : '1');

    this._elIcon.setAttribute('icon', cfg.icon || (s && s.attributes.icon) ||
      HVAC_ICONS[s ? s.state : 'off'] || 'mdi:thermostat');
    this._elName.textContent = this._title();

    const stamp = `${target}|${off}|${broken}`;
    if (this._shown !== stamp) {
      this._shown = stamp;
      // show_value: false leaves the target out of the corner - and puts it in
      // the state line, the one place it would otherwise be missing from
      const hide = cfg.show_value === false;
      this._elValue.innerHTML = broken || off || hide ? '' : `${fmt(target, 1)}<small>&deg;</small>`;
      const set = hide && !off && target !== null ? ` · set ${fmt(target, 1)}°` : '';
      const st = this._stateText(s);
      this._elSub.textContent = broken ? 'Unavailable'
        : (set && st.indexOf('Now ') === 0 ? st.replace(' · ', set + ' · ') : st + set);
    }
  }
}

/* ================================================================== *
 * Media card
 *
 * A control card, because the gesture that matters on a media player is
 * volume and that is exactly what NsBaseCard's drag does: drag anywhere for
 * volume, tap for play/pause, long-press for the sheet. Transport buttons sit
 * on the face with the same 56px hitboxes as the preset chips.
 *
 * Album art is the one thing in this bundle that decodes a bitmap, so it is
 * kept to a fixed 76px box and - this is the part that matters on a PX30 -
 * the src is only assigned when the URL actually changes. Assigning the same
 * src on every render makes the browser re-decode, and a render happens on
 * every volume tick.
 * ================================================================== */

/* media_player supported_features */
const MP_PAUSE = 1;
const MP_VOLUME_SET = 4;
const MP_VOLUME_MUTE = 8;
const MP_PREV = 16;
const MP_NEXT = 32;
const MP_TURN_OFF = 256;
const MP_STOP = 4096;
const MP_PLAY = 16384;

const MEDIA_CSS = `
.art {
  width: 76px;
  height: 76px;
  border-radius: calc(var(--ns-rk, 1) * 14px);
  overflow: hidden;
  flex: none;
  background: rgba(255,255,255,.10);
}
.art img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.chip ha-icon { --mdc-icon-size: 26px; }
.chip[disabled] { opacity: .35; }
/* The other cards let the fill tint show through their chips, because their
   fill sits below the row. Volume puts the boundary at an arbitrary height,
   and a translucent button cut in half by it reads as a rendering fault - so
   these are opaque. The second selector matches BASE_CSS's specificity for
   the off state and wins on order. */
.chip, .card:not(.on) .chip { background: var(--ns-surface-2); }
/* Beside the text the art matches the icon box, so a horizontal media card
   lines up with a horizontal light card next to it. Still a fixed box. */
.card.horizontal .art { width: 52px; height: 52px; border-radius: calc(var(--ns-rk, 1) * 12px); }
/* a muted player keeps its volume on show, in grey */
.card.muted .value { color: #8e939b; }
/* the zoomed scale, under the volume, so a full card at 18% explains itself */
.value .range {
  display: block;
  margin: 4px 0 0;
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0;
  text-align: right;
}
`;

class NsPanelMediaCard extends NsBaseCard {
  static get cardType() { return 'nspanel-media-card'; }
  static get domain() { return 'media_player'; }
  static get accent() { return '#a78bfa'; }
  static get defaultOptions() {
    return {
      show_art: true, show_transport: true, more_info: false,
      fill_direction: 'vertical', fill_style: 'tint',
      show_icon: true, text_background: true, text_color: null, show_value: true,
      show_state: true, volume_zoom: 0, volume_zoom_below: 25,
      tap_entity: null, tap_service: null, tap_data: null,
    };
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('media_player.') === 0)
      : null;
    return { entity: found || 'media_player.example', height: 220 };
  }

  /* Favourites rather than levels: a preset takes `source`, or a
     media_content_id/type pair, or a volume. None by default - the transport
     row is what most panels want, and both rows need a 300px card. */
  static get defaultPresets() { return []; }

  _supports(bit) {
    const s = this._stateObj;
    const f = s && s.attributes ? (s.attributes.supported_features || 0) : 0;
    return (f & bit) !== 0;
  }

  _playing() {
    const s = this._stateObj;
    return !!s && s.state === 'playing';
  }

  _idle() {
    const s = this._stateObj;
    return !s || s.state === 'off' || s.state === 'idle' || s.state === 'standby';
  }

  _muted() {
    const s = this._stateObj;
    return !!(s && s.attributes && s.attributes.is_volume_muted);
  }

  _entityValue() {
    const s = this._stateObj;
    const v = s && s.attributes ? s.attributes.volume_level : null;
    return typeof v === 'number' ? clamp(v, 0, 1) : 0;
  }

  /* volume_zoom: below volume_zoom_below percent the card is a 0-volume_zoom
     slider, so the quiet end - where most listening happens - gets the whole
     card instead of a sliver of it. 0 turns it off. The sheet stays 0-100. */
  _fillSpan() {
    const cfg = this._config;
    const zoom = Number(cfg.volume_zoom) || 0;
    if (zoom <= 0 || zoom >= 100) return 1;
    const pct = this._displayValue() * 100;
    return pct < Number(cfg.volume_zoom_below) && pct <= zoom ? zoom / 100 : 1;
  }

  _commit(v) {
    // Without VOLUME_SET there is nothing to commit to; the drag still moves
    // the fill under the finger, it just does not go anywhere.
    if (!this._supports(MP_VOLUME_SET)) return;
    this._call('media_player', 'volume_set', { volume_level: Math.round(v * 100) / 100 });
  }

  /* Tap: more-info if asked for, else the tap_* action if there is one, else
     play/pause. tap_service without tap_entity sends exactly tap_data - the
     card does not add its own player, as a button would not. */
  _onTap() {
    const cfg = this._config;
    if (cfg.more_info) { moreInfo(this, cfg.entity); return; }
    if (cfg.tap_entity || cfg.tap_service) {
      fireAction(this._hass, { entity: cfg.tap_entity, service: cfg.tap_service, data: cfg.tap_data });
      return;
    }
    this._call('media_player', 'media_play_pause');
  }

  /* A favourite: volume_pct first, then a button-style action (entity /
     service / data), then the older shorthands, which still work - source
     selects a source on this player, media_content_id plays it here. */
  _applyPreset(p) {
    this._haptic('light');
    if (typeof p.volume_pct === 'number') {
      const v = clamp(p.volume_pct / 100, 0, 1);
      this._call('media_player', 'volume_set', { volume_level: v });
      this._local = v;
      this._localUntil = Date.now() + this._config.echo_ms;
      this._scheduleRender();
    }
    if (p.entity || p.service) fireAction(this._hass, p);
    if (p.source) this._call('media_player', 'select_source', { source: p.source });
    if (p.media_content_id) {
      this._call('media_player', 'play_media', {
        media_content_id: p.media_content_id,
        media_content_type: p.media_content_type || 'music',
      });
    }
  }

  /* What the card says it is playing. media_title if there is one, otherwise
     the device, so the card never reads as blank. */
  _lines() {
    const s = this._stateObj;
    const a = (s && s.attributes) || {};
    const device = this._title();
    if (isBroken(s)) return { top: device, sub: 'Unavailable' };
    if (this._idle()) {
      return { top: device, sub: s && s.state === 'off' ? 'Off' : 'Nothing playing' };
    }
    const top = a.media_title || device;
    const sub = a.media_artist || a.media_series_title || a.media_channel ||
      a.media_album_name || (a.media_title ? device : (s.state === 'paused' ? 'Paused' : 'Playing'));
    return { top, sub: s.state === 'paused' ? `Paused · ${sub}` : sub };
  }

  _defaultIcon() {
    const s = this._stateObj;
    const cls = s && s.attributes ? s.attributes.device_class : null;
    if (cls === 'tv') return 'mdi:television';
    if (cls === 'receiver') return 'mdi:speaker';
    return 'mdi:music';
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    const cfg = this._config;
    const tint = tintStops(this._accent());
    const horizontal = this._horizontal();
    const classes = 'card' + (horizontal ? ' horizontal' : '')
      + (cfg.fill_style === 'solid' ? ' solid' : '') + this._lookClasses();
    // Same elements either way, so everything below finds them by class. The
    // horizontal one is the light card's layout: art/icon and text on one
    // plate, the volume on another, centred above the button rows.
    const content = horizontal ? `
          <div class="row">
            <div class="hplate">
              <div class="art" hidden><img alt=""></div>
              <div class="icon"><ha-icon></ha-icon></div>
              <div class="hlabel">
                <div class="name"></div>
                <div class="sub"></div>
              </div>
            </div>
            <div class="value"></div>
          </div>
          <div class="presets transport" hidden></div>
          <div class="presets favourites" hidden></div>` : `
          <div class="row">
            <div class="art" hidden><img alt=""></div>
            <div class="icon"><ha-icon></ha-icon></div>
            <div class="value"></div>
          </div>
          <div>
            <div class="name"></div>
            <div class="sub"></div>
            <div class="presets transport" hidden></div>
            <div class="presets favourites" hidden></div>
          </div>`;
    this.shadowRoot.innerHTML = `
      <style>${BASE_CSS}${MEDIA_CSS}</style>
      <div class="${classes}" style="--ns-height:${cfg.height}px;--ns-accent:${this._accent()};
        --ns-fill-strong:${tint.strong};--ns-fill-weak:${tint.weak}">
        <div class="fillwrap"><div class="fill"></div></div>
        <div class="badge" hidden>Offline</div>
        <div class="content">${content}
        </div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._applyLook();
    this._elArt = this.shadowRoot.querySelector('.art');
    this._elImg = this.shadowRoot.querySelector('.art img');
    this._elIconBox = this.shadowRoot.querySelector('.icon');
    this._elIcon = this.shadowRoot.querySelector('.icon ha-icon');
    this._elValue = this.shadowRoot.querySelector('.value');
    this._elName = this.shadowRoot.querySelector('.name');
    this._elSub = this.shadowRoot.querySelector('.sub');
    this._elBadge = this.shadowRoot.querySelector('.badge');
    this._elTransport = this.shadowRoot.querySelector('.transport');
    this._elFavourites = this.shadowRoot.querySelector('.favourites');

    // A horizontal card stacks the row and the button rows; each button row
    // (56px + 12px gap) is only shown while the row keeps 56px of the height
    // inside the padding. Transport is laid out first, favourites if still room.
    let room = horizontal ? cfg.height - 36 - 56 : Infinity;
    const fits = () => { if (room < 68) return false; room -= 68; return true; };

    if (cfg.show_transport && fits()) {
      this._elTransport.hidden = false;
      this._buttons = [
        { key: 'prev', icon: 'mdi:skip-previous', bit: MP_PREV,
          run: () => this._call('media_player', 'media_previous_track') },
        { key: 'play', icon: 'mdi:play', bit: MP_PLAY | MP_PAUSE,
          run: () => this._call('media_player', 'media_play_pause') },
        { key: 'next', icon: 'mdi:skip-next', bit: MP_NEXT,
          run: () => this._call('media_player', 'media_next_track') },
      ].map((b) => {
        const el = document.createElement('button');
        el.className = 'chip';
        el.innerHTML = `<ha-icon icon="${b.icon}"></ha-icon>`;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (el.hasAttribute('disabled')) return;
          this._haptic('light');
          b.run();
        });
        // keep button touches out of the card's gesture engine, or the release
        // also counts as a tap on the card and runs play/pause (or tap_*)
        el.addEventListener('pointerdown', (e) => e.stopPropagation());
        this._elTransport.appendChild(el);
        return { def: b, el, icon: el.querySelector('ha-icon') };
      });
    }

    if (cfg.show_presets && cfg.presets.length && fits()) {
      this._elFavourites.hidden = false;
      cfg.presets.slice(0, 4).forEach((p) => {
        const b = document.createElement('button');
        b.className = 'chip';
        b.textContent = p.name;
        b.addEventListener('click', (e) => { e.stopPropagation(); this._applyPreset(p); });
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        this._elFavourites.appendChild(b);
      });
    }

    this._bindGestures(this._card);
  }

  _sheetOpts() {
    const s = this._stateObj;
    const acts = [];
    if (this._supports(MP_PREV)) {
      acts.push({ label: 'Previous', icon: 'mdi:skip-previous',
        run: () => this._call('media_player', 'media_previous_track') });
    }
    acts.push({
      label: this._playing() ? 'Pause' : 'Play',
      icon: this._playing() ? 'mdi:pause' : 'mdi:play',
      primary: true,
      run: () => this._call('media_player', 'media_play_pause'),
    });
    if (this._supports(MP_NEXT)) {
      acts.push({ label: 'Next', icon: 'mdi:skip-next',
        run: () => this._call('media_player', 'media_next_track') });
    }
    if (this._supports(MP_STOP)) {
      acts.push({ label: 'Stop', icon: 'mdi:stop',
        run: () => this._call('media_player', 'media_stop') });
    } else if (this._supports(MP_TURN_OFF)) {
      acts.push({ label: 'Off', icon: 'mdi:power',
        run: () => this._call('media_player', 'turn_off') });
    }

    const lines = this._lines();
    return {
      title: lines.top,
      state: lines.sub,
      value: this._displayValue(),
      muted: this._muted(),
      // a tap on the track mutes / unmutes, where the player can
      stepTop: this._supports(MP_VOLUME_MUTE) ? {
        icon: this._muted() ? 'mdi:volume-off' : 'mdi:volume-high',
        label: this._muted() ? 'Unmute' : 'Mute',
        on: this._muted(),
        run: () => this._call('media_player', 'volume_mute', { is_volume_muted: !this._muted() }),
      } : null,
      onTap: this._supports(MP_VOLUME_MUTE)
        ? () => this._call('media_player', 'volume_mute', { is_volume_muted: !this._muted() })
        : null,
      accent: this._accent(),
      step: this._config.step,
      actions: acts.slice(0, 4),
      onInput: (v) => {
        this._local = v;
        this._localUntil = Date.now() + this._config.echo_ms;
        this._scheduleRender();
      },
      onCommit: (v) => this._commit(v),
    };
  }

  _render() {
    if (!this._card) return;
    const cfg = this._config;
    const s = this._stateObj;
    const broken = isBroken(s);
    const a = (s && s.attributes) || {};
    const idle = this._idle();
    const v = this._displayValue();
    const pct = Math.round(v * 100);

    this._card.classList.toggle('unavailable', broken);
    this._card.classList.toggle('on', !idle && !broken);
    this._card.classList.toggle('muted', this._muted());
    this._elBadge.hidden = !broken;

    const span = this._span();
    this._card.style.setProperty('--ns-fill', String(broken ? 0 : clamp(v / span, 0, 1)));
    this._card.style.setProperty('--ns-fill-opacity', broken || idle ? '0' : '1');

    // Only touch src when the URL changes: same src reassigned is a re-decode,
    // and this runs on every volume frame.
    const art = cfg.show_art && !broken ? (a.entity_picture || null) : null;
    if (art !== this._artShown) {
      this._artShown = art;
      if (art) this._elImg.setAttribute('src', art);
      else this._elImg.removeAttribute('src');
      this._elArt.hidden = !art;
      this._elIconBox.hidden = !!art;
    }
    if (!art) {
      this._elIcon.setAttribute('icon', cfg.icon || a.icon || this._defaultIcon());
    }

    const lines = this._lines();
    const stamp = `${lines.top}|${lines.sub}|${pct}|${idle}|${broken}|${span}`;
    if (this._shown !== stamp) {
      this._shown = stamp;
      const range = span < 1
        ? `<small class="range">0\u2013${Math.round(span * 100)}</small>` : '';
      // show_value: false leaves the volume to the fill
      this._elValue.innerHTML = broken || idle || typeof a.volume_level !== 'number' ||
        this._config.show_value === false ? '' : `${pct}<small>%</small>${range}`;
      this._elName.textContent = lines.top;
      this._elSub.textContent = lines.sub;
    }

    if (this._buttons) {
      const playing = this._playing();
      this._buttons.forEach((b) => {
        const on = broken ? false : (b.def.bit === (MP_PLAY | MP_PAUSE)
          ? true : this._supports(b.def.bit));
        if (on) b.el.removeAttribute('disabled'); else b.el.setAttribute('disabled', '');
        if (b.def.key === 'play') {
          b.icon.setAttribute('icon', playing ? 'mdi:pause' : 'mdi:play');
        }
      });
    }
  }
}

/* ================================================================== *
 * Weather card
 *
 * Current conditions come off the entity. The forecast does not: since HA
 * 2024.4 it is a websocket subscription with a lifecycle of its own, so the
 * card subscribes once it has both a connection and a config, and drops the
 * subscription when it leaves the DOM. Panels get rebuilt on every page
 * swipe, and a leaked subscription per swipe would be a slow bleed.
 * ================================================================== */

const WEATHER_ICONS = {
  'clear-night': 'mdi:weather-night',
  cloudy: 'mdi:weather-cloudy',
  fog: 'mdi:weather-fog',
  hail: 'mdi:weather-hail',
  lightning: 'mdi:weather-lightning',
  'lightning-rainy': 'mdi:weather-lightning-rainy',
  partlycloudy: 'mdi:weather-partly-cloudy',
  pouring: 'mdi:weather-pouring',
  rainy: 'mdi:weather-rainy',
  snowy: 'mdi:weather-snowy',
  'snowy-rainy': 'mdi:weather-snowy-rainy',
  sunny: 'mdi:weather-sunny',
  windy: 'mdi:weather-windy',
  'windy-variant': 'mdi:weather-windy',
  exceptional: 'mdi:alert-circle-outline',
};

/* The HA condition slugs that do not survive a naive de-slugging. */
const CONDITION_LABELS = {
  partlycloudy: 'Partly cloudy',
  'clear-night': 'Clear',
  'lightning-rainy': 'Thunder, rain',
  'snowy-rainy': 'Sleet',
  'windy-variant': 'Windy',
  pouring: 'Heavy rain',
  exceptional: 'Severe',
};

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

class NsPanelWeatherCard extends NsInfoCard {
  static get cardType() { return 'nspanel-weather-card'; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() {
    return { show_forecast: true, forecast_type: 'daily', forecast_count: 4 };
  }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('weather.') === 0)
      : null;
    return { entity: found || 'weather.home', height: 240 };
  }

  _teardown() {
    if (this._unsub) { this._unsub(); this._unsub = null; }
    this._wantSub = false;
    this._forecast = null;
  }

  _afterHass() {
    this._subscribeForecast();
  }

  connectedCallback() {
    super.connectedCallback();
    this._subscribeForecast();
  }

  _subscribeForecast() {
    const conn = this._hass && this._hass.connection;
    if (!conn || !this._config || !this._config.show_forecast) return;
    if (this._unsub || this._wantSub) return;             // already on, or in flight
    if (!conn.subscribeMessage) return;                   // very old frontend
    this._wantSub = true;
    conn.subscribeMessage(
      (msg) => {
        this._forecast = (msg && msg.forecast) || [];
        this._scheduleRender();
      },
      {
        type: 'weather/subscribe_forecast',
        forecast_type: this._config.forecast_type,
        entity_id: this._config.entity,
      }
    ).then((unsub) => {
      // The card can leave the DOM while the subscribe is still in flight.
      if (!this._wantSub) { unsub(); return; }
      this._unsub = unsub;
    }).catch(() => {
      // Older cores have no such command; the attribute fallback covers them.
      this._wantSub = false;
      this._scheduleRender();
    });
  }

  _forecastList() {
    const s = this._stateObj;
    const list = this._forecast ||
      (s && s.attributes && s.attributes.forecast) || [];
    return list.slice(0, clamp(this._config.forecast_count || 4, 1, 5));
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="badge" hidden>Offline</div>
        <div class="content">
          <div class="row">
            <div class="icon"><ha-icon></ha-icon></div>
            <div class="big"></div>
          </div>
          <div>
            <div class="name"></div>
            <div class="sub"></div>
            <div class="fc"></div>
          </div>
        </div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._elIcon = this.shadowRoot.querySelector('.icon ha-icon');
    this._elValue = this.shadowRoot.querySelector('.big');
    this._elName = this.shadowRoot.querySelector('.name');
    this._elSub = this.shadowRoot.querySelector('.sub');
    this._elBadge = this.shadowRoot.querySelector('.badge');
    this._elFc = this.shadowRoot.querySelector('.fc');
    this._bindMoreInfo(this._card);
  }

  _render() {
    if (!this._card) return;
    const cfg = this._config;
    const s = this._stateObj;
    const broken = isBroken(s);
    const a = (s && s.attributes) || {};

    this._card.classList.toggle('unavailable', broken);
    this._elBadge.hidden = !broken;

    this._elIcon.setAttribute('icon',
      cfg.icon || WEATHER_ICONS[s ? s.state : ''] || 'mdi:weather-cloudy');
    this._elName.textContent = this._title();

    const temp = typeof a.temperature === 'number' ? a.temperature : null;
    const unit = (a.temperature_unit || '°');
    this._elValue.innerHTML = temp === null ? '—' : `${fmt(temp, 0)}<small>${unit}</small>`;

    const bits = [];
    if (s && s.state) {
      bits.push(CONDITION_LABELS[s.state] ||
        s.state.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()));
    }
    if (typeof a.humidity === 'number') bits.push(`${fmt(a.humidity, 0)}%`);
    if (typeof a.wind_speed === 'number') {
      bits.push(`${fmt(a.wind_speed, 0)} ${a.wind_speed_unit || ''}`.trim());
    }
    this._elSub.textContent = broken ? 'Unavailable' : bits.join(' · ');

    this._renderForecast(unit);
  }

  /* The forecast rebuilds only when the data actually changes - it arrives on
     its own subscription, not with every hass update, but a repaint per state
     change would still be wasteful. */
  _renderForecast(unit) {
    const list = this._config.show_forecast ? this._forecastList() : [];
    const stamp = JSON.stringify(list.map((f) => [f.datetime, f.condition,
      f.temperature, f.templow]));
    if (stamp === this._fcShown) return;
    this._fcShown = stamp;

    this._elFc.hidden = !list.length;
    this._elFc.innerHTML = '';
    list.forEach((f) => {
      const d = document.createElement('div');
      d.className = 'd';
      const when = f.datetime ? new Date(f.datetime) : null;
      const label = when
        ? (this._config.forecast_type === 'hourly'
          ? String(when.getHours()).padStart(2, '0')
          : DAY_NAMES[when.getDay()])
        : '';
      const low = typeof f.templow === 'number' ? `<span>${fmt(f.templow, 0)}</span>` : '';
      d.innerHTML =
        `<div class="dd">${label}</div>` +
        `<ha-icon icon="${WEATHER_ICONS[f.condition] || 'mdi:weather-cloudy'}"></ha-icon>` +
        `<div class="dt">${fmt(f.temperature, 0)}${unit === '%' ? '' : ''}${low}</div>`;
      this._elFc.appendChild(d);
    });
  }
}

/* ================================================================== *
 * Clock card
 *
 * Panels idle far more than they are touched, and a wall panel showing the
 * time is doing something useful for free. One timer, aligned to the top of
 * the minute so the digits change when they should, writing textContent.
 * ================================================================== */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const DAYS_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday',
  'Friday', 'Saturday'];

class NsPanelClockCard extends NsInfoCard {
  static get cardType() { return 'nspanel-clock-card'; }
  static get requiresEntity() { return false; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() {
    return { hour_24: true, show_date: true, show_seconds: false, entity: null, clock_size: 88 };
  }

  static getStubConfig() { return { height: 200 }; }

  /* The optional entity is a line under the clock - a calendar's next event,
     an alarm, whatever the panel should say when nobody is touching it. */
  _entityIds() { return this._config.entity ? [this._config.entity] : []; }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="content" style="justify-content:center">
          <div>
            <div class="clock-t"></div>
            <div class="clock-d"></div>
            <div class="sub" style="margin-top:8px"></div>
          </div>
        </div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    // clamped as the screensaver's clock_size is: 24-160
    const size = clamp(Number(this._config.clock_size) || 88, 24, 160);
    this._card.style.setProperty('--ns-clock', String(size));
    this._elTime = this.shadowRoot.querySelector('.clock-t');
    this._elDate = this.shadowRoot.querySelector('.clock-d');
    this._elSub = this.shadowRoot.querySelector('.sub');
    if (this._config.entity) this._bindMoreInfo(this._card);
    this._startTimer();
  }

  connectedCallback() {
    super.connectedCallback();
    this._startTimer();
  }

  _teardown() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
  }

  /* Re-armed each tick against the wall clock rather than set on an interval,
     so it cannot drift and cannot fire twice in a second after a resume. */
  _startTimer() {
    this._teardown();
    // connectedCallback can land before setConfig - HA is free to attach the
    // element first - and a tick without a config throws inside a custom
    // element reaction, where nothing catches it. setConfig starts the timer.
    if (!this.isConnected || !this._config) return;
    const tick = () => {
      this._scheduleRender();
      const now = Date.now();
      const period = this._config.show_seconds ? 1000 : 60000;
      this._timer = setTimeout(tick, period - (now % period) + 20);
    };
    tick();
  }

  _render() {
    if (!this._elTime) return;
    const cfg = this._config;
    const now = new Date();
    let h = now.getHours();
    let suffix = '';
    if (!cfg.hour_24) {
      suffix = h < 12 ? 'am' : 'pm';
      h = h % 12 || 12;
    }
    const hh = cfg.hour_24 ? String(h).padStart(2, '0') : String(h);
    const mm = String(now.getMinutes()).padStart(2, '0');
    const ss = cfg.show_seconds ? ':' + String(now.getSeconds()).padStart(2, '0') : '';
    this._elTime.innerHTML = `${hh}:${mm}${ss}` + (suffix ? `<small>${suffix}</small>` : '');

    this._elDate.hidden = !cfg.show_date;
    if (cfg.show_date) {
      this._elDate.textContent =
        `${DAYS_LONG[now.getDay()]} ${now.getDate()} ${MONTHS[now.getMonth()]}`;
    }

    const s = cfg.entity ? this._state(cfg.entity) : null;
    const line = s
      ? (this._config.title ? `${this._config.title}: ` : '') +
        (s.attributes && s.attributes.message ? s.attributes.message : s.state)
      : '';
    this._elSub.textContent = line;
    this._elSub.hidden = !line;
  }
}

/* ================================================================== *
 * Graph - a sensor's last hours, from Home Assistant's statistics
 *
 * The data is HA's long-term statistics: a mean, a minimum and a maximum per
 * five minutes (per hour beyond two days), already computed by the recorder.
 * 24 hours is 288 points and a few kilobytes whatever the sensor does - a
 * power meter that reports every second costs exactly what a thermometer
 * does. Raw history would be every single change: tens of thousands of
 * points for a chatty sensor, which this hardware would spend a visible
 * moment parsing. A sensor without statistics (no state_class) falls back to
 * that history, bucketed here into the same five minutes.
 *
 * Drawn as one SVG path for the mean and one for the min-max band, in a
 * viewBox the browser stretches to the card - so nothing is measured, and
 * the paths are rewritten only when the data or the live value changes. No
 * animation. Fetched only while the card is on screen, again every five
 * minutes (the recorder's own cadence); in between, the line's end follows
 * the live state HA already sends.
 * ================================================================== */

/* hass.callWS inside HA; the kiosk page's socket has the same shape as
   HA's connection.sendMessagePromise under the name send(). */
function wsCall(hass, msg) {
  if (!hass) return Promise.reject(new Error('no hass'));
  if (typeof hass.callWS === 'function') return hass.callWS(msg);
  const c = hass.connection;
  if (c && typeof c.sendMessagePromise === 'function') return c.sendMessagePromise(msg);
  if (c && typeof c.send === 'function') return c.send(msg);
  return Promise.reject(new Error('no websocket'));
}

const GRAPH_W = 1000;
const GRAPH_H = 300;

/* {start, end, step, byId: {id: [{t, v, lo, hi}]}}. t is the middle of each
   period, in ms. One statistics request for every sensor (it takes a list);
   a sensor it has nothing for - no state_class - comes from its recorded
   history instead, bucketed here into the same periods, without holding up
   the others. */
function fetchSeries(hass, ids, hours) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  const h = clamp(Number(hours) || 24, 1, 168);
  const period = h > 48 ? 'hour' : '5minute';
  const step = period === 'hour' ? 3600e3 : 300e3;
  const end = Date.now();
  const start = end - h * 3600e3;
  const startIso = new Date(start).toISOString();
  const ms = (x) => (typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(x));
  const fin = (x) => typeof x === 'number' && isFinite(x);
  const byId = {};

  const bucket = (rows) => {
    const samples = rows.map((r) => ({
      t: r.lu != null ? r.lu * 1000 : (r.lc != null ? r.lc * 1000
        : Date.parse(r.last_updated || r.last_changed)),
      v: parseFloat(r.s != null ? r.s : r.state),
    })).filter((x) => isFinite(x.t) && isFinite(x.v)).sort((a, b) => a.t - b.t);
    const points = [];
    let i = 0;
    let last = null;
    for (let b = Math.floor(start / step) * step; b < end; b += step) {
      let sum = 0, n = 0, lo = Infinity, hi = -Infinity;
      while (i < samples.length && samples[i].t < b + step) {
        const v = samples[i].v;
        if (samples[i].t >= b) { sum += v; n++; lo = Math.min(lo, v); hi = Math.max(hi, v); }
        last = v;
        i++;
      }
      // a quiet sensor holds its value: an empty bucket is the last one seen
      if (n) points.push({ t: b + step / 2, v: sum / n, lo, hi });
      else if (last !== null) points.push({ t: b + step / 2, v: last, lo: last, hi: last });
    }
    return points;
  };

  const fromHistory = (missing) => (!missing.length ? Promise.resolve() : wsCall(hass, {
    type: 'history/history_during_period',
    start_time: startIso,
    entity_ids: missing,
    minimal_response: true,
    no_attributes: true,
    significant_changes_only: false,
  }).then((res) => {
    missing.forEach((id) => { byId[id] = bucket((res && res[id]) || []); });
  }));

  const done = () => ({ start, end, step, byId });

  return wsCall(hass, {
    type: 'recorder/statistics_during_period',
    start_time: startIso,
    statistic_ids: list,
    period,
    types: ['mean', 'min', 'max'],
  }).then((res) => {
    list.forEach((id) => {
      byId[id] = ((res && res[id]) || []).filter((r) => fin(r.mean)).map((r) => ({
        t: ms(r.start) + step / 2,
        v: r.mean,
        lo: fin(r.min) ? r.min : r.mean,
        hi: fin(r.max) ? r.max : r.mean,
      }));
    });
    return fromHistory(list.filter((id) => !byId[id].length));
  }, () => fromHistory(list)).then(done);
}

/* The lines' colours: the first is the card's accent, then amber, green and
   violet - unless an item names its own. */
const GRAPH_COLOURS = ['#f0a03c', '#8ddba4', '#a78bfa'];
function graphColour(item, i, accent) {
  return (item && item.color) || (i === 0 ? accent : GRAPH_COLOURS[(i - 1) % GRAPH_COLOURS.length]);
}

/* A round step that cuts `range` into about `n` parts: 1, 2 or 5 times a
   power of ten, whichever comes closest. Not 2.5 - its lines land on 12.5 and
   17.5, which read worse than a line every 2. */
function niceStep(range, n) {
  const mag = Math.pow(10, Math.floor(Math.log10(range / n)));
  let best = mag;
  [1, 2, 5, 10].forEach((k) => {
    if (Math.abs(range / (k * mag) - n) < Math.abs(range / best - n)) best = k * mag;
  });
  return best;
}

const DAYS_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/* Vertical grid lines at round local times: every hour over 6 h, every three
   over a day, noon and midnight over three days, midnights over a week. */
function timeTicks(t0, t1, hours) {
  const every = hours <= 6 ? 1 : hours <= 24 ? 3 : hours <= 72 ? 12 : 24;
  const d = new Date(t0);
  d.setMinutes(0, 0, 0);
  d.setHours(Math.ceil(d.getHours() / every) * every);
  if (d.getTime() <= t0) d.setHours(d.getHours() + every);
  const out = [];
  while (d.getTime() < t1 && out.length < 40) {
    const h = d.getHours();
    out.push({
      f: (d.getTime() - t0) / (t1 - t0),
      label: every >= 24 || (every === 12 && h === 0) ? DAYS_SHORT[d.getDay()]
        : String(h).padStart(2, '0') + ':00',
    });
    d.setHours(h + every);
  }
  return out;
}

/* The paths for every line over [now - hours, now], the grid behind them and
   the ticks to label it with. `lines` is [{id, live}]: live (a number or
   null) extends that line to now. All lines share one scale, which snaps
   outwards to round grid lines, so the top and bottom of the graph are
   always labelled values. */
function seriesPaths(series, hours, lines, band, parts) {
  const now = Date.now();
  const t0 = now - clamp(Number(hours) || 24, 1, 168) * 3600e3;
  const sets = lines.map((l) => ({
    live: l.live,
    pts: ((series.byId || {})[l.id] || []).filter((p) => p.t >= t0),
  }));
  let lo = Infinity, hi = -Infinity;
  sets.forEach((d) => {
    d.pts.forEach((p) => {
      lo = Math.min(lo, band ? p.lo : p.v);
      hi = Math.max(hi, band ? p.hi : p.v);
    });
    if (d.live !== null) { lo = Math.min(lo, d.live); hi = Math.max(hi, d.live); }
  });
  if (lo === Infinity) return null;
  // about six bands between lines: 7-12 degrees gets a line every degree
  const step = niceStep(hi - lo || Math.max(Math.abs(hi) * 0.1, 1), parts || 6);
  const bottom = Math.floor(lo / step) * step;
  let top = Math.ceil(hi / step) * step;
  if (top - bottom < step) top = bottom + step;
  const x = (t) => (((t - t0) / (now - t0)) * GRAPH_W).toFixed(1);
  const y = (v) => (GRAPH_H - ((v - bottom) / (top - bottom)) * GRAPH_H).toFixed(1);
  const paths = sets.map((d) => {
    const line = d.pts.map((p, i) => (i ? 'L' : 'M') + x(p.t) + ',' + y(p.v));
    if (d.live !== null) line.push((line.length ? 'L' : 'M') + GRAPH_W + ',' + y(d.live));
    let area = '';
    if (band && d.pts.length > 1) {
      area = d.pts.map((p, i) => (i ? 'L' : 'M') + x(p.t) + ',' + y(p.hi)).join('') +
        d.pts.slice().reverse().map((p) => 'L' + x(p.t) + ',' + y(p.lo)).join('') + 'Z';
    }
    return { line: line.join(''), area };
  });
  // labels carry as many decimals as the step needs: 0.5 steps read 20.5
  const dec = step >= 1 ? 0 : Math.min(3, -Math.floor(Math.log10(step) + 1e-9));
  const yt = [];
  for (let v = bottom; v <= top + step / 2; v += step) {
    yt.push({ f: 1 - (v - bottom) / (top - bottom), label: (Math.abs(v) < step / 1e6 ? 0 : v).toFixed(dec) });
  }
  const xt = timeTicks(t0, now, (now - t0) / 3600e3);
  const grid = yt.map((t) => 'M0,' + (t.f * GRAPH_H).toFixed(1) + 'H' + GRAPH_W).join('') +
    xt.map((t) => 'M' + (t.f * GRAPH_W).toFixed(1) + ',0V' + GRAPH_H).join('');
  return { paths, grid, lo, hi, yt, xt };
}

/* Tick labels are HTML over the SVG - text inside a viewBox stretched with
   preserveAspectRatio="none" would stretch with it. A pool of spans, reused:
   only textContent and one position change when the ticks move. */
function placeTicks(box, ticks, axis, every, gapPx) {
  while (box.children.length < ticks.length) box.appendChild(document.createElement('span'));
  const n = every || 1;
  Array.from(box.children).forEach((el, i) => {
    const t = ticks[i];
    // thinned from the top down, so the highest line always keeps its value.
    // The top value sits under its line and the rest above theirs, so with
    // the lines close together the next labelled one down gives way.
    const fromTop = ticks.length - 1 - i;
    el.hidden = !t || fromTop % n !== 0 || (axis === 'y' && fromTop === n && n * (gapPx || 99) < 34);
    if (!t) return;
    if (el.textContent !== t.label) el.textContent = t.label;
    if (axis === 'y') el.classList.toggle('top', i === ticks.length - 1);
    const pos = (t.f * 100).toFixed(2) + '%';
    if (axis === 'y') el.style.top = pos; else el.style.left = pos;
  });
}

/* Up to four lines: every band is drawn before any line, so no band ever
   covers another sensor's line. */
const GRAPH_MAX = 4;
const GRAPH_SVG = `<svg viewBox="0 0 ${GRAPH_W} ${GRAPH_H}" preserveAspectRatio="none">
  <path class="ggrid" d=""></path>
  ${'<path class="gband" d=""></path>'.repeat(GRAPH_MAX)}
  ${'<path class="gline" d=""></path>'.repeat(GRAPH_MAX)}</svg>
  <div class="gyt"></div>`;

/* Paint the slots: colour once per open/build, paths on every change. */
function paintSlots(lineEls, bandEls, colours) {
  lineEls.forEach((el, i) => { el.style.stroke = colours[i] || ''; });
  bandEls.forEach((el, i) => { el.style.fill = colours[i] || ''; });
}
function drawSlots(lineEls, bandEls, paths) {
  lineEls.forEach((el, i) => el.setAttribute('d', paths && paths[i] ? paths[i].line : ''));
  bandEls.forEach((el, i) => el.setAttribute('d', paths && paths[i] ? paths[i].area : ''));
}

const GRAPH_CSS = `
.ghead {
  display: flex; align-items: flex-start; justify-content: space-between; gap: 12px;
}
.gval {
  font-size: 40px; font-weight: 700; line-height: 1; letter-spacing: -0.03em;
  font-variant-numeric: tabular-nums;
}
.gval small { font-size: 20px; font-weight: 600; opacity: .65; margin-left: 2px; }
.gname {
  margin-top: 4px; font-size: 13px; color: var(--ns-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* several sensors: each value with its name in the colour of its line */
.gmulti { display: flex; gap: 18px; min-width: 0; }
.gm { min-width: 0; }
.gm .gval { font-size: 30px; }
.gm .gval small { font-size: 16px; }
.gm .gname { display: flex; align-items: center; gap: 6px; }
.gdot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.grange {
  flex: none; text-align: right; font-size: 13px; line-height: 18px;
  color: var(--ns-muted); font-variant-numeric: tabular-nums;
}
.gwrap {
  position: absolute; left: 0; right: 0; bottom: 0; top: var(--ns-gtop, 84px);
  pointer-events: none;
}
.gwrap svg { display: block; width: 100%; height: 100%; }
.gline {
  fill: none; stroke: var(--ns-accent); stroke-width: 2.5;
  vector-effect: non-scaling-stroke; stroke-linejoin: round; stroke-linecap: round;
}
.gband { fill: var(--ns-accent); opacity: .16; }
.ggrid { fill: none; stroke: rgba(255,255,255,.08); stroke-width: 1; vector-effect: non-scaling-stroke; }
.gyt { position: absolute; inset: 0; }
.gyt span {
  position: absolute; left: 8px; transform: translateY(-125%);
  font-size: 11px; line-height: 1; color: var(--ns-muted); font-variant-numeric: tabular-nums;
  text-shadow: 0 0 3px #16191f, 0 0 3px #16191f;
}
/* each value just above its line - except the top line's, which goes under
   it so it stays inside the graph */
.gyt span.top { transform: translateY(25%); }
/* the card's graph is short: the bottom value would sit on the next one up,
   and the card's own edge says where the bottom is */
.gyt span:first-child { display: none; }
.gempty {
  position: absolute; left: 0; right: 0; bottom: 0; top: var(--ns-gtop, 84px);
  display: flex; align-items: center; justify-content: center;
  font-size: 14px; color: var(--ns-muted); pointer-events: none;
}
`;

/* The full-screen graph a long-press opens: the same drawing, bigger, with
   6 h / 24 h / 3 d / 7 d to choose from. A singleton like the control sheet,
   mounted on sheetHost or document.body; the X or the scrim closes it. It
   asks HA for data when it opens and when the range changes, and follows the
   live state while open through the card that opened it. */
const GRAPH_VIEW_CSS = `
:host {
  position: fixed; inset: 0; z-index: 10000; display: block; overflow: hidden;
  font-family: Roboto, system-ui, -apple-system, "Segoe UI", sans-serif;
  color: #f2f4f7; --ns-accent: #7cc4ff; --ns-muted: #98a1b0;
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.scrim {
  position: absolute; inset: 0; background: #0b0d10; opacity: 0;
  transition: opacity .16s linear;
}
.panel {
  position: absolute; inset: 12px; padding: 18px 18px 14px;
  display: flex; flex-direction: column; gap: 12px;
  background: #16191f; border-radius: 24px;
  opacity: 0; transform: translateY(16px);
  transition: opacity .16s linear, transform .16s ease-out;
}
:host(.in) .scrim { opacity: .82; }
:host(.in) .panel { opacity: 1; transform: none; }
.top { display: flex; align-items: flex-start; gap: 12px; }
.ttl { flex: 1; min-width: 0; }
.tname { font-size: 18px; font-weight: 600; color: var(--ns-muted);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.tval { margin-top: 4px; font-size: 44px; font-weight: 700; line-height: 1;
  letter-spacing: -0.03em; font-variant-numeric: tabular-nums; }
.tval small { font-size: 22px; font-weight: 600; opacity: .65; margin-left: 2px; }
.trange { margin-top: 6px; font-size: 14px; color: var(--ns-muted); font-variant-numeric: tabular-nums; }
.tmulti { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 4px 18px; }
.tm { font-size: 26px; font-weight: 700; line-height: 1.1; letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums; }
.tm small { font-size: 15px; font-weight: 600; opacity: .65; margin-left: 2px; }
.tm .tn { display: flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500;
  letter-spacing: 0; color: var(--ns-muted); }
.gdot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.x {
  width: 56px; height: 56px; flex: none; border: 0; border-radius: 16px;
  background: rgba(255,255,255,.10); color: #f2f4f7; font-size: 30px; line-height: 56px;
}
.plot { position: relative; flex: 1; min-height: 0; border-radius: 14px;
  background: rgba(255,255,255,.03); overflow: hidden; }
.plot svg { display: block; width: 100%; height: 100%; }
.gline { fill: none; stroke: var(--ns-accent); stroke-width: 3;
  vector-effect: non-scaling-stroke; stroke-linejoin: round; stroke-linecap: round; }
.gband { fill: var(--ns-accent); opacity: .16; }
.ggrid { fill: none; stroke: rgba(255,255,255,.09); stroke-width: 1; vector-effect: non-scaling-stroke; }
.gyt { position: absolute; inset: 0; pointer-events: none; }
.gyt span {
  position: absolute; left: 8px; transform: translateY(-125%);
  font-size: 12px; line-height: 1; color: var(--ns-muted); font-variant-numeric: tabular-nums;
  text-shadow: 0 0 3px #16191f, 0 0 3px #16191f;
}
/* each value just above its line - except the top line's, which goes under
   it so it stays inside the graph */
.gyt span.top { transform: translateY(25%); }
.empty { position: absolute; inset: 0; display: flex; align-items: center;
  justify-content: center; color: var(--ns-muted); font-size: 15px; }
.axis { position: relative; height: 16px; margin-top: -4px; font-size: 12px;
  color: var(--ns-muted); font-variant-numeric: tabular-nums; }
.axis span { position: absolute; top: 0; transform: translateX(-50%); white-space: nowrap; }
.ranges { display: flex; gap: 10px; }
.r {
  flex: 1; height: 52px; border: 0; border-radius: 14px; font-size: 17px; font-weight: 600;
  background: rgba(255,255,255,.08); color: #f2f4f7;
}
.r.on { background: var(--ns-accent); color: #0b0d10; }
`;

const GRAPH_RANGES = [[6, '6 h'], [24, '24 h'], [72, '3 d'], [168, '7 d']];

function graphLabel(hours) {
  const r = GRAPH_RANGES.find((x) => x[0] === hours);
  if (r) return r[1];
  return hours % 24 === 0 ? (hours / 24) + ' d' : hours + ' h';
}

class NsGraphView extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>${GRAPH_VIEW_CSS}</style>
      <div class="scrim"></div>
      <div class="panel">
        <div class="top">
          <div class="ttl"><div class="tname"></div><div class="tval"></div><div class="trange"></div>
            <div class="tmulti"></div></div>
          <button class="x" aria-label="Close">×</button>
        </div>
        <div class="plot">${GRAPH_SVG}<div class="empty" hidden></div></div>
        <div class="axis"></div>
        <div class="ranges">${GRAPH_RANGES.map((r) =>
          `<button class="r" data-h="${r[0]}">${r[1]}</button>`).join('')}</div>
      </div>`;
    const q = (s) => root.querySelector(s);
    this._name = q('.tname');
    this._val = q('.tval');
    this._range = q('.trange');
    this._multi = q('.tmulti');
    this._lines = Array.from(root.querySelectorAll('.gline'));
    this._bands = Array.from(root.querySelectorAll('.gband'));
    this._empty = q('.empty');
    this._grid = q('.ggrid');
    this._yt = q('.gyt');
    this._xt = q('.axis');
    this._btns = Array.from(root.querySelectorAll('.r'));
    q('.x').addEventListener('click', () => this.close());
    q('.scrim').addEventListener('click', () => this.close());
    this._btns.forEach((b) => b.addEventListener('click', () => {
      haptic(this, 'light');
      this._setHours(Number(b.dataset.h));
    }));
  }

  ownedBy(card) { return this._owner === card; }

  /* opts: {items: [{entity, name, unit, decimals, color}], title, hours, band,
     accent, owner, hass}. One item reads as the big value with its high and
     low; several as a value per line, in the line's colour. */
  open(opts) {
    this._opts = opts;
    this._items = (opts.items || []).slice(0, GRAPH_MAX);
    this._owner = opts.owner || null;
    this._hass = opts.hass;
    this._series = null;
    this._stamp = null;
    const accent = opts.accent || '#7cc4ff';
    this._colours = this._items.map((it, i) => graphColour(it, i, accent));
    this.style.setProperty('--ns-accent', accent);
    paintSlots(this._lines, this._bands, this._colours);
    const single = this._items.length === 1;
    this._name.textContent = opts.title || (single ? this._items[0].entity : '');
    this._val.hidden = !single;
    this._range.hidden = !single;
    this._multi.hidden = single;
    // built per open, which is a person pressing on the wall - not a render
    this._multi.textContent = '';
    this._cells = this._items.map((it, i) => {
      const cell = document.createElement('div');
      cell.className = 'tm';
      cell.innerHTML = '<div class="tv"></div><div class="tn"><span class="gdot"></span><span></span></div>';
      cell.querySelector('.gdot').style.background = this._colours[i];
      cell.querySelector('.tn span:last-child').textContent = it.name || it.entity;
      this._multi.appendChild(cell);
      return cell.querySelector('.tv');
    });
    const host = (window.NsPanelCards && window.NsPanelCards.sheetHost) || document.body;
    if (this.parentNode !== host) host.appendChild(this);
    requestAnimationFrame(() => this.classList.add('in'));
    this._setHours(GRAPH_RANGES.some((r) => r[0] === opts.hours) ? opts.hours : 24);
  }

  set hass(hass) {
    const prev = this._hass;
    this._hass = hass;
    if (!this._opts) return;
    if (prev && this._items.every((it) => prev.states[it.entity] === hass.states[it.entity])) return;
    this._render();
  }

  _band() {
    const b = this._opts.band;
    return b === true || (b !== false && this._items.length === 1);
  }

  _setHours(h) {
    this._hours = h;
    this._btns.forEach((b) => b.classList.toggle('on', Number(b.dataset.h) === h));
    this._series = null;
    this._empty.hidden = false;
    this._empty.textContent = 'Loading…';
    drawSlots(this._lines, this._bands, null);
    this._grid.setAttribute('d', '');
    placeTicks(this._yt, [], 'y');
    placeTicks(this._xt, [], 'x');
    this._range.textContent = '';
    this._ask = (this._ask || 0) + 1;
    const ask = this._ask;
    fetchSeries(this._hass, this._items.map((it) => it.entity), h).then((s) => {
      if (ask !== this._ask || !this.isConnected) return;
      this._series = s;
      this._stamp = null;
      this._render();
    }, () => {
      if (ask !== this._ask) return;
      this._empty.textContent = 'Home Assistant has no history for this';
    });
    this._render();
  }

  _render() {
    const lives = this._items.map((it, i) => {
      const s = this._hass && this._hass.states[it.entity];
      const n = isBroken(s) ? null : numeric(s);
      const unit = it.unit == null ? unitOf(s) : it.unit;
      const text = isBroken(s) ? '—' : (n === null ? (s ? s.state : '—') : fmt(n, it.decimals));
      const html = unit && n !== null ? `${text}<small>${unit}</small>` : text;
      if (this._items.length === 1) this._val.innerHTML = html;
      else this._cells[i].innerHTML = html;
      return n;
    });
    if (!this._series) return;
    const stamp = this._series.end + '|' + lives.join(',');
    if (stamp === this._stamp) return;
    this._stamp = stamp;
    const p = seriesPaths(this._series, this._hours,
      this._items.map((it, i) => ({ id: it.entity, live: lives[i] })), this._band());
    this._empty.hidden = !!p;
    if (!p) { this._empty.textContent = 'Home Assistant has no history for this'; return; }
    drawSlots(this._lines, this._bands, p.paths);
    this._grid.setAttribute('d', p.grid);
    // one layout read per data change, not per frame: the plot's height
    // decides whether the top two values have room for each other
    const gap = (this._yt.clientHeight || 240) / Math.max(1, p.yt.length - 1);
    placeTicks(this._yt, p.yt, 'y', 1, gap);
    placeTicks(this._xt, p.xt, 'x');
    const dec = this._items[0].decimals;
    this._range.textContent = '↑ ' + fmt(p.hi, dec) + '   ↓ ' + fmt(p.lo, dec);
  }

  close() {
    this._owner = null;
    this._ask = (this._ask || 0) + 1;
    this.classList.remove('in');
    setTimeout(() => { if (this.parentNode && !this.classList.contains('in')) this.remove(); }, 200);
  }
}
customElements.define('ns-graph-view', NsGraphView);

let _graphView = null;
function graphView() {
  if (!_graphView) _graphView = document.createElement('ns-graph-view');
  return _graphView;
}

class NsPanelGraphCard extends NsInfoCard {
  static get cardType() { return 'nspanel-graph-card'; }
  static get extraCss() { return GRAPH_CSS; }
  static get accent() { return '#7cc4ff'; }
  static get requiresEntity() { return false; }
  static get defaultOptions() {
    return {
      entities: null, hours: 24, show_minmax: null, unit: null, decimals: null,
      long_press: 'graph',
    };
  }

  static getStubConfig(hass) {
    const ids = hass && hass.states ? Object.keys(hass.states) : [];
    const found = ids.find((e) => e.indexOf('sensor.') === 0 &&
      /°C|°F|W$|kW$/.test(String((hass.states[e].attributes || {}).unit_of_measurement || '')));
    return { entity: found || 'sensor.example', height: 200 };
  }

  setConfig(config) {
    super.setConfig(config);
    if (!this._items.length) {
      throw new Error(`${this.constructor.cardType}: an "entity", or "entities", is required`);
    }
  }

  /* `entity` for one sensor, `entities` for up to four on one scale: each
     "sensor.x" or {entity, name, color}. unit and decimals are the card's. */
  get _items() {
    const c = this._config;
    const list = Array.isArray(c.entities) && c.entities.length ? c.entities : (c.entity ? [c.entity] : []);
    return list
      .map((it) => (typeof it === 'string' ? { entity: it } : it))
      .filter((it) => it && it.entity)
      .slice(0, GRAPH_MAX)
      .map((it) => Object.assign({ unit: c.unit, decimals: c.decimals }, it));
  }

  _entityIds() { return this._items.map((it) => it.entity); }

  get _hours() { return clamp(Number(this._config.hours) || 24, 1, 168); }

  /* The min-max band: on for one sensor, off behind several, where the bands
     would overlap into a smudge - unless show_minmax says otherwise. */
  get _band() {
    const b = this._config.show_minmax;
    return b === true || (b !== false && this._items.length === 1);
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    const items = this._items;
    const single = items.length === 1;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="gwrap">${GRAPH_SVG}</div>
        <div class="gempty" hidden></div>
        <div class="content">
          <div class="ghead">
            ${single
              ? '<div style="min-width:0"><div class="gval"></div><div class="gname"></div></div>'
              : `<div class="gmulti">${items.map(() =>
                  '<div class="gm"><div class="gval"></div><div class="gname"><span class="gdot"></span><span></span></div></div>').join('')}</div>`}
            <div class="grange"><div class="ghi"></div><div class="glo"></div><div class="gspan"></div></div>
          </div>
        </div>
      </div>
    `;
    const q = (s) => this.shadowRoot.querySelector(s);
    this._card = q('.card');
    this._colours = items.map((it, i) => graphColour(it, i, this._accent()));
    this._vals = Array.from(this.shadowRoot.querySelectorAll('.gval'));
    this._names = single ? [q('.gname')]
      : Array.from(this.shadowRoot.querySelectorAll('.gname span:last-child'));
    if (!single) {
      Array.from(this.shadowRoot.querySelectorAll('.gdot'))
        .forEach((d, i) => { d.style.background = this._colours[i]; });
      // the high and low are one sensor's; with several, the values say it
      q('.ghi').hidden = true;
      q('.glo').hidden = true;
    }
    this._elHi = q('.ghi');
    this._elLo = q('.glo');
    this._elEmpty = q('.gempty');
    this._lines = Array.from(this.shadowRoot.querySelectorAll('.gline'));
    this._bands = Array.from(this.shadowRoot.querySelectorAll('.gband'));
    paintSlots(this._lines, this._bands, this._colours);
    this._grid = q('.ggrid');
    this._yt = q('.gyt');
    q('.gspan').textContent = graphLabel(this._hours);
    this._bindMoreInfo(this._card, () => this._items[0].entity);
    if (this._config.long_press !== 'none') {
      this._bindLongPress(this._card, () => this._openGraph(
        this._items.map((it, i) => Object.assign({}, it, {
          name: it.name || friendly(this._state(it.entity), it.entity),
          color: this._colours[i],
        })),
        this._hours, this._config.title || this._config.name || null, this._band));
    }
    this._watch();
  }

  connectedCallback() {
    super.connectedCallback();
    this._watch();
  }

  _teardown() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._io) { this._io.disconnect(); this._io = null; }
    this._visible = false;
  }

  /* As the camera card: data is asked for only while the card is on screen. */
  _watch() {
    if (this._io || !this._built || !this.isConnected) return;
    if (typeof IntersectionObserver === 'undefined') { this._visible = true; this._fetch(); return; }
    this._io = new IntersectionObserver((entries) => {
      const now = entries[entries.length - 1].isIntersecting;
      if (now === this._visible) return;
      this._visible = now;
      if (now) this._fetch();
      else if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    }, { threshold: 0.1 });
    this._io.observe(this);
  }

  _fetch() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (!this._visible || !this.isConnected) return;
    // a card that comes back on screen within five minutes keeps what it has
    const fresh = this._series && Date.now() - this._series.end < 300e3;
    const again = () => {
      if (this._visible && this.isConnected) this._timer = setTimeout(() => this._fetch(), 300e3);
    };
    if (fresh || !this._hass) {
      if (!this._hass) this._timer = setTimeout(() => this._fetch(), 1000);
      else this._timer = setTimeout(() => this._fetch(), 300e3 - (Date.now() - this._series.end));
      return;
    }
    fetchSeries(this._hass, this._entityIds(), this._hours).then((s) => {
      this._series = s;
      this._pathStamp = null;
      this._failed = false;
      this._scheduleRender();
      again();
    }, () => {
      this._failed = true;
      this._scheduleRender();
      again();
    });
  }

  _render() {
    if (!this._card) return;
    const items = this._items;
    const lives = items.map((it, i) => {
      const s = this._state(it.entity);
      const broken = isBroken(s);
      const n = broken ? null : numeric(s);
      const unit = it.unit == null ? unitOf(s) : it.unit;
      const text = broken ? '—' : (n === null ? (s ? s.state : '—') : fmt(n, it.decimals));
      const shown = text + '|' + unit;
      if (this._vals[i]._shown !== shown) {
        this._vals[i]._shown = shown;
        this._vals[i].innerHTML = unit && n !== null ? `${text}<small>${unit}</small>` : text;
      }
      this._names[i].textContent = items.length === 1 ? this._title()
        : (it.name || friendly(s, it.entity));
      return n;
    });

    if (!this._series) {
      this._elEmpty.hidden = !this._failed;
      this._elEmpty.textContent = 'No history from Home Assistant';
      return;
    }
    const stamp = this._series.end + '|' + lives.join(',');
    if (stamp === this._pathStamp) return;
    this._pathStamp = stamp;
    const p = seriesPaths(this._series, this._hours,
      items.map((it, i) => ({ id: it.entity, live: lives[i] })), this._band);
    this._elEmpty.hidden = !!p;
    if (!p) {
      this._elEmpty.textContent = 'No history from Home Assistant';
      drawSlots(this._lines, this._bands, null);
      this._grid.setAttribute('d', '');
      placeTicks(this._yt, [], 'y');
      this._elHi.textContent = '';
      this._elLo.textContent = '';
      return;
    }
    drawSlots(this._lines, this._bands, p.paths);
    this._grid.setAttribute('d', p.grid);
    // labels need ~18px each: in a short card every other line keeps one
    const graphH = Math.max(40, Number(this._config.height || 200) - 84);
    const gap = graphH / Math.max(1, p.yt.length - 1);
    placeTicks(this._yt, p.yt, 'y', Math.max(1, Math.ceil(18 / gap)), gap);
    this._elHi.textContent = '↑ ' + fmt(p.hi, this._config.decimals);
    this._elLo.textContent = '↓ ' + fmt(p.lo, this._config.decimals);
  }
}

/* ================================================================== *
 * Probe - what is this panel actually running?
 *
 * Drop it on a dashboard once, read the numbers off the glass, delete it.
 * ================================================================== */

class NsPanelProbeCard extends HTMLElement {
  static getStubConfig() { return {}; }
  setConfig(c) { this._config = c || {}; this._render(); }
  set hass(h) { this._hass = h; }
  getCardSize() { return 8; }

  connectedCallback() { this._render(); }

  _render() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    if (this._done) return;
    this._done = true;

    const ua = navigator.userAgent;
    const chrome = (/Chrome\/(\d+)/.exec(ua) || [])[1] || '?';
    const wv = /; wv\)/.test(ua) ? 'WebView' : 'Browser';
    const supports = (prop, val) => {
      try { return CSS.supports(prop, val); } catch (e) { return false; }
    };

    /* Named off the physical resolution rather than the user agent: both panels
       ship the same Android 8.1 build and their UA strings do not tell them
       apart (a Pro 120 reports ro.product.model=px30_evb, an unrenamed Rockchip
       BSP string, so that is no help either). Taken from screen rather than the
       viewport because a browser's own chrome comes off innerHeight and would
       drag the number below any tolerance; screen is also density-independent,
       where the CSS viewport moves with `wm density`. Landscape counts - the
       Pro 120 rotates, the Pro 86 does not. */
    const pw = Math.round(window.screen.width * window.devicePixelRatio);
    const ph = Math.round(window.screen.height * window.devicePixelRatio);
    const panel = (w, h) => {
      const near = (a, b) => Math.abs(a - b) <= 24;
      if (near(w, 480) && near(h, 480)) return 'NSPanel Pro 86';
      if (near(w, 750) && near(h, 1334)) return 'NSPanel Pro 120 (portrait)';
      if (near(w, 1334) && near(h, 750)) return 'NSPanel Pro 120 (landscape)';
      return 'not a known panel';
    };

    const rows = [
      ['viewport', `${window.innerWidth} x ${window.innerHeight} CSS px`],
      ['devicePixelRatio', String(window.devicePixelRatio)],
      ['physical', `${pw} x ${ph} device px`],
      ['panel', panel(pw, ph)],
      ['chromium', `${chrome} (${wv})`],
      ['touch points', String(navigator.maxTouchPoints)],
      ['cores', String(navigator.hardwareConcurrency || '?')],
      ['memory', navigator.deviceMemory ? `${navigator.deviceMemory} GB` : 'not reported'],
      ['PointerEvent', String(typeof window.PointerEvent === 'function')],
      ['ResizeObserver', String(typeof window.ResizeObserver === 'function')],
      ['flex gap', String(supports('gap', '1px'))],
      ['aspect-ratio', String(supports('aspect-ratio', '1/1'))],
      ['dvh units', String(supports('height', '1dvh'))],
      ['color-mix()', String(supports('color', 'color-mix(in srgb, red, blue)'))],
      [':has()', String(supports('selector(:has(a))', '') || (() => {
        try { document.querySelector(':has(*)'); return true; } catch (e) { return false; }
      })())],
      ['backdrop-filter', String(supports('backdrop-filter', 'blur(2px)'))],
      ['WebGL', String((() => {
        try {
          const c = document.createElement('canvas');
          return !!(c.getContext('webgl') || c.getContext('experimental-webgl'));
        } catch (e) { return false; }
      })())],
    ];

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        .p {
          background: #16191f;
          color: #f2f4f7;
          border-radius: 22px;
          padding: 16px 18px;
          font-family: "Roboto Mono", ui-monospace, monospace;
          font-size: 13px;
          line-height: 1.7;
        }
        h3 { margin: 0 0 10px; font-size: 15px; letter-spacing: .1em;
             text-transform: uppercase; color: #98a1b0; font-weight: 700; }
        .r { display: flex; justify-content: space-between; gap: 12px;
             border-bottom: 1px solid rgba(255,255,255,.06); padding: 3px 0; }
        .k { color: #98a1b0; }
        .v { text-align: right; word-break: break-word; }
        .v.no { color: #f87171; }
        .v.yes { color: #6ee7b7; }
        .fps { color: #ffb74a; }
        .ua { margin-top: 10px; color: #6b7482; font-size: 11px; word-break: break-all; }
      </style>
      <div class="p">
        <h3>Panel probe · v${NSPANEL_VERSION}</h3>
        ${rows.map(([k, v]) => {
          const cls = v === 'true' ? ' yes' : v === 'false' ? ' no' : '';
          return `<div class="r"><span class="k">${k}</span><span class="v${cls}">${v}</span></div>`;
        }).join('')}
        <div class="r"><span class="k">paint fps</span><span class="v fps" id="fps">measuring…</span></div>
        <div class="ua">${ua}</div>
      </div>
    `;

    // a short animation-frame sample, then stop - never leave a wall panel busy
    const el = this.shadowRoot.getElementById('fps');
    let frames = 0;
    const t0 = performance.now();
    const tick = () => {
      frames++;
      const dt = performance.now() - t0;
      if (dt < 2000) { requestAnimationFrame(tick); return; }
      el.textContent = `${Math.round((frames / dt) * 1000)} fps (idle)`;
    };
    requestAnimationFrame(tick);
  }
}


/* ================================================================== *
 * Visual editor
 *
 * HA calls Card.getConfigElement() to build the GUI editor behind the
 * dashboard's pencil. The form is driven by ha-form, the frontend's own
 * schema-rendered form, so the controls are the ones HA users already know
 * (entity picker, icon picker, switches) and this file still ships no
 * dependencies of its own.
 *
 * KEEP IN SYNC: every option in NsBaseCard.setConfig's defaults literal and in
 * the README's shared-options table needs a row in SHARED_SCHEMA below, or the
 * GUI will silently drop it. The three lists are one list in three places.
 *
 * `presets` is deliberately absent - it is a list of objects, which ha-form has
 * no control for. The editor says so and leaves that key untouched, so
 * switching to the GUI never destroys presets written in YAML.
 * ================================================================== */

const EDITOR_LABELS = {
  radius: 'Corner radius (px, 0-40)',
  entity: 'Entity',
  presets: 'Presets',
  entities: 'Entities',
  buttons: 'Buttons',
  switches: 'Switches',
  severity: 'Severity colours',
  name: 'Name',
  brightness_pct: 'Brightness (%)',
  color_temp_kelvin: 'Colour temperature (K)',
  rgb_color: 'Colour',
  effect: 'Effect',
  scene: 'Scene',
  position: 'Position (%)',
  temperature: 'Temperature',
  hvac_mode: 'HVAC mode',
  preset_mode: 'Preset mode',
  source: 'Source',
  media_content_id: 'Media id',
  media_content_type: 'Media type',
  volume_pct: 'Volume (%)',
  service: 'Service (instead of the entity\'s own)',
  data: 'Service data',
  problem_when: 'Problem when the state is',
  above: 'Above',
  color: 'Colour (hex)',
  on_text: 'Text while on',
  off_text: 'Text while off',
  show_name: 'Show names',
  show_state: 'Show the state line',
  interval: 'Seconds between pictures',
  fit: 'Picture fit',
  state_entity: 'Lit while this entity is on',
  dots: 'Page dots',
  start: 'Start on page',
  card_spacing: 'Space between pages (px)',
  cards: 'Pages (cards)',
  title: 'Title',
  icon: 'Icon',
  height: 'Height (px)',
  accent: 'Accent colour (hex)',
  show_presets: 'Show presets',
  live: 'Update while dragging',
  echo_ms: 'Ignore state echo (ms)',
  drag_travel: 'Drag travel (px, 0 = card height)',
  swipe_safe: 'Let drags across the fill change page',
  long_press: 'Long press',
  long_press_ms: 'Long press (ms)',
  step: 'Step for the +/- buttons',
  haptics: 'Haptics',
  more_info: 'Tap opens more-info',
  follow_color: 'Use the light\'s own colour',
  show_value: 'Show the value',
  show_icon: 'Show the icon',
  text_background: 'Boxes behind the text (horizontal)',
  text_color: 'Text colour (hex, name or auto; blank = white)',
  fill_direction: 'Fill direction',
  fill_style: 'Fill style',
  clock_size: 'Clock digits (px, 24-160)',
  volume_zoom: 'Quiet scale: card spans 0 to (%, 0 = off)',
  volume_zoom_below: 'Quiet scale below (%)',
  tap_entity: 'Tap runs this entity (instead of play/pause)',
  tap_service: 'Tap calls this service (instead of play/pause)',
  tap_data: 'Tap service data',
  icon_scale: 'Icon scale (1 = normal)',
  color_attribute: 'Colour from this attribute',
  color_entity: 'Attribute read from (default: the entity)',
  colors: 'Colour names to your own colours',
  secondary: 'Second entity (shown underneath)',
  unit: 'Unit (blank = the entity\'s own)',
  decimals: 'Decimals',
  min: 'Range minimum',
  max: 'Range maximum',
  bar: 'Show the level as a bar',
  show_icons: 'Show icons',
  hours: 'Hours shown (1-168)',
  show_minmax: 'Min-max band (blank: only for one sensor)',
  only_problems: 'Only show what is wrong',
  columns: 'Columns',
  all_clear: 'All-clear text',
  show_forecast: 'Show forecast',
  forecast_type: 'Forecast',
  forecast_count: 'Forecast entries',
  hour_24: '24-hour clock',
  show_date: 'Show the date',
  show_seconds: 'Show seconds',
  show_art: 'Show album art',
  show_transport: 'Show transport buttons',
  confirm: 'Ask for a second tap',
  confirm_text: 'Text while waiting for it',
  feedback_ms: 'Hold the tick for (ms)',
  modes: 'Arm buttons',
  sounds: 'Sounds on the panel app',
};

/* A list of objects, drawn by HA's object selector: one row per item with
   add, edit and delete, and a form per item built from `fields`. Keys an
   item carries that are not fields survive the card editor (it only merges
   the form's value over the config) but not the item's own dialog, so every
   documented key is a field. */
function listOf(fields, labelField, descField) {
  const sel = { multiple: true, fields };
  if (labelField) sel.label_field = labelField;
  if (descField) sel.description_field = descField;
  return { object: sel };
}

const NAME_FIELD = { name: { required: true, selector: { text: {} } } };
const PRESET_FIELDS = {
  light: Object.assign({}, NAME_FIELD, {
    brightness_pct: { selector: { number: { min: 1, max: 100, step: 1, mode: 'box' } } },
    color_temp_kelvin: { selector: { number: { min: 1500, max: 7000, step: 50, mode: 'box' } } },
    rgb_color: { selector: { color_rgb: {} } },
    effect: { selector: { text: {} } },
    scene: { selector: { entity: { domain: 'scene' } } },
  }),
  cover: Object.assign({}, NAME_FIELD, {
    position: { required: true, selector: { number: { min: 0, max: 100, step: 1, mode: 'box' } } },
  }),
  climate: Object.assign({}, NAME_FIELD, {
    temperature: { selector: { number: { min: 4, max: 35, step: 0.5, mode: 'box' } } },
    hvac_mode: { selector: { text: {} } },
    preset_mode: { selector: { text: {} } },
  }),
  media: Object.assign({}, NAME_FIELD, {
    entity: { selector: { entity: {} } },
    service: { selector: { text: {} } },
    data: { selector: { object: {} } },
    volume_pct: { selector: { number: { min: 0, max: 100, step: 1, mode: 'box' } } },
    source: { selector: { text: {} } },
    media_content_id: { selector: { text: {} } },
    media_content_type: { selector: { text: {} } },
  }),
};
const ENTITY_FIELD = { entity: { required: true, selector: { entity: {} } } };

/* The tallest card the GUI will offer. This is a panel height, not a card
   limit: 480 was the Pro 86's whole screen, and a card that filled it was the
   most anyone could ask for. A Pro 120 at its factory density of 240 (dpr 1.5)
   gets a 500x889 page in portrait, so the ceiling moved to cover that. The
   runtime never clamped `height` - it interpolates the number straight into
   --ns-height - so YAML above the old cap already worked and still does; only
   the spinner in the editor stopped short. */
const MAX_CARD_HEIGHT = 900;

/* The options every card takes. The entity row is prepended per card, because
   its picker is filtered to that card's domain. */
const SHARED_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'icon', selector: { icon: {} } },
      { name: 'height', selector: { number: { min: 60, max: MAX_CARD_HEIGHT, step: 2, mode: 'box' } } },
      { name: 'radius', selector: { number: { min: 0, max: 40, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'accent', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'show_presets', selector: { boolean: {} } },
      { name: 'haptics', selector: { boolean: {} } },
      { name: 'live', selector: { boolean: {} } },
      { name: 'swipe_safe', selector: { boolean: {} } },
    ],
  },
  {
    name: '', type: 'grid', schema: [
      {
        name: 'long_press',
        selector: { select: { mode: 'dropdown', options: [
          { value: 'sheet', label: 'Full-screen control' },
          { value: 'none', label: 'Nothing' },
        ] } },
      },
      { name: 'long_press_ms', selector: { number: { min: 200, max: 2000, step: 50, mode: 'box' } } },
      { name: 'step', selector: { number: { min: 1, max: 50, step: 1, mode: 'box' } } },
      { name: 'echo_ms', selector: { number: { min: 0, max: 10000, step: 100, mode: 'box' } } },
      { name: 'drag_travel', selector: { number: { min: 0, max: 1000, step: 10, mode: 'box' } } },
    ],
  },
];

class NsBaseCardEditor extends HTMLElement {
  static get rows() { return SHARED_SCHEMA; }
  static get hasEntityRow() { return true; }
  static get entityRequired() { return true; }
  static get domain() { return null; }
  static get note() { return ''; }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this.shadowRoot.innerHTML = `
      <style>
        .note {
          color: var(--secondary-text-color, #8a8a8a);
          font-size: 12px;
          line-height: 1.45;
          padding: 12px 4px 0;
        }
        code { font-size: 12px; }
      </style>
      <ha-form></ha-form>
      <div class="note"></div>
    `;
    this.shadowRoot.querySelector('.note').textContent = this.constructor.note;
    this._form = this.shadowRoot.querySelector('ha-form');
    this._form.computeLabel = (schema) => EDITOR_LABELS[schema.name] || schema.name;
    this._form.addEventListener('value-changed', (e) => this._valueChanged(e));
  }

  setConfig(config) {
    this._config = config || {};
    this._push();
  }

  set hass(hass) {
    this._hass = hass;
    this._form.hass = hass;
  }

  /* rows = the card's own options; the entity row is prepended here because
     only the editor knows whether the picker should be filtered to a domain,
     optional (the clock), or absent entirely (the list cards). */
  get _schema() {
    const c = this.constructor;
    if (!c.hasEntityRow) return c.rows;
    const selector = c.domain ? { entity: { domain: c.domain } } : { entity: {} };
    return [{ name: 'entity', required: c.entityRequired, selector }].concat(c.rows);
  }

  /* `name` was the old spelling of `title`. Show it in the title box so the
     value is not invisible in the GUI; writing back stores `title`. */
  /* Lists that accept a bare entity id (`- sensor.x`) are shown as objects,
     which is what the list control edits; writing back stores objects. */
  _push() {
    const c = this._config;
    this._form.schema = this._schema;
    const data = Object.assign({}, c, { title: c.title || c.name || '' });
    ['entities', 'buttons', 'switches'].forEach((k) => {
      if (Array.isArray(c[k])) {
        data[k] = c[k].map((it) => (typeof it === 'string' ? { entity: it } : it));
      }
    });
    this._form.data = data;
  }

  _valueChanged(e) {
    e.stopPropagation();
    const value = e.detail.value || {};
    // Start from the old config so keys the form does not own - presets above
    // all - survive a trip through the GUI.
    const config = Object.assign({}, this._config, value);
    delete config.name;                       // migrated into title by _push
    Object.keys(config).forEach((k) => {
      if (config[k] === '' || config[k] === undefined || config[k] === null) delete config[k];
    });
    config.type = this._config.type || ('custom:' + this.constructor.cardType);
    this._config = config;
    // Feed the new config straight back into the form. HA normally re-calls
    // setConfig after a config-changed, but not reliably enough to lean on: if
    // the form keeps its first snapshot, the next edit ships that stale copy
    // and silently reverts the field edited before it.
    this._push();
    fireEvent(this, 'config-changed', { config });
  }
}

class NsPanelLightCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-light-card'; }
  static get domain() { return 'light'; }
  static get rows() { return LIGHT_SCHEMA; }
}

class NsPanelCoverCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-cover-card'; }
  static get domain() { return 'cover'; }
  static get rows() { return COVER_SCHEMA; }
}


/* The read-only cards share these four; everything else is per card. */
const INFO_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'icon', selector: { icon: {} } },
      { name: 'height', selector: { number: { min: 60, max: MAX_CARD_HEIGHT, step: 2, mode: 'box' } } },
      { name: 'radius', selector: { number: { min: 0, max: 40, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'accent', selector: { text: {} } },
  { name: 'more_info', selector: { boolean: {} } },
];

/* The information cards' long-press: the full-screen graph, or nothing. */
const GRAPH_LONG_PRESS = {
  name: 'long_press',
  selector: { select: { mode: 'dropdown', options: [
    { value: 'graph', label: 'Graph of the last hours' },
    { value: 'none', label: 'Nothing' },
  ] } },
};

const SENSOR_SCHEMA = INFO_SCHEMA.concat([
  { name: 'secondary', selector: { entity: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'unit', selector: { text: {} } },
      { name: 'decimals', selector: { number: { min: 0, max: 4, step: 1, mode: 'box' } } },
      { name: 'min', selector: { number: { mode: 'box' } } },
      { name: 'max', selector: { number: { mode: 'box' } } },
    ],
  },
  { name: 'bar', selector: { boolean: {} } },
  {
    name: 'severity', selector: listOf({
      above: { required: true, selector: { number: { mode: 'box' } } },
      color: { required: true, selector: { text: {} } },
    }, 'color', 'above'),
  },
  GRAPH_LONG_PRESS,
]);

const GRAPH_SCHEMA = INFO_SCHEMA.concat([
  {
    // several sensors on one scale; `entity` above is the one-sensor spelling
    name: 'entities', selector: listOf({
      entity: { required: true, selector: { entity: { domain: 'sensor' } } },
      name: { selector: { text: {} } },
      color: { selector: { text: {} } },
    }, 'name', 'entity'),
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'hours', selector: { number: { min: 1, max: 168, step: 1, mode: 'box' } } },
      { name: 'show_minmax', selector: { boolean: {} } },
      { name: 'unit', selector: { text: {} } },
      { name: 'decimals', selector: { number: { min: 0, max: 4, step: 1, mode: 'box' } } },
    ],
  },
  GRAPH_LONG_PRESS,
]);

const SENSORS_SCHEMA = INFO_SCHEMA.concat([
  {
    // entity is not required here: an item may be the panel's clock instead
    name: 'entities', selector: listOf({
      entity: { selector: { entity: {} } },
      clock: { label: 'Show local time', selector: { boolean: {} } },
      name: { selector: { text: {} } },
      icon: { selector: { icon: {} } },
      unit: { selector: { text: {} } },
      decimals: { selector: { number: { min: 0, max: 4, step: 1, mode: 'box' } } },
      hour_24: { selector: { boolean: {} } },
      show_seconds: { selector: { boolean: {} } },
    }, 'name', 'entity'),
  },
  { name: 'show_icons', selector: { boolean: {} } },
  GRAPH_LONG_PRESS,
]);

const STATUS_SCHEMA = INFO_SCHEMA.concat([
  {
    name: 'entities', selector: listOf(Object.assign({}, ENTITY_FIELD, {
      name: { selector: { text: {} } },
      icon: { selector: { icon: {} } },
      problem_when: { selector: { text: { multiple: true } } },
    }), 'name', 'entity'),
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'only_problems', selector: { boolean: {} } },
      { name: 'columns', selector: { number: { min: 1, max: 3, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'all_clear', selector: { text: {} } },
]);

const WEATHER_SCHEMA = INFO_SCHEMA.concat([
  { name: 'show_forecast', selector: { boolean: {} } },
  {
    name: '', type: 'grid', schema: [
      {
        name: 'forecast_type',
        selector: { select: { mode: 'dropdown', options: [
          { value: 'daily', label: 'Daily' },
          { value: 'hourly', label: 'Hourly' },
        ] } },
      },
      { name: 'forecast_count', selector: { number: { min: 1, max: 5, step: 1, mode: 'box' } } },
    ],
  },
]);

const CLOCK_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'icon', selector: { icon: {} } },
      { name: 'height', selector: { number: { min: 60, max: MAX_CARD_HEIGHT, step: 2, mode: 'box' } } },
      { name: 'radius', selector: { number: { min: 0, max: 40, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'accent', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'hour_24', selector: { boolean: {} } },
      { name: 'show_date', selector: { boolean: {} } },
      { name: 'clock_size', selector: { number: { min: 24, max: 160, step: 2, mode: 'box' } } },
      { name: 'show_seconds', selector: { boolean: {} } },
      { name: 'more_info', selector: { boolean: {} } },
    ],
  },
];

/* The climate card is a control card, so it takes the control options plus a
   range of its own. */
const CLIMATE_SCHEMA = SHARED_SCHEMA.concat([
  { name: 'presets', selector: listOf(PRESET_FIELDS.climate, 'name', 'temperature') },
  {
    name: '', type: 'grid', schema: [
      { name: 'min', selector: { number: { min: 4, max: 35, step: 0.5, mode: 'box' } } },
      { name: 'max', selector: { number: { min: 4, max: 35, step: 0.5, mode: 'box' } } },
    ],
  },
  { name: 'more_info', selector: { boolean: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'show_value', selector: { boolean: {} } },
      { name: 'show_icon', selector: { boolean: {} } },
      { name: 'show_state', selector: { boolean: {} } },
    ],
  },
  { name: 'text_color', selector: { text: {} } },
]);

/* The light card is the only one whose accent can come from the entity. */
/* fill_direction and fill_style: the light, cover and media cards take both. */
const FILL_SCHEMA = [
  {
    name: 'fill_direction',
    selector: { select: { mode: 'dropdown', options: [
      { value: 'vertical', label: 'Vertical (drag up / down)' },
      { value: 'horizontal', label: 'Horizontal (drag left / right)' },
    ] } },
  },
  {
    name: 'fill_style',
    selector: { select: { mode: 'dropdown', options: [
      { value: 'tint', label: 'Tint (translucent, text stays readable)' },
      { value: 'solid', label: 'Solid (exactly the accent colour)' },
    ] } },
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'show_value', selector: { boolean: {} } },
      { name: 'show_icon', selector: { boolean: {} } },
      { name: 'text_background', selector: { boolean: {} } },
      { name: 'show_state', selector: { boolean: {} } },
    ],
  },
  { name: 'text_color', selector: { text: {} } },
];

const LIGHT_SCHEMA = SHARED_SCHEMA.concat([
  { name: 'presets', selector: listOf(PRESET_FIELDS.light, 'name', 'brightness_pct') },
  { name: 'follow_color', selector: { boolean: {} } },
], FILL_SCHEMA);

const COVER_SCHEMA = SHARED_SCHEMA.concat([
  { name: 'presets', selector: listOf(PRESET_FIELDS.cover, 'name', 'position') },
], FILL_SCHEMA);

/* The media card is a control card, minus the options that make no sense for
   one: there are no levels to preset by dragging, and no ± step worth a row. */
const MEDIA_SCHEMA = SHARED_SCHEMA.concat([
  { name: 'presets', selector: listOf(PRESET_FIELDS.media, 'name', 'source') },
  {
    name: '', type: 'grid', schema: [
      { name: 'show_art', selector: { boolean: {} } },
      { name: 'show_transport', selector: { boolean: {} } },
      { name: 'more_info', selector: { boolean: {} } },
    ],
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'volume_zoom', selector: { number: { min: 0, max: 99, step: 1, mode: 'box' } } },
      { name: 'volume_zoom_below', selector: { number: { min: 1, max: 99, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'tap_entity', selector: { entity: {} } },
  { name: 'tap_service', selector: { text: {} } },
  { name: 'tap_data', selector: { object: {} } },
], FILL_SCHEMA);

/* The button card's entity row is the one-button shorthand; several buttons
   go in the list, which then wins over the entity row. */
const BUTTON_LONG_PRESS = { select: { mode: 'dropdown', options: [
  { value: 'sheet', label: 'Full-screen control (light, cover, media)' },
  { value: 'more-info', label: 'Home Assistant dialog' },
  { value: 'none', label: 'Nothing' },
] } };

const BUTTON_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'icon', selector: { icon: {} } },
      { name: 'height', selector: { number: { min: 60, max: MAX_CARD_HEIGHT, step: 2, mode: 'box' } } },
      { name: 'radius', selector: { number: { min: 0, max: 40, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'accent', selector: { text: {} } },
  {
    name: 'buttons', selector: listOf({
      entity: { selector: { entity: {} } },
      name: { selector: { text: {} } },
      icon: { selector: { icon: {} } },
      confirm: { selector: { boolean: {} } },
      confirm_text: { selector: { text: {} } },
      service: { selector: { text: {} } },
      data: { selector: { object: {} } },
      state_entity: { selector: { entity: {} } },
      color: { selector: { text: {} } },
      show_name: { selector: { boolean: {} } },
      icon_scale: { selector: { number: { min: 0.5, max: 3, step: 0.1, mode: 'box' } } },
      color_attribute: { selector: { text: {} } },
      color_entity: { selector: { entity: {} } },
      long_press: { selector: BUTTON_LONG_PRESS },
    }, 'name', 'entity'),
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'columns', selector: { number: { min: 1, max: 4, step: 1, mode: 'box' } } },
      { name: 'feedback_ms', selector: { number: { min: 0, max: 5000, step: 100, mode: 'box' } } },
      { name: 'confirm', selector: { boolean: {} } },
      { name: 'haptics', selector: { boolean: {} } },
      { name: 'more_info', selector: { boolean: {} } },
      { name: 'show_name', selector: { boolean: {} } },
      { name: 'icon_scale', selector: { number: { min: 0.5, max: 3, step: 0.1, mode: 'box' } } },
    ],
  },
  { name: 'confirm_text', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'long_press', selector: BUTTON_LONG_PRESS },
      { name: 'long_press_ms', selector: { number: { min: 200, max: 2000, step: 50, mode: 'box' } } },
    ],
  },
  { name: 'colors', selector: { object: {} } },
];

/* The pages are whole cards, which no form draws: the object selector with
   no fields is HA's YAML box. */
const CAMERA_SCHEMA = INFO_SCHEMA.concat([
  {
    name: '', type: 'grid', schema: [
      { name: 'interval', selector: { number: { min: 0.2, max: 60, step: 0.1, mode: 'box' } } },
      {
        name: 'fit',
        selector: { select: { mode: 'dropdown', options: [
          { value: 'cover', label: 'Fill the card (crop)' },
          { value: 'contain', label: 'Whole picture' },
        ] } },
      },
      { name: 'show_name', selector: { boolean: {} } },
    ],
  },
]);

const SWIPE_SCHEMA = [
  {
    name: '', type: 'grid', schema: [
      { name: 'dots', selector: { boolean: {} } },
      { name: 'start', selector: { number: { min: 0, max: 20, step: 1, mode: 'box' } } },
      { name: 'card_spacing', selector: { number: { min: 0, max: 60, step: 2, mode: 'box' } } },
    ],
  },
  { name: 'cards', selector: { object: {} } },
];

const SWITCH_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'icon', selector: { icon: {} } },
      { name: 'height', selector: { number: { min: 60, max: MAX_CARD_HEIGHT, step: 2, mode: 'box' } } },
      { name: 'radius', selector: { number: { min: 0, max: 40, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'accent', selector: { text: {} } },
  {
    name: 'switches', selector: listOf({
      entity: { required: true, selector: { entity: { domain: SWITCH_DOMAINS } } },
      name: { selector: { text: {} } },
      icon: { selector: { icon: {} } },
      show_name: { selector: { boolean: {} } },
      show_state: { selector: { boolean: {} } },
    }, 'name', 'entity'),
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'columns', selector: { number: { min: 1, max: 3, step: 1, mode: 'box' } } },
      { name: 'echo_ms', selector: { number: { min: 0, max: 5000, step: 100, mode: 'box' } } },
      { name: 'haptics', selector: { boolean: {} } },
      { name: 'more_info', selector: { boolean: {} } },
      { name: 'show_name', selector: { boolean: {} } },
      { name: 'show_state', selector: { boolean: {} } },
    ],
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'on_text', selector: { text: {} } },
      { name: 'off_text', selector: { text: {} } },
    ],
  },
];

const ALARM_SCHEMA = [
  { name: 'title', selector: { text: {} } },
  {
    name: '', type: 'grid', schema: [
      { name: 'icon', selector: { icon: {} } },
      { name: 'height', selector: { number: { min: 60, max: MAX_CARD_HEIGHT, step: 2, mode: 'box' } } },
      { name: 'radius', selector: { number: { min: 0, max: 40, step: 1, mode: 'box' } } },
    ],
  },
  { name: 'accent', selector: { text: {} } },
  {
    name: 'modes', selector: {
      select: {
        multiple: true, mode: 'list',
        options: ALARM_MODES.map((m) => ({ value: m[0], label: m[1] })),
      },
    },
  },
  {
    name: '', type: 'grid', schema: [
      { name: 'sounds', selector: { boolean: {} } },
      { name: 'haptics', selector: { boolean: {} } },
      { name: 'more_info', selector: { boolean: {} } },
    ],
  },
];

const LIST_NOTE = '';

class NsPanelClimateCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-climate-card'; }
  static get domain() { return 'climate'; }
  static get rows() { return CLIMATE_SCHEMA; }
}

class NsPanelMediaCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-media-card'; }
  static get domain() { return 'media_player'; }
  static get rows() { return MEDIA_SCHEMA; }
  static get note() {
    return 'Presets are favourites: a source to select, or a media id to play.';
  }
}

class NsPanelSwitchCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-switch-card'; }
  static get entityRequired() { return false; }
  static get domain() { return SWITCH_DOMAINS; }
  static get rows() { return SWITCH_SCHEMA; }
  static get note() {
    return 'One switch: pick the entity. Several: add them under Switches, which then wins.';
  }
}

class NsPanelCameraCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-camera-card'; }
  static get domain() { return 'camera'; }
  static get rows() { return CAMERA_SCHEMA; }
  static get note() {
    return 'A still, refreshed while the card is on screen and never otherwise. ' +
      'Tap opens the live view in Home Assistant.';
  }
}

class NsPanelSwipeCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-swipe-card'; }
  static get hasEntityRow() { return false; }
  static get rows() { return SWIPE_SCHEMA; }
  static get note() {
    return 'Each page is one card, usually a vertical-stack of nspanel cards that adds up to ' +
      'the panel height. The native app reads the same list as its pages.';
  }
}

class NsPanelButtonCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-button-card'; }
  static get entityRequired() { return false; }
  static get rows() { return BUTTON_SCHEMA; }
  static get note() {
    return 'One entity here is the single-button shorthand. For several buttons use ' +
      'a `buttons:` list in YAML - the GUI leaves it alone.';
  }
}

class NsPanelAlarmCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-alarm-card'; }
  static get domain() { return 'alarm_control_panel'; }
  static get rows() { return ALARM_SCHEMA; }
  static get note() {
    return 'A mode the alarm does not support is hidden even if ticked. Sounds and ' +
      'haptics only do something in the native panel app.';
  }
}

class NsPanelSensorCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-sensor-card'; }
  static get rows() { return SENSOR_SCHEMA; }
  static get note() { return 'Severity colours: the last one whose "above" the value passes wins.'; }
}

class NsPanelGraphCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-graph-card'; }
  static get entityRequired() { return false; }
  static get rows() { return GRAPH_SCHEMA; }
  static get note() { return 'From Home Assistant\'s statistics: works for any sensor with a state class.'; }
}

class NsPanelSensorsCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-sensors-card'; }
  static get hasEntityRow() { return false; }
  static get rows() { return SENSORS_SCHEMA; }
  static get note() { return LIST_NOTE; }
}

class NsPanelStatusCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-status-card'; }
  static get hasEntityRow() { return false; }
  static get rows() { return STATUS_SCHEMA; }
  static get note() { return LIST_NOTE; }
}

class NsPanelWeatherCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-weather-card'; }
  static get domain() { return 'weather'; }
  static get rows() { return WEATHER_SCHEMA; }
  static get note() {
    return 'The forecast comes from Home Assistant on its own subscription; ' +
      'turn it off above if the entity has none.';
  }
}

class NsPanelClockCardEditor extends NsBaseCardEditor {
  static get cardType() { return 'nspanel-clock-card'; }
  static get entityRequired() { return false; }
  static get rows() { return CLOCK_SCHEMA; }
  static get note() {
    return 'The entity is optional: pick a calendar or sensor to print a line ' +
      'under the clock, or leave it empty for just the time.';
  }
}

/* ================================================================== *
 * Camera card - a doorbell, a driveway, on the wall
 *
 * Not video. A still from Home Assistant's camera proxy, asked for at the
 * card's own size and replaced about once a second, and only while the
 * card is actually on screen: an IntersectionObserver starts and stops it,
 * so a camera on page three costs nothing while page one is showing. That
 * is what this hardware can afford - no decoder, no stream held open - and
 * it works for every camera HA has, whatever it speaks upstream. The next
 * picture is requested when the last one has arrived, so a slow network
 * slows the pictures down rather than piling requests up.
 * ================================================================== */

const CAMERA_CSS = `
.cam {
  position: absolute; inset: 0;
  width: 100%; height: 100%;
  object-fit: cover;
  background: #000;
}
.cam.contain { object-fit: contain; }
.cscrim {
  position: absolute; left: 0; right: 0; bottom: 0; height: 72px;
  background: linear-gradient(to top, rgba(0,0,0,.55), rgba(0,0,0,0));
  pointer-events: none;
}
.cl {
  position: absolute; left: 20px; right: 20px; bottom: 14px;
  font-size: 18px; font-weight: 600; letter-spacing: -0.01em;
  color: #fff; text-shadow: 0 1px 4px rgba(0,0,0,.6);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  pointer-events: none;
}
.cempty {
  position: absolute; inset: 0;
  display: flex; flex-direction: column; align-items: center; justify-content: center;
  gap: 8px; color: var(--ns-muted); font-size: 15px;
}
.cempty ha-icon { --mdc-icon-size: 44px; }
`;

class NsPanelCameraCard extends NsInfoCard {
  static get cardType() { return 'nspanel-camera-card'; }
  static get extraCss() { return CAMERA_CSS; }
  static get accent() { return '#7cc4ff'; }
  static get defaultOptions() { return { interval: 1, fit: 'cover', show_name: true }; }

  static getStubConfig(hass) {
    const found = hass && hass.states
      ? Object.keys(hass.states).find((e) => e.indexOf('camera.') === 0)
      : null;
    return { entity: found || 'camera.example', height: 300 };
  }

  _build() {
    if (this._built || !this._config) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      ${this._shell()}
        <div class="cempty"><ha-icon icon="mdi:cctv"></ha-icon><div class="ct"></div></div>
        <img class="cam ${this._config.fit === 'contain' ? 'contain' : ''}" alt="" hidden>
        <div class="cscrim" hidden></div>
        <div class="cl" hidden></div>
      </div>
    `;
    this._card = this.shadowRoot.querySelector('.card');
    this._img = this.shadowRoot.querySelector('.cam');
    this._elEmpty = this.shadowRoot.querySelector('.cempty');
    this._elEmptyText = this.shadowRoot.querySelector('.ct');
    this._elScrim = this.shadowRoot.querySelector('.cscrim');
    this._elLabel = this.shadowRoot.querySelector('.cl');
    this._bindMoreInfo(this._card);
    this._img.addEventListener('load', () => {
      this._fails = 0;
      this._img.hidden = false;
      this._elEmpty.hidden = true;
      this._again(this._intervalMs());
    });
    this._img.addEventListener('error', () => {
      this._fails = (this._fails || 0) + 1;
      if (this._fails >= 3) { this._img.hidden = true; this._elEmpty.hidden = false; }
      this._again(Math.max(3000, this._intervalMs()));
    });
    this._watch();
  }

  connectedCallback() {
    super.connectedCallback();
    this._watch();
  }

  _teardown() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this._io) { this._io.disconnect(); this._io = null; }
    this._visible = false;
    this._waiting = false;
  }

  _intervalMs() { return Math.round(clamp(Number(this._config.interval) || 1, 0.2, 3600) * 1000); }

  /* On screen is the only time this card asks for anything. */
  _watch() {
    if (this._io || !this._built || !this.isConnected) return;
    if (typeof IntersectionObserver === 'undefined') { this._visible = true; this._poll(); return; }
    this._io = new IntersectionObserver((entries) => {
      const now = entries[entries.length - 1].isIntersecting;
      if (now === this._visible) return;
      this._visible = now;
      if (now) this._poll();
      else if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    }, { threshold: 0.2 });
    this._io.observe(this);
  }

  _again(ms) {
    this._waiting = false;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(() => { this._timer = null; this._poll(); }, ms);
  }

  _poll() {
    if (!this._visible || !this.isConnected || this._waiting || !this._img) return;
    if (document.hidden) { this._again(1000); return; }
    const s = this._stateObj;
    if (!s || s.state === 'unavailable') { this._again(3000); return; }
    const a = s.attributes || {};
    let url;
    if (a.entity_picture && String(a.entity_picture).indexOf('data:') === 0) {
      url = a.entity_picture; // the preview bench; a real camera never has one
    } else {
      // at the card's own size: HA scales the still, so a 4 MP camera does not
      // send 1.5 MB to a 480 px panel every second
      const dpr = window.devicePixelRatio || 1;
      const w = Math.max(160, Math.round(this.clientWidth * dpr));
      const h = Math.max(120, Math.round(this.clientHeight * dpr));
      const path = '/api/camera_proxy/' + this._config.entity + '?token=' + (a.access_token || '') +
        '&width=' + w + '&height=' + h + '&t=' + Date.now();
      url = this._hass && typeof this._hass.hassUrl === 'function' ? this._hass.hassUrl(path) : path;
    }
    this._waiting = true;
    if (this._img.src === url) { this._again(this._intervalMs()); return; }
    this._img.src = url;
  }

  _render() {
    if (!this._elLabel) return;
    const s = this._stateObj;
    const gone = !s || s.state === 'unavailable';
    const show = !!this._config.show_name;
    this._elLabel.hidden = !show;
    this._elScrim.hidden = !show || this._img.hidden;
    this._elLabel.textContent = this._title();
    this._elEmptyText.textContent = gone ? 'Camera unavailable' : 'Loading\u2026';
    // the first hass is when the camera's token arrives
    if (this._visible && !this._waiting && !this._timer) this._poll();
  }
}

/* ================================================================== *
 * Swipe card - pages side by side, a finger moves between them
 *
 * The panel's own pager, so a dashboard needs nothing from HACS but this
 * bundle. Deliberately not a JS gesture: the cards declare touch-action
 * pan-x and release horizontal-first drags, so a native scroll-snap
 * container picks them up and the browser pans on the compositor - no
 * script runs during a swipe. The native app reads the same card as its
 * list of pages. `simple-swipe-card` configs keep working: the app treats
 * any *swipe-card the same, and this card understands show_pagination.
 * ================================================================== */

const SWIPE_CSS = `
:host { display: block; }
.wrap { position: relative; }
.swipe {
  display: flex;
  overflow-x: auto;
  overflow-y: hidden;
  scroll-snap-type: x mandatory;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: none;
  gap: var(--ns-swipe-gap, 12px);
}
.swipe::-webkit-scrollbar { display: none; }
.page {
  flex: 0 0 100%;
  width: 100%;
  min-width: 0;
  box-sizing: border-box;
  scroll-snap-align: start;
  scroll-snap-stop: always;
}
.wrap.paged .page { padding-bottom: 22px; }
.dots {
  position: absolute;
  left: 0; right: 0; bottom: 6px;
  display: flex;
  justify-content: center;
  gap: 7px;
  pointer-events: none;
}
.dot {
  width: 7px; height: 7px;
  border-radius: 50%;
  background: rgba(255,255,255,.22);
  /* opacity and transform only - the budget applies here too */
  transition: opacity .15s linear, transform .15s ease-out;
}
.dot.on { background: #f2f4f7; transform: scale(1.15); }
.err { padding: 12px; color: #f87171; font: 13px/1.4 sans-serif; }
`;

class NsPanelSwipeCard extends HTMLElement {
  static get cardType() { return 'nspanel-swipe-card'; }
  static getConfigElement() { return document.createElement('nspanel-swipe-card-editor'); }
  static getStubConfig() { return { cards: [], dots: true }; }
  static get defaultOptions() { return { cards: [], dots: true, start: 0, card_spacing: 12 }; }

  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._children = [];
  }

  setConfig(config) {
    if (config && config.cards !== undefined && !Array.isArray(config.cards)) {
      throw new Error('nspanel-swipe-card: "cards" is the list of pages');
    }
    const c = Object.assign({}, NsPanelSwipeCard.defaultOptions, config || {});
    if (!Array.isArray(c.cards)) c.cards = [];
    // simple-swipe-card's spelling, so a dashboard moves over by changing one word
    if (config.show_pagination === false) c.dots = false;
    c.start = Math.max(0, Math.round(Number(c.start) || 0));
    c.card_spacing = Math.max(0, Number(c.card_spacing) || 0);
    this._config = c;
    this._build();
  }

  set hass(hass) {
    this._hass = hass;
    this._children.forEach((el) => { el.hass = hass; });
  }

  get hass() { return this._hass; }

  /* The tallest page; HA asks before the children exist, so guess roomy. */
  getCardSize() {
    let max = 0;
    this._children.forEach((el) => {
      const n = typeof el.getCardSize === 'function' ? el.getCardSize() : 0;
      if (typeof n === 'number' && n > max) max = n;
    });
    return max || 8;
  }

  getLayoutOptions() { return { grid_columns: 'full', grid_rows: 'auto' }; }

  /* Outside Home Assistant (the bench) there are no card helpers; our own
     elements can still be made directly. */
  static _bare(child) {
    const tag = String(child.type || '').replace(/^custom:/, '');
    if (!customElements.get(tag)) throw new Error(`${tag}: not available outside Home Assistant`);
    const el = document.createElement(tag);
    el.setConfig(child);
    return el;
  }

  async _build() {
    const cfg = this._config;
    const show = cfg.dots && cfg.cards.length > 1;
    this.shadowRoot.innerHTML = `
      <style>${SWIPE_CSS}</style>
      <div class="wrap ${show ? 'paged' : ''}">
        <div class="swipe" style="--ns-swipe-gap:${cfg.card_spacing}px"></div>
        <div class="dots" ${show ? '' : 'hidden'}></div>
      </div>
    `;
    const swipe = this.shadowRoot.querySelector('.swipe');
    const dots = this.shadowRoot.querySelector('.dots');
    const helpers = window.loadCardHelpers ? await window.loadCardHelpers() : null;
    if (this._config !== cfg) return; // reconfigured while the helpers loaded
    this._children = cfg.cards.map((child) => {
      const page = document.createElement('div');
      page.className = 'page';
      let el;
      try {
        el = helpers ? helpers.createCardElement(child) : NsPanelSwipeCard._bare(child);
      } catch (e) {
        el = document.createElement('div');
        el.className = 'err';
        el.textContent = String(e && e.message || e);
      }
      if (this._hass) el.hass = this._hass;
      page.appendChild(el);
      swipe.appendChild(page);
      const dot = document.createElement('div');
      dot.className = 'dot';
      dots.appendChild(dot);
      return el;
    });

    let shown = -1;
    const mark = (i) => {
      if (i === shown) return;
      shown = i;
      const all = dots.children;
      for (let n = 0; n < all.length; n++) all[n].classList.toggle('on', n === i);
    };
    const stride = () => (swipe.clientWidth || 1) + cfg.card_spacing;
    let queued = false;
    swipe.addEventListener('scroll', () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        mark(Math.round(swipe.scrollLeft / stride()));
      });
    }, { passive: true });
    mark(0);
    if (cfg.start > 0) {
      requestAnimationFrame(() => {
        swipe.scrollLeft = Math.min(cfg.start, cfg.cards.length - 1) * stride();
      });
    }
  }
}

/* ================================================================== *
 * Screensaver config card
 *
 * Not a card: a place in the dashboard to configure the native app's
 * screensaver (after, image_url, clock, proximity wake - see the app's
 * README). The app reads it out of the Lovelace config and drops it from
 * the pages. In a browser it renders nothing at all; it exists here so
 * Lovelace does not show "custom element doesn't exist" where it sits.
 * ================================================================== */

class NsPanelScreensaverCard extends HTMLElement {
  static getStubConfig() { return { after: 300 }; }
  setConfig(c) { this._config = c || {}; }
  set hass(h) { this._hass = h; }
  getCardSize() { return 0; }
  getLayoutOptions() { return { grid_rows: 0, grid_columns: 'full' }; }
  connectedCallback() { this.style.display = 'none'; }
}

/* ================================================================== *
 * registration
 * ================================================================== */

customElements.define('nspanel-light-card', NsPanelLightCard);
customElements.define('nspanel-cover-card', NsPanelCoverCard);
customElements.define('nspanel-probe-card', NsPanelProbeCard);
customElements.define('nspanel-climate-card', NsPanelClimateCard);
customElements.define('nspanel-media-card', NsPanelMediaCard);
customElements.define('nspanel-button-card', NsPanelButtonCard);
customElements.define('nspanel-switch-card', NsPanelSwitchCard);
customElements.define('nspanel-alarm-card', NsPanelAlarmCard);
customElements.define('nspanel-sensor-card', NsPanelSensorCard);
customElements.define('nspanel-sensors-card', NsPanelSensorsCard);
customElements.define('nspanel-status-card', NsPanelStatusCard);
customElements.define('nspanel-weather-card', NsPanelWeatherCard);
customElements.define('nspanel-clock-card', NsPanelClockCard);
customElements.define('nspanel-swipe-card', NsPanelSwipeCard);
customElements.define('nspanel-camera-card', NsPanelCameraCard);
customElements.define('nspanel-graph-card', NsPanelGraphCard);
customElements.define('nspanel-screensaver', NsPanelScreensaverCard);

customElements.define('nspanel-light-card-editor', NsPanelLightCardEditor);
customElements.define('nspanel-cover-card-editor', NsPanelCoverCardEditor);
customElements.define('nspanel-climate-card-editor', NsPanelClimateCardEditor);
customElements.define('nspanel-media-card-editor', NsPanelMediaCardEditor);
customElements.define('nspanel-button-card-editor', NsPanelButtonCardEditor);
customElements.define('nspanel-switch-card-editor', NsPanelSwitchCardEditor);
customElements.define('nspanel-swipe-card-editor', NsPanelSwipeCardEditor);
customElements.define('nspanel-camera-card-editor', NsPanelCameraCardEditor);
customElements.define('nspanel-alarm-card-editor', NsPanelAlarmCardEditor);
customElements.define('nspanel-sensor-card-editor', NsPanelSensorCardEditor);
customElements.define('nspanel-sensors-card-editor', NsPanelSensorsCardEditor);
customElements.define('nspanel-status-card-editor', NsPanelStatusCardEditor);
customElements.define('nspanel-weather-card-editor', NsPanelWeatherCardEditor);
customElements.define('nspanel-clock-card-editor', NsPanelClockCardEditor);
customElements.define('nspanel-graph-card-editor', NsPanelGraphCardEditor);

window.customCards = window.customCards || [];
window.customCards.push(
  {
    type: 'nspanel-light-card',
    name: 'NSPanel Light',
    description: 'Big-touch light control for the NSPanel Pro 86. Drag to dim, long-press for more.',
    preview: true,
  },
  {
    type: 'nspanel-cover-card',
    name: 'NSPanel Cover',
    description: 'Big-touch blind and cover control for the NSPanel Pro 86.',
    preview: true,
  },
  {
    type: 'nspanel-climate-card',
    name: 'NSPanel Climate',
    description: 'Thermostat for the NSPanel Pro 86. Drag to set the target, long-press for modes.',
    preview: true,
  },
  {
    type: 'nspanel-media-card',
    name: 'NSPanel Media',
    description: 'Media player for the NSPanel Pro 86. Drag for volume, tap to play or pause.',
    preview: true,
  },
  {
    type: 'nspanel-button-card',
    name: 'NSPanel Button',
    description: 'Scenes, scripts and automations. Big targets, and it tells you the tap landed.',
    preview: true,
  },
  {
    type: 'nspanel-camera-card',
    name: 'NSPanel Camera',
    description: 'A camera as a still that refreshes only while it is on screen. Made for a doorbell page.',
    preview: true,
  },
  {
    type: 'nspanel-swipe-card',
    name: 'NSPanel Swipe',
    description: 'Pages side by side, swiped. The panel\'s own pager; the app reads it as its pages.',
    preview: false,
  },
  {
    type: 'nspanel-switch-card',
    name: 'NSPanel Switch',
    description: 'Switches, input booleans, fans: on or off, lit while on, echoed at the tap.',
    preview: true,
  },
  {
    type: 'nspanel-alarm-card',
    name: 'NSPanel Alarm',
    description: 'Arm and disarm, with a keypad when the alarm wants a code.',
    preview: true,
  },
  {
    type: 'nspanel-sensor-card',
    name: 'NSPanel Sensor',
    description: 'One reading, large enough to read from across the room.',
    preview: true,
  },
  {
    type: 'nspanel-sensors-card',
    name: 'NSPanel Sensors',
    description: 'Two to four readings side by side, for a panel page that has to earn its space.',
    preview: true,
  },
  {
    type: 'nspanel-status-card',
    name: 'NSPanel Status',
    description: 'Doors, windows, locks: quiet when all is well, loud when it is not.',
    preview: true,
  },
  {
    type: 'nspanel-weather-card',
    name: 'NSPanel Weather',
    description: 'Current conditions and a short forecast, sized for the panel.',
    preview: true,
  },
  {
    type: 'nspanel-clock-card',
    name: 'NSPanel Clock',
    description: 'Time, date and an optional line from any entity. For the page a panel idles on.',
    preview: true,
  },
  {
    type: 'nspanel-graph-card',
    name: 'NSPanel Graph',
    description: 'A sensor\'s last hours from Home Assistant\'s statistics: mean line, min-max band.',
    preview: true,
  },
  {
    type: 'nspanel-screensaver',
    name: 'NSPanel Screensaver',
    description: 'Configures the native NSPanel app\'s screensaver. Renders nothing in a browser.',
    preview: false,
  },
  {
    type: 'nspanel-probe-card',
    name: 'NSPanel Probe',
    description: 'Diagnostics: viewport, WebView version and CSS feature support, read off the panel.',
    preview: true,
  }
);

window.NsPanelCards = {
  version: NSPANEL_VERSION,
  /* Set to an element to mount the full-screen sheet inside it instead of on
     document.body. Used by the preview bench to keep the sheet inside the
     simulated panel; also handy inside a kiosk shell. */
  sheetHost: null,
  NsPanelLightCard,
  NsPanelCoverCard,
  NsPanelProbeCard,
  NsPanelClimateCard,
  NsPanelMediaCard,
  NsPanelButtonCard,
  NsPanelSwitchCard,
  NsPanelSwipeCard,
  NsPanelCameraCard,
  NsPanelAlarmCard,
  NsPanelSensorCard,
  NsPanelSensorsCard,
  NsPanelStatusCard,
  NsPanelWeatherCard,
  NsPanelClockCard,
  NsPanelGraphCard,
  NsInfoCard,
  NsPanelLightCardEditor,
  NsPanelCoverCardEditor,
  NsPanelClimateCardEditor,
  NsPanelMediaCardEditor,
  NsPanelButtonCardEditor,
  NsPanelSwitchCardEditor,
  NsPanelSwipeCardEditor,
  NsPanelCameraCardEditor,
  NsPanelAlarmCardEditor,
  NsPanelSensorCardEditor,
  NsPanelSensorsCardEditor,
  NsPanelStatusCardEditor,
  NsPanelWeatherCardEditor,
  NsPanelClockCardEditor,
  NsPanelGraphCardEditor,
  NsSheet,
};
