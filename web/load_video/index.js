import { app } from "/scripts/app.js";
import { imageFileUrl, uploadImage } from "../multi_reference/api.mjs";
import { artApiUrl } from "../shared/api_url.mjs";
import { notifyGraphChanged } from "../shared/graph_changed.mjs";
import { registerPromptInjector } from "../shared/graph_prompt.mjs?v=video-input-2";
import { applyAdaptiveCanvasOnly, installCanvasZoomPassthrough } from "../shared/index.mjs";
import { installNodeAccent } from "../shared/node_settings.mjs";
import { injectCSS as injectMediaCSS, openMediaPicker, upstreamSeconds } from "../load_audio/ui.mjs?v=video-timeline-1";
import { fmtTime } from "../load_audio/core.mjs";

const CLASS = "ArtThreadsLoadVideo";
const HIDDEN_INPUT = "LoadVideoState";
const LIMIT = 15;
const MIN_SELECTION = 5 / 24;
const DEFAULTS = {
  enabled: true, file: "", start: 0, length: 5,
  whenUnwired: "whole", whenShort: "available", longestSide: 768,
};

function state(node) {
  return { ...DEFAULTS, ...node.properties?.loadVideoState };
}

registerPromptInjector(CLASS, (node, entry) => {
  entry.inputs ||= {};
  entry.inputs[HIDDEN_INPUT] = JSON.stringify(state(node));
});

function element(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text) item.textContent = text;
  return item;
}

function button(label, click, className = "btn") {
  const item = element("button", className, label);
  item.type = "button";
  item.addEventListener("click", click);
  return item;
}

function field(parent, title, control) {
  const label = element("label", "num");
  label.append(element("span", "lb", title), control);
  parent.append(label);
  return control;
}

function numberField(parent, title, min, step, apply, max) {
  const input = field(parent, title, element("input"));
  input.type = "number";
  input.min = min;
  input.step = step;
  if (max != null) input.max = max;
  input.addEventListener("keydown", (event) => {
    event.stopPropagation();
    if (event.key === "Enter") input.blur();
  });
  input.addEventListener("change", () => {
    if (input.validity.valid && Number.isFinite(input.valueAsNumber)) apply(input.valueAsNumber);
    else input.reportValidity();
  });
  return input;
}

function selectField(parent, title, options, apply) {
  const control = field(parent, title, element("select"));
  control.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
  control.addEventListener("change", () => apply(control.value));
  return control;
}

async function listVideos() {
  try {
    const response = await fetch(artApiUrl("/artthreads/api/video_input/list"), { cache: "no-store" });
    if (!response.ok) return { files: [], error: true };
    const data = await response.json();
    return { files: Array.isArray(data.files) ? data.files : [], error: data.error === true };
  } catch {
    return { files: [], error: true };
  }
}

function clipWindow(current, total, wiredLength) {
  const wired = wiredLength == null ? null : Math.min(LIMIT, wiredLength);
  const locked = wired != null && wired < total - 0.01;
  const start = Math.min(Math.max(0, current.start), Math.max(0, total - (locked ? wired : MIN_SELECTION)));
  const available = Math.max(0, total - start);
  const manual = current.whenUnwired === "length" ? current.length : available;
  const length = Math.min(available, LIMIT, locked ? wired : Math.min(wired ?? LIMIT, manual));
  return { start, end: start + length, length, locked };
}

