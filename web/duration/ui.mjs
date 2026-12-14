// Duration ArtThreads - the node face.
//
// One DOM widget, so a single implementation serves both renderers. Two rows:
// the picker (chips, slider or a number box, whichever the settings say) and a
// readout that always states what will be SENT, because snapping to the model's
// pattern changes the length and that must never be hidden.

import { artGearMask } from "../shared/api_url.mjs";
import { applyAdaptiveCanvasOnly, isVueNodes } from "../shared/nodes2.mjs";
import { installCanvasZoomPassthrough } from "../shared/canvas_zoom.mjs";
import { installNodeAccent, ACC } from "../shared/node_settings.mjs";
import { installResizeFloor } from "../shared/resize_floor.mjs";
import {
  ROW_H, READOUT_H, BODY_PAD, PICK_CHIPS, PICK_SLIDER, PICK_NUMBER,
  readState, writeState, clampToPick,
} from "./core.mjs?v=3";
import { computeLocal } from "./compute.mjs?v=2";
import { previewCustom } from "./api.mjs?v=2";

const ROOT_CLASS = "at-dur-root";
const WIDGET_NAME = "duration_ui";
// Namespaced so a future frontend cannot claim the type name and render its own
// widget instead of our element (the Show Text bug).
const WIDGET_TYPE = "ArtThreads_duration";

let _cssDone = false;

// Classic stacks one 20px slot row per output ABOVE the widgets, and our two
// output labels are right-aligned - so the left half of that 40px band is dead
// space, and the body used to start 46px down with a visible gap. We lift the
// widget over the band (widgets_start_y in index.js) and put the READOUT there,
// reserving the right for the labels. Nodes 2.0 renders the dots in their own
// block, so it has no band to reclaim and keeps the plain stacked layout.
export const SLOT_BAND = 40;
// Room for the longest right-aligned output label plus its dot.
//
// DERIVED FROM A PIXEL SCAN of the drawn node, not from arithmetic - two
// guesses (92, then 74) both left a gap the user could see. Scanning the canvas
// for the first light pixel on each output row put "seconds" (the wider label)
// at node-x 264 on a 330-wide node, i.e. 66 in from the right edge.
//
// The picker's content edge lands at `nodeW - 16 - LABEL_RESERVE`, so
//     gap = LABEL_RESERVE - 50
// and it is INDEPENDENT of node width, because both the labels and our content
// are anchored to the right edge. 58 leaves 8px. Re-derive by re-scanning if the
// output names or the node font ever change.
export const LABEL_RESERVE = 58;
// Classic hands the DOM widget `node.size[1] - widgets_start_y - 2*margin`, so
// the node has to be that much taller than the content. Measured, not guessed.
const CLASSIC_CHROME = 22;

export function bodyHeight(vue = isVueNodes()) {
  const content = ROW_H + 4 + READOUT_H + BODY_PAD + 2;
  return vue ? ROW_H + READOUT_H + BODY_PAD * 2 + 6 : content + CLASSIC_CHROME;
}

