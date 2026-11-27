import { app } from "/scripts/app.js";
import { artApiUrl } from "../shared/api_url.mjs";
import { notifyGraphChanged } from "../shared/graph_changed.mjs";
import { installCanvasZoomPassthrough } from "../shared/index.mjs";
import { imageFileUrl, uploadImage } from "../multi_reference/api.mjs";
import { buildFace as buildImages, renderFace as renderImages } from "../multi_reference/ui.mjs?v=video-input-2";
import { readState as readAudio } from "../load_audio/core.mjs";
import { listAudioFiles, uploadAudio } from "../load_audio/api.mjs";
import { buildFace as buildAudio, renderFace as renderAudio, destroyFace as destroyAudio, selectFile as selectAudio } from "../load_audio/ui.mjs?v=video-input-2";
import { openLoadAudioPanel, closeLoadAudioPanelFor } from "../load_audio/settings.mjs";
import { buildFace as buildPrompt, renderFace as renderPrompt, destroyFace as destroyPrompt } from "../prompt_mentions/ui.mjs?v=video-input-2";
import { discoverAssets } from "../prompt_mentions/discover.mjs?v=video-input-2";
import { readState as readDuration, writeState as writeDuration } from "../duration/core.mjs";
import { renderFace as renderDuration } from "../duration/ui.mjs";
import { buildFace as buildSize } from "../longest_side/ui.mjs";
import { openLongestSidePanel, closeLongestSidePanelFor } from "../longest_side/settings.mjs";

const panels = new WeakSet();