let cssInstalled = false;
function injectCSS() {
  injectMediaCSS();
  if (cssInstalled) return;
  cssInstalled = true;
  const css = element("style");
  css.textContent = ".at-lv-root{overflow:auto}.at-lv-root .wavebox{flex:none;gap:7px}"
    + ".at-lv-root video{display:block;width:100%;height:166px;object-fit:contain;background:#111;border-radius:4px}"
    + ".at-lv-root [hidden]{display:none!important}"
    + ".at-lv-root .timeline{position:relative;height:30px;border:1px solid #444;border-radius:4px;background:repeating-linear-gradient(90deg,#272727 0 1px,#181818 1px 10%);touch-action:none;cursor:pointer}"
    + ".at-lv-root .selection{position:absolute;top:1px;bottom:1px;background:color-mix(in srgb,var(--at-acc,#5b8def) 25%,#191919);border:1px solid var(--at-acc,#5b8def);box-sizing:border-box;cursor:grab}"
    + ".at-lv-root .handle{position:absolute;top:0;bottom:0;width:7px;background:var(--at-acc,#5b8def);cursor:ew-resize}"
    + ".at-lv-root .handle::before{content:'';position:absolute;left:2px;top:9px;width:2px;height:9px;background:#fff}"
    + ".at-lv-root .head{position:absolute;top:0;bottom:0;width:1px;background:#fff;pointer-events:none}"
    + ".at-lv-root .options{display:grid;gap:5px}.at-lv-root .options select{background:#1d1d1d;color:#ddd;border:1px solid #555;border-radius:4px}"
    + ".at-lv-root button[aria-pressed=false].toggle{opacity:.55}.at-lv-root .readout{flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}";
  document.head.append(css);
}