export function injectCSS() {
  if (_cssDone) return;
  _cssDone = true;
  const css = `
  .${ROOT_CLASS}{
    box-sizing:border-box; display:flex; flex-direction:column; gap:4px;
    padding:${BODY_PAD}px; font:12px 'Segoe UI',sans-serif; user-select:none;
    /* Transparent, not a panel colour: an opaque root would cover the slot
       labels the node paints in the same band. */
    background:transparent;
  }
  /* Classic: the body is lifted over the output-slot band, and the PICKER takes
     the empty left half of it - putting the buttons themselves ~50px higher,
     which is the point. It reserves the right for the "frames" / "seconds"
     labels the node paints there. The readout then runs full width underneath,
     where it has room for the longer text. */
  .${ROOT_CLASS}.classic{ padding-top:2px; }
  .${ROOT_CLASS}.classic .at-dur-pickrow{
    order:-1; padding-right:${LABEL_RESERVE}px;
  }
  /* The readout lands on the SECOND slot row, where "seconds" is painted, so it
     needs the same reserve - otherwise a long readout on a narrow node runs
     straight under the label. It already ellipsises, so it shortens instead. */
  .${ROOT_CLASS}.classic .at-dur-readout{ padding-right:${LABEL_RESERVE}px; }
  .at-dur-pickrow{ display:flex; align-items:center; gap:5px; min-height:${ROW_H}px; }

  /* NEVER wrap. Wrapping pushed a second row of buttons down into the readout
     and the two drew on top of each other as soon as the node was dragged
     narrow. The buttons shrink together instead, which is what someone
     deliberately making the node smaller is asking for; overflow:hidden is the
     backstop for a chip list long enough that even that runs out. */
  .at-dur-chips{
    display:flex; gap:4px; flex:1 1 auto; min-width:0;
    flex-wrap:nowrap; overflow:hidden;
  }
  .at-dur-chip{
    flex:1 1 auto; min-width:28px; box-sizing:border-box;
    background:rgba(255,255,255,0.05); border:1px solid rgba(255,255,255,0.14);
    border-radius:4px; color:rgba(255,255,255,0.72); font-size:12px;
    padding:4px 6px; cursor:pointer; text-align:center; line-height:1.1;
  }
  .at-dur-chip:hover{ border-color:${ACC}; color:#ddd; }
  .at-dur-chip.on, .at-dur-chip.on:hover{
    background:${ACC}; border-color:${ACC}; color:#fff;
  }

  .at-dur-slider{
    flex:1 1 auto; min-width:0; height:${ROW_H - 4}px; box-sizing:border-box;
    position:relative; overflow:hidden; cursor:ew-resize;
    background:#1d1d1d; border:1px solid #444; border-radius:4px;
  }
  .at-dur-slider:hover{ border-color:${ACC}; }
  .at-dur-fill{ position:absolute; left:0; top:0; bottom:0; background:${ACC}; pointer-events:none; }
  .at-dur-sval{
    position:absolute; inset:0; display:flex; align-items:center;
    justify-content:space-between; padding:0 7px; pointer-events:none;
    font-size:12px; color:#ddd;
  }
  .at-dur-slabel{ color:rgba(255,255,255,0.75); }

  .at-dur-num{
    flex:1 1 auto; min-width:0; height:${ROW_H - 4}px; box-sizing:border-box;
    background:#1d1d1d; border:1px solid #444; border-radius:4px;
    color:#ddd; font:12px 'Segoe UI',sans-serif; padding:0 7px; outline:none;
  }
  .at-dur-num:focus{ border-color:${ACC}; }
  .at-dur-manual{ flex:none; min-width:0; }

  /* The bundled gear SVG as a mask, never the emoji: an emoji is drawn by the
     OS, so it is a different shape and baseline on every platform. */
  .at-dur-gear{
    flex:none; width:16px; height:16px; padding:0; margin:0; line-height:0;
    background:none; border:none; cursor:pointer;
  }
  .at-dur-gear::before{
    content:""; display:block; width:14px; height:14px; background:#bbb;
    -webkit-mask:url("${artGearMask()}") center/contain no-repeat;
    mask:url("${artGearMask()}") center/contain no-repeat;
  }
  .at-dur-gear:hover::before{ background:${ACC}; }

  .at-dur-readout{
    min-height:${READOUT_H}px; display:flex; align-items:center; gap:5px;
    font-size:11px; color:${ACC}; white-space:nowrap; overflow:hidden;
    text-overflow:ellipsis;
  }
  .at-dur-readout .dim{ color:rgba(255,255,255,0.42); }
  .at-dur-readout.bad{ color:#e8694a; }
  `;
  const el = document.createElement("style");
  el.textContent = css;
  document.head.appendChild(el);
}

/** Trim float dust for display: 5 -> "5", 5.5 -> "5.5", 5.1667 -> "5.17". */
function fmt(value, places = 2) {
  const rounded = Math.round(value * 10 ** places) / 10 ** places;
  return String(rounded);
}

export function buildFace(node, openPanel) {
  const root = document.createElement("div");
  root.className = ROOT_CLASS + (isVueNodes() ? "" : " classic");

  const pickRow = document.createElement("div");
  pickRow.className = "at-dur-pickrow";
  const readout = document.createElement("div");
  readout.className = "at-dur-readout";
  root.append(pickRow, readout);

  node._atDurRoot = root;
  node._atDurPickRow = pickRow;
  node._atDurReadout = readout;
  node._atDurOpenPanel = openPanel;

  const widget = node.addDOMWidget(WIDGET_NAME, WIDGET_TYPE, root, {
    serialize: false,
    getMinHeight: () => bodyHeight(),
  });
  // BOTH flags, they are not the same one: options.serialize keeps the widget
  // out of the PROMPT, widget.serialize (top level) keeps it out of the saved
  // WORKFLOW. With only the first, the node wrote widgets_values: [""] into
  // every saved file - state that means nothing and can differ between
  // renderers, which is how a clean workflow starts opening "modified".
  widget.serialize = false;
  // canvasOnly must be TRUE in Classic (keeps it out of the Parameters tab) and
  // FALSE in Nodes 2.0 (or the Vue body renders nothing) - hence the live getter.
  applyAdaptiveCanvasOnly(widget);
  // Without this the wheel stops zooming the canvas whenever the cursor is over
  // this node, because the DOM widget swallows it (convention #17).
  installCanvasZoomPassthrough(root);
  installNodeAccent(node, root);
  // Pins a content floor ONLY while a resize handle is dragged, so the rows
  // cannot be squashed out of the frame - and node.size is never written, so a
  // clean workflow cannot open "modified".
  node._atDurFloorOff = installResizeFloor(root, () => bodyHeight());

  return widget;
}