function element(tag, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function section(parent, title) {
  const body = element("section");
  body.append(element("h4", title));
  parent.append(body);
  return body;
}

function button(label, action) {
  const el = element("button", label);
  el.type = "button";
  el.addEventListener("click", action);
  return el;
}

function widget(node, name) {
  const match = node?.widgets?.find((item) => item.name === name);
  if (!match) throw new Error(`Video Input requires widget ${name} on ${node?.type}`);
  return match;
}

function setWidget(node, target, value) {
  target.value = value;
  target.callback?.(value, app.canvas, node);
  notifyGraphChanged();
}

function numberField(parent, label, value, options, apply) {
  const field = element("label", label);
  const input = element("input");
  input.type = "number";
  Object.assign(input, options);
  input.value = value;
  input.addEventListener("change", () => {
    if ((!input.value && !input.required) || input.validity.valid && Number.isFinite(input.valueAsNumber)) {
      apply(input.value ? input.valueAsNumber : null);
    }
    input.reportValidity();
  });
  field.append(input);
  parent.append(field);
  return input;
}

// Each face owns its DOM and transient UI state. Its values live on the
// existing inner node, which remains editable when the subgraph is opened.
function faceBinding(inner, host, changed) {
  return {
    id: host.id,
    comfyClass: inner.comfyClass || inner.type,
    inputs: inner.inputs,
    get graph() { return inner.graph; },
    get pos() { return host.pos; },
    get size() { return host.size; },
    get properties() { return inner.properties; },
    set properties(value) { inner.properties = value; },
    setDirtyCanvas() {
      host.setDirtyCanvas?.(true, true);
      changed();
    },
  };
}

function videoSection(parent, loader, slice, dispose, videoSettings) {
  const root = element("div");
  root.className = "at-video-picker";
  const add = button("Add reference video", () => {
    actions.hidden = !actions.hidden;
    files.hidden = true;
    report("");
  });
  const details = section(root, "Reference video · ControlNet");
  const fileWidget = widget(loader, "file");
  const startWidget = widget(slice, "start_time");
  const durationWidget = widget(slice, "duration");
  const preview = element("video");
  preview.controls = true;
  preview.preload = "metadata";
  const filename = element("div");
  const status = element("output");
  status.setAttribute("aria-live", "polite");
  const files = element("select");
  files.hidden = true;
  files.setAttribute("aria-label", "Input folder videos");
  const upload = element("input");
  upload.type = "file";
  upload.accept = "video/*,.mkv";
  upload.hidden = true;
  const actions = element("div");
  actions.className = "at-video-actions";

  const range = element("div");
  range.className = "at-video-row";
  const start = numberField(range, "Start (s)", startWidget.value, { min: 0, step: "any", required: true }, () => updateRange());
  const end = numberField(range, "End (s)", durationWidget.value ? startWidget.value + durationWidget.value : "",
    { min: 0, step: "any", placeholder: "End of file" }, () => updateRange());

  function report(message) {
    status.textContent = message;
  }

  function updateRange(commit = true) {
    const from = start.valueAsNumber;
    const length = Number.isFinite(preview.duration) ? preview.duration : null;
    const to = end.value ? end.valueAsNumber : length;
    const seconds = to == null ? null : to - from;
    let error = "";
    if (!Number.isFinite(from) || (to != null && (!Number.isFinite(to) || to <= from || length != null && to > length + 0.001))) {
      error = "Choose an end after the start and within the video.";
    } else if (seconds != null && (Math.round(seconds * 24) < 5 || seconds > 15)) {
      error = "Choose a range from 5 frames at 24 FPS to 15 seconds.";
    }
    if (error) {
      report(commit ? `${error} The last saved range is still active.` : error);
      return;
    }
    if (commit) {
      setWidget(slice, startWidget, from);
      setWidget(slice, durationWidget, end.value ? seconds : 0);
    }
    if (length != null) preview.currentTime = from;
    report(seconds == null ? "Duration uses the selected range." : `Duration ${(Math.round(seconds * 24) / 24).toFixed(2)} s · 24 FPS`);
  }

  function showFile() {
    const name = typeof fileWidget.value === "string" ? fileWidget.value : "";
    filename.textContent = name;
    add.hidden = !!name;
    actions.hidden = !name;
    clear.hidden = !name;
    details.hidden = !name;
    videoSettings.hidden = !name;
    preview.hidden = !name;
    if (name) preview.src = imageFileUrl(name);
    else {
      preview.removeAttribute("src");
      preview.load();
    }
    report("");
  }

  function selectFile(name) {
    setWidget(loader, fileWidget, name);
    start.value = 0;
    end.value = "";
    setWidget(slice, startWidget, 0);
    setWidget(slice, durationWidget, 0);
    showFile();
  }

  preview.addEventListener("loadedmetadata", () => updateRange(false));
  preview.addEventListener("error", () => report("Preview unavailable. Check that the file exists and can be played in your browser."));
  files.addEventListener("change", () => {
    if (files.value) selectFile(files.value);
    files.hidden = true;
  });
  upload.addEventListener("change", async () => {
    const file = upload.files?.[0];
    if (!file) return;
    report("Uploading…");
    try {
      selectFile(await uploadImage(file));
    } catch {
      report("Video upload failed.");
    } finally {
      upload.value = "";
    }
  });
  const clear = button("Clear", () => selectFile(""));
  actions.append(button("Upload", () => upload.click()), button("Input Folder", async () => {
    try {
      const response = await fetch(artApiUrl("/artthreads/api/video_input/list"), { cache: "no-store" });
      if (!response.ok) throw new Error("Video list unavailable");
      const data = await response.json();
      if (data.error) throw new Error("Video list unavailable");
      files.replaceChildren(new Option("Choose a video…", ""), ...data.files.map((name) => new Option(name, name)));
      files.hidden = false;
      files.focus();
    } catch {
      report("Could not list input videos.");
    }
  }), clear);
  details.append(filename, preview, range);
  root.prepend(add, actions, upload, files);
  root.append(status);
  parent.append(root);
  showFile();
  dispose.push(() => { preview.pause(); preview.removeAttribute("src"); preview.load(); });
}

function audioPicker(parent, slots) {
  if (!slots.length) return () => {};
  const root = element("div");
  root.className = "at-video-picker";
  const add = button("Add audio", () => {
    actions.hidden = !actions.hidden;
    files.hidden = true;
    status.textContent = "";
  });
  const actions = element("div");
  actions.className = "at-video-actions";
  actions.hidden = true;
  const target = element("select");
  target.setAttribute("aria-label", "Audio role");
  const files = element("select");
  files.setAttribute("aria-label", "Input folder audio");
  files.hidden = true;
  const upload = element("input");
  upload.type = "file";
  upload.accept = "audio/*,.wav,.mp3,.flac,.ogg,.opus,.m4a,.aac,.aiff";
  upload.hidden = true;
  const status = element("output");
  status.setAttribute("aria-live", "polite");
  const selectedSlot = () => slots[Number(target.value)];

  function refresh() {
    const previous = target.value;
    const options = slots.flatMap((slot, i) => slot.hasFile() ? [] : [new Option(slot.label, i)]);
    target.replaceChildren(...options);
    if (options.some((option) => option.value === previous)) target.value = previous;
    add.hidden = !options.length;
    root.hidden = !options.length;
    if (!options.length) actions.hidden = true;
  }

  function select(slot, name) {
    if (!slot || slot.hasFile()) return;
    slot.select(name);
    actions.hidden = true;
    files.hidden = true;
    status.textContent = "";
  }

  files.addEventListener("change", () => {
    if (files.value) select(selectedSlot(), files.value);
  });
  upload.addEventListener("change", async () => {
    const slot = selectedSlot();
    const file = upload.files?.[0];
    if (!slot || !file) return;
    status.textContent = "Uploading…";
    try {
      select(slot, await uploadAudio(file));
    } catch {
      status.textContent = "Audio upload failed.";
    } finally {
      upload.value = "";
    }
  });
  actions.append(target, button("Upload", () => upload.click()), button("Input Folder", async () => {
    const { files: names, error } = await listAudioFiles();
    if (error) {
      status.textContent = "Could not list input audio.";
      return;
    }
    files.replaceChildren(new Option("Choose audio…", ""), ...names.map((name) => new Option(name, name)));
    files.hidden = actions.hidden;
    if (!files.hidden) files.focus();
  }));
  root.append(add, actions, upload, files, status);
  parent.append(root);
  refresh();
  return refresh;
}

function attachPanel(host) {
  const profile = host.properties?.artThreadsVideoInput;
  const graph = host.subgraph;
  if (!profile || !graph || panels.has(host)) return;
  const get = (id) => graph.getNodeById(id);
  const root = element("div");
  root.className = "at-video-input";
  const dispose = [];
  const prompt = get(profile.prompt);
  const multi = get(profile.images);
  const promptFace = faceBinding(prompt, host, notifyGraphChanged);
  const actualPrompt = widget(prompt, "prompt");
  promptFace.widgets = [{ name: "prompt", get value() { return actualPrompt.value; },
    set value(value) { actualPrompt.value = value; } }];
  const switchNode = profile.sourceAudioSwitch ? get(profile.sourceAudioSwitch) : null;
  const sourceSwitch = switchNode ? widget(switchNode, "switch") : null;
  promptFace._atPmDiscoverAssets = () => {
    const { assets } = discoverAssets(prompt);
    if (!sourceSwitch) return { assets: assets.filter((asset) => asset.file) };
    const source = get(profile.audio[0].id);
    const file = sourceSwitch.value ? readAudio(source).file : "";
    return {
      assets: assets.flatMap((asset) => {
        if (asset.kind === "Source" || asset.kind === "Audio" && asset.ordinal === 1) {
          return file ? [{ ...asset, file, title: file }] : [];
        }
        return asset.file ? [asset] : [];
      }),
    };
  };
  function changed() {
    renderPrompt(promptFace);
    notifyGraphChanged();
  }

  const videoSettings = element("div");
  if (profile.video) videoSection(root, get(profile.video.loader), get(profile.video.slice), dispose, videoSettings);
  const describe = section(root, "Describe video");
  const images = faceBinding(multi, host, changed);
  describe.append(buildImages(images));
  renderImages(images);
  let sourceToggle;
  if (sourceSwitch) {
    const label = element("label", "Use separate audio");
    const input = element("input");
    input.type = "checkbox";
    input.checked = sourceSwitch.value;
    input.addEventListener("change", () => {
      setWidget(switchNode, sourceSwitch, input.checked);
      changed();
    });
    label.prepend(input);
    label.className = "at-video-toggle";
    describe.append(label);
    sourceToggle = label;
  }
  const audioSlots = [];
  let refreshAudioPicker = () => {};
  for (const entry of profile.audio) {
    const audio = get(entry.id);
    const face = faceBinding(audio, host, changed);
    const audioRow = element("div");
    audioRow.className = "at-video-audio";
    const heading = element("div", entry.label);
    const hasFile = () => !!readAudio(audio).file;
    function syncVisibility() {
      audioRow.hidden = !hasFile();
      if (sourceToggle && entry === profile.audio[0]) sourceToggle.hidden = !hasFile();
    }
    function fileChanged() {
      if (entry.optional) audio.mode = hasFile() ? 0 : 4;
      syncVisibility();
      refreshAudioPicker();
      changed();
    }
    const ui = buildAudio(face, () => openLoadAudioPanel(face, () => {
      renderAudio(face);
      fileChanged();
    }), fileChanged);
    function select(name) {
      selectAudio(face, name);
      renderAudio(face);
      fileChanged();
    }
    heading.append(button("Clear", () => select("")));
    audioRow.append(heading, ui);
    describe.append(audioRow);
    renderAudio(face);
    syncVisibility();
    audioSlots.push({ label: entry.label, hasFile, select });
    dispose.push(() => { closeLoadAudioPanelFor(face); destroyAudio(face); });
  }
  refreshAudioPicker = audioPicker(describe, audioSlots);
  describe.append(buildPrompt(promptFace));
  dispose.push(() => destroyPrompt(promptFace));
  if (profile.negative) {
    const negative = get(profile.negative);
    const target = widget(negative, "text");
    const label = element("label", "Negative prompt");
    const textarea = element("textarea");
    textarea.value = target.value;
    textarea.addEventListener("input", () => setWidget(negative, target, textarea.value));
    label.append(textarea);
    describe.append(label);
  }

  const settings = section(root, "Video settings");
  const row = element("div");
  row.className = "at-video-row";
  settings.append(row);
  const sampler = get(profile.sampler);
  const steps = widget(sampler, "steps");
  numberField(row, "Steps", steps.value, { min: steps.options?.min ?? 1, max: steps.options?.max ?? 10000, step: 1, required: true },
    (value) => setWidget(sampler, steps, value));
  if (profile.duration) {
    const duration = get(profile.duration);
    numberField(row, "Duration (s)", readDuration(duration).seconds, { min: 0.01, step: "any", required: true }, (seconds) => {
      writeDuration(duration, { seconds });
      renderDuration(duration);
      notifyGraphChanged();
    });
  }
  row.append(element("span", `FPS ${widget(get(profile.createVideo), "fps").value}`));
  if (profile.video) {
    const video = get(profile.video.prepare);
    const longest = widget(video, "longest_side");
    numberField(videoSettings, "Generation long side (px)", longest.value,
      { min: longest.options?.min ?? 256, max: longest.options?.max ?? 1344, step: 32, required: true },
      (value) => setWidget(video, longest, value));
    videoSettings.append(element("div", "Generation aspect ratio follows the video."));
    settings.append(videoSettings);
  }
  for (const entry of profile.sizes) {
    const face = faceBinding(get(entry.id), host, changed);
    const size = buildSize(face, { onGear: () => openLongestSidePanel(face, () => {
      size.refresh();
      changed();
    }) });
    settings.append(element("div", entry.label), size.root);
    dispose.push(() => closeLongestSidePanelFor(face));
  }
  const dom = host.addDOMWidget("artthreads_video_input", "artthreads_video_input", root, {
    serialize: false,
    canvasOnly: false,
    hideOnZoom: false,
    getMinHeight: () => 380,
  });
  dom.serialize = false;
  installCanvasZoomPassthrough(root);
  const onRemoved = host.onRemoved;
  host.onRemoved = function (...args) {
    for (const cleanup of dispose) cleanup();
    panels.delete(host);
    return onRemoved?.apply(this, args);
  };
  panels.add(host);
}

function mount(node) {
  try {
    attachPanel(node);
  } catch (error) {
    console.error("[ArtThreads Video Input] Could not build the workflow panel", error);
  }
}

app.registerExtension({
  name: "ArtThreads.VideoInput",
  async setup() {
    const css = element("link");
    css.rel = "stylesheet";
    css.href = new URL("./style.css", import.meta.url).href;
    document.head.append(css);
  },
  nodeCreated(node) {
    queueMicrotask(() => mount(node));
  },
  afterConfigureGraph() {
    const graph = app.rootGraph || app.graph;
    for (const node of graph?._nodes || graph?.nodes || []) mount(node);
  },
});