function buildFace(node) {
  const root = element("div", "at-la-root at-lv-root");
  const fileRow = element("div", "row");
  const filename = element("span", "nm");
  const file = button("", () => openMediaPicker(file, state(node).file, choose, listVideos, "video files"), "file");
  file.setAttribute("aria-label", "Choose reference video from input folder");
  file.append(filename, element("span", "ar", "▼"));
  const upload = element("input");
  upload.type = "file";
  upload.accept = "video/*,.mkv";
  upload.hidden = true;
  const options = element("div", "options");
  options.hidden = true;
  const gear = button("", () => { options.hidden = !options.hidden; }, "btn gear");
  gear.title = "Video settings";
  gear.setAttribute("aria-label", "Video settings");
  fileRow.append(file, button("Upload", () => upload.click()), gear);

  const box = element("div", "wavebox");
  const preview = element("video");
  preview.preload = "metadata";
  preview.muted = true;
  preview.playsInline = true;
  const timeline = element("div", "timeline");
  timeline.title = "Click to seek. Drag the center to move the selection or a handle to trim.";
  const selection = element("div", "selection");
  const left = element("span", "handle");
  const right = element("span", "handle");
  left.style.left = "0";
  right.style.right = "0";
  selection.append(left, right);
  const head = element("span", "head");
  timeline.append(selection, head);
  const times = element("div", "times");
  const from = element("span");
  const range = element("span", "sel");
  const to = element("span");
  times.append(from, range, to);
  box.append(preview, timeline, times);

  const readout = element("div", "out");
  const status = element("span", "readout");
  status.setAttribute("aria-live", "polite");
  const play = button("▶", togglePlay);
  play.setAttribute("aria-label", "Play selected video");
  const toggle = button("On", () => set({ enabled: !state(node).enabled }), "btn toggle");
  readout.append(play, status, toggle);

  const start = numberField(root, "START AT", 0, "any", (value) => set({ start: value }, true));
  const length = numberField(options, "LENGTH", MIN_SELECTION, "any", (value) => set({ length: value, whenUnwired: "length" }), LIMIT);
  const size = numberField(options, "LONG SIDE", 256, 32, (value) => set({ longestSide: value }), 1344);
  const unwired = selectField(options, "Without Duration input", [
    ["whole", "Remaining clip"], ["length", "Use length"],
  ], (value) => set({ whenUnwired: value }));
  const short = selectField(options, "If the clip ends early", [
    ["available", "Use available frames"], ["hold", "Hold last frame"], ["loop", "Loop selection"],
  ], (value) => set({ whenShort: value }));
  options.append(button("Clear video", () => choose("")));
  root.prepend(fileRow, upload, box);
  root.append(readout, options);

  let displayedFile = "";
  let stopAt = null;
  let drag = null;
  const duration = () => Number.isFinite(preview.duration) ? preview.duration : 0;
  const window = () => clipWindow(state(node), duration(), upstreamSeconds(node));
  const round = (x) => Math.round(x * 1000) / 1000;

  function render() {
    const current = state(node);
    if (displayedFile !== current.file) {
      displayedFile = current.file;
      stopAt = null;
      preview.pause();
      if (current.file) preview.src = imageFileUrl(current.file);
      else {
        preview.removeAttribute("src");
        preview.load();
      }
    }
    const total = duration();
    const active = window();
    const ratio = (value) => total > 0 ? (100 * value / total) + "%" : "0%";
    filename.textContent = current.file || "Choose reference video";
    filename.title = current.file;
    preview.hidden = !current.file;
    box.hidden = !current.file;
    start.value = total > 0 ? round(active.start) : current.start;
    start.max = total > 0 ? round(active.locked ? total - active.length : Math.max(0, total - MIN_SELECTION)) : "";
    length.value = active.locked ? round(active.length) : current.length;
    length.disabled = active.locked;
    size.value = current.longestSide;
    unwired.value = current.whenUnwired;
    short.value = current.whenShort;
    toggle.textContent = current.enabled ? "On" : "Off";
    toggle.setAttribute("aria-pressed", String(current.enabled));
    toggle.disabled = !current.file;
    play.disabled = !total;
    play.textContent = preview.paused ? "▶" : "■";
    selection.style.left = ratio(active.start);
    selection.style.width = ratio(active.length);
    head.style.left = ratio(preview.currentTime || 0);
    from.textContent = fmtTime(0);
    range.textContent = fmtTime(active.start) + " – " + fmtTime(active.end);
    to.textContent = fmtTime(total);
    status.textContent = !current.file ? "Choose a video" : !current.enabled ? "Video reference is off"
      : active.locked ? "Length from Duration · drag to place"
        : active.length > 0 ? round(active.length) + " s selected" : "Reading video…";
  }

  function set(patch, seek = false, notify = true) {
    node.properties ||= {};
    const next = { ...state(node), ...patch };
    if (duration() > 0 && displayedFile === next.file) {
      next.start = round(clipWindow(next, duration(), upstreamSeconds(node)).start);
    }
    node.properties.loadVideoState = next;
    render();
    if (seek && duration() > 0) preview.currentTime = window().start;
    if (notify) notifyGraphChanged();
  }

  function choose(name) {
    set({ file: name, enabled: true, start: 0, length: DEFAULTS.length, whenUnwired: "whole" });
  }

  async function togglePlay() {
    if (!preview.paused) { preview.pause(); return; }
    const active = window();
    if (!active.length) return;
    if (preview.currentTime < active.start || preview.currentTime >= active.end - 0.04) {
      preview.currentTime = active.start;
    }
    stopAt = active.end;
    try { await preview.play(); } catch { status.textContent = "Video preview could not play."; }
  }

  upload.addEventListener("change", async () => {
    const file = upload.files?.[0];
    if (!file) return;
    status.textContent = "Uploading…";
    try {
      choose(await uploadImage(file));
    } catch {
      status.textContent = "Video upload failed.";
    } finally {
      upload.value = "";
    }
  });
  preview.addEventListener("loadedmetadata", () => set({}, true, false));
  preview.addEventListener("timeupdate", () => {
    if (stopAt != null && preview.currentTime >= stopAt) preview.pause();
    if (duration() > 0) head.style.left = (100 * preview.currentTime / duration()) + "%";
  });
  preview.addEventListener("play", render);
  preview.addEventListener("pause", render);
  preview.addEventListener("error", () => {
    if (displayedFile) status.textContent = "Preview unavailable. Check the video format.";
  });

  function secondsAt(clientX) {
    const rect = timeline.getBoundingClientRect();
    return rect.width ? Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)) * duration() : 0;
  }
  timeline.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || drag || !duration()) return;
    event.preventDefault();
    event.stopPropagation();
    const active = window();
    const action = event.target === left ? "start" : event.target === right ? "end"
      : selection.contains(event.target) ? "move" : "seek";
    drag = { ...active, action, x: event.clientX, moved: false, id: event.pointerId };
    timeline.setPointerCapture(event.pointerId);
  });
  timeline.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId || drag.action === "seek") return;
    if (!drag.moved && Math.abs(event.clientX - drag.x) < 3) return;
    drag.moved = true;
    preview.pause();
    const total = duration();
    const time = secondsAt(event.clientX);
    if (drag.locked || drag.action === "move") {
      const offset = secondsAt(drag.x) - drag.start;
      const desired = drag.action === "end" ? time - drag.length : drag.action === "start" ? time : time - offset;
      set({ start: Math.max(0, Math.min(total - drag.length, desired)),
        length: round(drag.length), whenUnwired: "length" }, true, false);
    } else if (drag.action === "start") {
      const startAt = Math.max(0, drag.end - LIMIT, Math.min(drag.end - MIN_SELECTION, time));
      set({ start: startAt, length: round(drag.end - startAt), whenUnwired: "length" }, true, false);
    } else {
      const selected = Math.min(total - drag.start, LIMIT, Math.max(MIN_SELECTION, time - drag.start));
      set({ length: round(selected), whenUnwired: "length" }, false, false);
      preview.currentTime = drag.start + selected;
    }
  });
  function finish(event) {
    if (!drag || drag.id !== event.pointerId) return;
    if (drag.moved) notifyGraphChanged();
    else if (event.type === "pointerup") preview.currentTime = secondsAt(event.clientX);
    drag = null;
  }
  for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
    timeline.addEventListener(event, finish);
  }
  let lastDuration = upstreamSeconds(node);
  const timer = setInterval(() => {
    const current = upstreamSeconds(node);
    if (current === lastDuration) return;
    lastDuration = current;
    set({}, false, false);
  }, 400);
  render();
  return {
    root, render,
    report(info) {
      status.textContent = info.reference_length.toFixed(2) + " s · " + info.frames + " H3 frames";
    },
    destroy() {
      clearInterval(timer);
      preview.pause();
      preview.removeAttribute("src");
      preview.load();
    },
  };
}