function renderChips(node, st, pickRow) {
  const wrap = document.createElement("div");
  wrap.className = "at-dur-chips";
  for (const v of st.values) {
    const b = document.createElement("button");
    b.className = "at-dur-chip" + (Math.abs(v - st.seconds) < 1e-6 ? " on" : "");
    b.textContent = fmt(v) + "s";
    b.title = `Make the video ${fmt(v)} seconds long`;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      writeState(node, { seconds: v });
      renderFace(node);
    });
    wrap.appendChild(b);
  }
  pickRow.appendChild(wrap);
}

function renderSlider(node, st, pickRow) {
  const lo = Math.min(st.min, st.max);
  const hi = Math.max(st.min, st.max);
  const box = document.createElement("div");
  box.className = "at-dur-slider";
  const frac = hi > lo ? (st.seconds - lo) / (hi - lo) : 0;
  const fill = document.createElement("div");
  fill.className = "at-dur-fill";
  fill.style.width = `${Math.max(0, Math.min(1, frac)) * 100}%`;
  const val = document.createElement("div");
  val.className = "at-dur-sval";
  val.innerHTML = "";
  const lab = document.createElement("span");
  lab.className = "at-dur-slabel";
  lab.textContent = "duration";
  const num = document.createElement("span");
  num.textContent = fmt(st.seconds) + " s";
  val.append(lab, num);
  box.append(fill, val);
  box.title = `Drag to set the length (${fmt(lo)} to ${fmt(hi)} seconds)`;

  // Update IN PLACE - never renderFace from here. renderFace rebuilds the row,
  // which would replace this very element under the user's finger: the drag
  // listeners and the pointer capture would go with it, so the slider moved
  // once on pointerdown and then stopped following the cursor.
  const setFromEvent = (ev) => {
    const r = box.getBoundingClientRect();
    if (r.width <= 0) return;
    const f = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
    const next = clampToPick(readState(node), lo + f * (hi - lo));
    const st2 = writeState(node, { seconds: next });
    fill.style.width = `${Math.max(0, Math.min(1, hi > lo ? (next - lo) / (hi - lo) : 0)) * 100}%`;
    num.textContent = fmt(next) + " s";
    paintReadout(node, st2, node._atDurReadout);
    node.setDirtyCanvas?.(true, false);
  };
  const end = () => {
    box.onpointermove = null;
    try { box.releasePointerCapture?.(box._atCap); } catch {}
    box._atCap = null;
  };
  box.addEventListener("pointerdown", (ev) => {
    ev.stopPropagation();
    ev.preventDefault();
    // setPointerCapture AND the buttons guard (convention #20): without both, a
    // release that goes missing leaves the slider stuck to the cursor.
    box._atCap = ev.pointerId;
    try { box.setPointerCapture(ev.pointerId); } catch {}
    setFromEvent(ev);
    box.onpointermove = (mv) => {
      if (!(mv.buttons & 1)) { end(); return; }
      setFromEvent(mv);
    };
  });
  box.addEventListener("pointerup", end);
  box.addEventListener("pointercancel", end);
  box.addEventListener("lostpointercapture", end);
  pickRow.appendChild(box);
}

function renderNumber(node, st, pickRow) {
  const input = document.createElement("input");
  input.className = "at-dur-num";
  input.type = "text";
  input.value = String(st.seconds);
  input.inputMode = "decimal";
  input.setAttribute("aria-label", "Duration in seconds");
  input.title = "Enter a duration in seconds";
  input.addEventListener("pointerdown", (e) => e.stopPropagation());
  input.addEventListener("change", () => {
    const value = input.value.trim();
    const parsed = /^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(value) ? Number(value.replace(",", ".")) : NaN;
    const current = readState(node);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      input.value = String(current.seconds);
      return;
    }
    writeState(node, { seconds: clampToPick(current, parsed) });
    renderFace(node);
  });
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") { e.preventDefault(); input.blur(); }
  });
  pickRow.appendChild(input);
}