app.registerExtension({
  name: "ArtThreads.LoadVideo",
  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== CLASS) return;
    injectCSS();
    const prototype = nodeType.prototype;
    const { onNodeCreated, onConfigure, onConnectionsChange, onExecuted, onRemoved } = prototype;
    prototype.onNodeCreated = function (...args) {
      const result = onNodeCreated?.apply(this, args);
      const face = buildFace(this);
      this._atLoadVideo = face;
      const widget = this.addDOMWidget(HIDDEN_INPUT + "_ui", "artthreads_load_video", face.root, {
        serialize: false,
        getMinHeight: () => 315,
      });
      widget.serialize = false;
      applyAdaptiveCanvasOnly(widget);
      installCanvasZoomPassthrough(face.root);
      installNodeAccent(this, face.root);
      this.setSize?.([420, 370]);
      return result;
    };
    prototype.onConfigure = function (...args) {
      const result = onConfigure?.apply(this, args);
      this._atLoadVideo?.render();
      return result;
    };
    prototype.onConnectionsChange = function (...args) {
      const result = onConnectionsChange?.apply(this, args);
      this._atLoadVideo?.render();
      return result;
    };
    prototype.onExecuted = function (...args) {
      const result = onExecuted?.apply(this, args);
      const info = args[0]?.artthreads_load_video?.[0];
      if (info) this._atLoadVideo?.report(info);
      return result;
    };
    prototype.onRemoved = function (...args) {
      this._atLoadVideo?.destroy();
      return onRemoved?.apply(this, args);
    };
  },
});