export function renderFace(node) {
  const pickRow = node?._atDurPickRow;
  const readout = node?._atDurReadout;
  if (!pickRow || !readout) return;
  // Re-asserted every render, not just at build: the renderer can be switched
  // while the node is on the canvas, and the two layouts are not interchangeable.
  node._atDurRoot?.classList.toggle("classic", !isVueNodes());
  const st = readState(node);

  pickRow.textContent = "";
  if (st.pick === PICK_CHIPS) renderChips(node, st, pickRow);
  else if (st.pick === PICK_SLIDER) renderSlider(node, st, pickRow);
  else renderNumber(node, st, pickRow);

  if (st.pick !== PICK_NUMBER) {
    const manual = document.createElement("button");
    manual.type = "button";
    manual.className = "at-dur-chip at-dur-manual";
    manual.textContent = "Manual";
    manual.title = "Enter a duration in seconds";
    manual.addEventListener("click", (e) => {
      e.stopPropagation();
      const next = writeState(node, { pick: PICK_NUMBER });
      writeState(node, { seconds: clampToPick(next, next.seconds) });
      renderFace(node);
      const input = pickRow.querySelector(".at-dur-num");
      input?.focus();
      input?.select();
    });
    pickRow.appendChild(manual);
  }

  const gear = document.createElement("button");
  gear.className = "at-dur-gear";
  gear.title = "Duration settings";
  gear.addEventListener("click", (e) => {
    e.stopPropagation();
    node._atDurOpenPanel?.(node);
  });
  pickRow.appendChild(gear);

  paintReadout(node, st, readout);
  node.setDirtyCanvas?.(true, false);
}

function writeReadout(readout, seconds, frames, actual, note) {
  readout.className = "at-dur-readout";
  readout.textContent = "";
  const main = document.createElement("span");
  main.textContent = `${seconds} s → ${frames} frames`;
  readout.appendChild(main);
  const dim = document.createElement("span");
  dim.className = "dim";
  // Only mention the true length when snapping actually MOVED it; saying
  // "(5 s)" after "5 s" is noise.
  dim.textContent = note || (Math.abs(actual - seconds) > 0.005 ? `(really ${fmt(actual)} s)` : "");
  if (dim.textContent) readout.appendChild(dim);
}

/**
 * Publish the length this node will really send, for any node downstream that
 * wants to show it BEFORE a run (Load Audio sizes its selection from this).
 *
 * A plain runtime field, defined non-enumerable so no serializer can pick it up
 * and dirty a saved workflow (Vue Compat #18). It is a courtesy, not a
 * contract: a reader must cope with it being absent, because it only exists
 * once this node has painted at least once.
 */
function publishSeconds(node, actual) {
  if (!node || !Number.isFinite(actual)) return;
  try {
    if (!Object.prototype.hasOwnProperty.call(node, "_atLiveSeconds")) {
      Object.defineProperty(node, "_atLiveSeconds",
        { value: actual, writable: true, enumerable: false, configurable: true });
    } else {
      node._atLiveSeconds = actual;
    }
  } catch (_e) { /* a frozen node is not worth failing a paint over */ }
}

export function paintReadout(node, st, readout) {
  const local = computeLocal(st || readState(node));
  const state = st || readState(node);
  if (!local.custom) {
    publishSeconds(node, local.actual);
    writeReadout(readout, state.seconds, local.frames, local.actual);
    return;
  }
  // A custom formula is evaluated by PYTHON, never re-implemented here - a
  // second expression language would agree with the real one right up until it
  // did not, and a confidently wrong number is worse than a pending one.
  readout.className = "at-dur-readout";
  readout.textContent = `${fmt(state.seconds)} s → working it out...`;
  previewCustom(node, state).then((res) => {
    const live = node._atDurReadout;
    if (!live || live !== readout) return;   // node re-rendered or went away
    if (!res || !res.ok) {
      readout.className = "at-dur-readout bad";
      readout.textContent = `${fmt(state.seconds)} s → formula does not work, using ${res?.frames ?? local.frames} frames`;
      return;
    }
    publishSeconds(node, res.actual);
    writeReadout(readout, state.seconds, res.frames, res.actual);
  });
}

export function destroyFace(node) {
  try { node._atDurFloorOff?.(); } catch {}
  node._atDurFloorOff = null;
  node._atDurRoot = null;
  node._atDurPickRow = null;
  node._atDurReadout = null;
}
