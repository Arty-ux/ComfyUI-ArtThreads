import { ACC, accentOf } from "../shared/node_settings.mjs";
import { audioFileUrl } from "../load_audio/api.mjs";
import { loadPeaks, makePlayer } from "../load_audio/waveform.mjs";
import { createPreviewControl } from "./preview.mjs?v=playhead-1";
import {
  DEFAULT_DURATION,
  formatTime,
  readState,
  sceneDuration,
  timelineInputs,
  writeState,
} from "./core.mjs";

const ROOT = "at-audio-timeline";
const CSS_ID = "at-audio-timeline-css";
const _mediaCache = new Map();

function injectCSS() {
  document.getElementById(CSS_ID)?.remove();
  const style = document.createElement("style");
  style.id = CSS_ID;
  style.textContent = `
  .${ROOT}{box-sizing:border-box;width:100%;height:100%;min-height:180px;padding:8px;
    display:flex;flex-direction:column;gap:7px;color:#ddd;font:12px 'Segoe UI',sans-serif;
    background:#17191d;border:1px solid #3b414a;border-radius:8px;overflow:hidden}
  .${ROOT} .top,.${ROOT} .ruler,.${ROOT} .track{display:flex;align-items:center;gap:7px}
  .${ROOT} .top{flex:none}
  .${ROOT} .add,.${ROOT} .remove{border:1px solid #444;border-radius:5px;color:#ddd;
    background:#22262c;padding:5px 9px;cursor:pointer;font:inherit}
  .${ROOT} .add:hover,.${ROOT} .remove:hover{border-color:${ACC};color:#fff}
  .${ROOT} .preview-status{color:#bbb;font-size:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .${ROOT} .duration{white-space:nowrap;margin-left:auto;color:${ACC};font-variant-numeric:tabular-nums}
  .${ROOT} .timeline-body{position:relative;display:flex;flex:1;min-height:0;flex-direction:column;gap:7px}
  .${ROOT} .ruler{height:19px;flex:none;margin-inline:6px;overflow:hidden;scrollbar-gutter:stable;
    color:#858b95;font-size:10px}
  .${ROOT} .playhead{position:absolute;top:0;bottom:0;left:0;width:2px;z-index:1;
    background:#fff;box-shadow:0 0 3px #000;pointer-events:none}
  .${ROOT} .ruler-label{width:210px;flex:none}
  .${ROOT} .scale{position:relative;flex:1;height:100%;border-bottom:1px solid #343a43}
  .${ROOT} .tick{position:absolute;bottom:0;height:7px;border-left:1px solid #505761}
  .${ROOT} .tick span{position:absolute;left:3px;bottom:7px;white-space:nowrap}
  .${ROOT} .tick.end span{left:auto;right:3px}
  .${ROOT} .tracks{display:flex;flex:1;min-height:0;flex-direction:column;gap:5px;overflow:auto;scrollbar-gutter:stable}
  .${ROOT} .track{min-height:45px;padding:4px 5px;background:#1d2127;border:1px solid #303740;
    border-radius:5px}
  .${ROOT} .track-meta{width:210px;min-width:210px;display:flex;flex-direction:column;gap:3px}
  .${ROOT} .track-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#cfd3da}
  .${ROOT} .track-source{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:#858b95;font-size:10px}
  .${ROOT} .track-controls{display:flex;gap:4px;align-items:center}
  .${ROOT} select{max-width:86px;background:#22262c;border:1px solid #404650;border-radius:4px;
    color:#ccc;padding:3px;font:10px 'Segoe UI',sans-serif}
  .${ROOT} .remove{padding:1px 6px;color:#999}
  .${ROOT} .lane{position:relative;flex:1;height:35px;min-width:40px;
    background:repeating-linear-gradient(90deg,transparent 0,transparent calc(10% - 1px),
    rgba(255,255,255,.035) calc(10% - 1px),rgba(255,255,255,.035) 10%);border-radius:3px}
  .${ROOT} .clip{position:absolute;top:3px;height:29px;min-width:16px;box-sizing:border-box;
    display:flex;align-items:center;overflow:hidden;padding:0 7px;background:var(--at-acc,${ACC});
    border:1px solid rgba(255,255,255,.55);border-radius:5px;color:#fff;white-space:nowrap;
    text-overflow:ellipsis;cursor:grab;touch-action:none;user-select:none}
  .${ROOT} .clip:active{cursor:grabbing}
  .${ROOT} .clip.unknown{background:#61516d;border-style:dashed}
  .${ROOT} .empty{color:#777;font-size:11px}
  .${ROOT} .footer{min-height:15px;flex:none;color:#858b95;font-size:10px}
  .${ROOT} .footer.warn{color:#edb65f}
  .${ROOT} .footer.error{color:#ff7373}
  `;
  document.head.appendChild(style);
}

function graphLink(node, input) {
  if (input?.link == null || !node?.graph) return null;
  let link = node.graph.links?.[input.link];
  if (!link && typeof node.graph.links?.get === "function") link = node.graph.links.get(input.link);
  return link || null;
}

function upstreamNode(node, input) {
  const link = graphLink(node, input);
  return link ? node.graph?.getNodeById?.(link.origin_id) || null : null;
}

function sourceFile(upstream) {
  const state = upstream?.properties?.loadAudioState;
  if (state?.file) return { file: state.file, state };
  const values = upstream?.widgets_values;
  const file = upstream?.widgets?.find((widget) => widget.name === "audio")?.value
    || (Array.isArray(values) ? values.find((value) => typeof value === "string" && /\.(wav|mp3|flac|ogg|opus|m4a|aac|wma|aiff?)$/i.test(value)) : "");
  return file ? { file, state: null } : null;
}

function previewRequest(node) {
  const duration = sceneDuration(node);
  if (!duration) throw new Error("Connect Duration ArtThreads to preview the timeline.");
  const saved = readState(node).tracks;
  const tracks = {};
  const sources = {};
  for (const input of timelineInputs(node)) {
    if (input.link == null) continue;
    const upstream = upstreamNode(node, input);
    const name = input.label || input.name;
    const type = upstream?.comfyClass || upstream?.type;
    if (!upstream || upstream.mode === 2 || upstream.mode === 4) {
      throw new Error(`${name} has no active audio source.`);
    }
    if (type === "ArtThreadsLoadAudio") {
      if (upstream.inputs?.some((socket) => socket.name === "seconds" && socket.link != null)) {
        throw new Error(`Disconnect the seconds input of the Load Audio node for ${name}.`);
      }
      sources[input.name] = upstream.properties?.loadAudioState;
    } else if (type === "LoadAudio" && !upstream.inputs?.some((socket) => socket.name === "audio" && socket.link != null)) {
      sources[input.name] = { file: sourceFile(upstream)?.file, whenUnwired: "whole" };
    } else {
      throw new Error(`Connect ${name} to Load Audio or Load Audio ArtThreads to preview it.`);
    }
    if (!sources[input.name]?.file) throw new Error(`Choose an audio file for ${name}.`);
    tracks[input.name] = saved[input.name] || { start: 0, kind: "dialogue", reference: 0 };
  }
  if (!Object.keys(sources).length) throw new Error("Connect a Load Audio output to preview the timeline.");
  return { duration, state: { tracks }, sources };
}

function sourceSignature(node, duration = sceneDuration(node), withMetadata = true) {
  const tracks = timelineInputs(node).map((input) => {
    const upstream = upstreamNode(node, input);
    const source = sourceFile(upstream);
    const state = source?.state;
    return [
      input.name,
      input.link,
      graphLink(node, input)?.origin_id ?? null,
      upstream?.mode ?? null,
      upstream?.inputs?.find((socket) => socket.name === "audio" || socket.name === "seconds")?.link ?? null,
      source?.file ?? "",
      state?.start ?? null,
      state?.length ?? null,
      state?.whenUnwired ?? null,
      state?.whenShort ?? null,
      upstream?._atLaToken ?? null,
      ...(withMetadata ? [upstream?._atLaPeaks?.duration, upstream?._atLaDur] : []),
    ];
  });
  return JSON.stringify([duration, tracks]);
}

function probeMediaDuration(name) {
  return new Promise((resolve) => {
    const player = makePlayer(audioFileUrl(name));
    player.preload = "metadata";
    let settled = false;
    let timeout = null;
    const finish = (duration) => {
      if (settled) return;
      settled = true;
      if (timeout !== null) clearTimeout(timeout);
      player.removeEventListener("loadedmetadata", onLoaded);
      player.removeEventListener("error", onError);
      player.removeAttribute("src");
      player.load();
      resolve({ duration, error: !(Number.isFinite(duration) && duration > 0) });
    };
    const onLoaded = () => finish(player.duration);
    const onError = () => finish(0);
    player.addEventListener("loadedmetadata", onLoaded);
    player.addEventListener("error", onError);
    timeout = setTimeout(() => finish(0), 10000);
    player.load();
  });
}

function mediaDuration(name, upstream) {
  if (!name) return Promise.resolve({ duration: 0, error: false });
  const cached = upstream?._atLaPeaks;
  if (cached?.file === name && Number(cached.duration) > 0) {
    return Promise.resolve({ duration: Number(cached.duration), error: false });
  }
  const token = upstream?._atLaToken ?? 0;
  const cachedEntry = _mediaCache.get(name);
  if (!cachedEntry || cachedEntry.token !== token) {
    const promise = loadPeaks(name, audioFileUrl(name), 120).then(async (result) => {
      if (result.duration > 0) return { duration: result.duration, error: false };
      return probeMediaDuration(name);
    });
    _mediaCache.set(name, { token, promise });
  }
  return _mediaCache.get(name).promise;
}

async function clipInfo(node, input) {
  const upstream = upstreamNode(node, input);
  if (!upstream) return { connected: false, name: "Connect a Load Audio output", duration: 0 };
  const source = sourceFile(upstream);
  if (!source) {
    const known = Number(upstream._atAudioDuration);
    return {
      connected: true,
      name: upstream.title || `Audio ${input.name.slice(6)}`,
      duration: Number.isFinite(known) ? Math.max(0, known) : 0,
    };
  }

  const media = await mediaDuration(source.file, upstream);
  const fileDuration = media.duration || 0;
  const settings = source.state;
  if (!settings) {
    return {
      connected: true,
      name: source.file,
      duration: fileDuration,
      problem: media.error ? "Could not read this source file's duration in the browser." : "",
    };
  }

  const secondsInput = upstream.inputs?.find((item) => item?.name === "seconds");
  if (secondsInput?.link != null) {
    return {
      connected: true,
      name: source.file,
      duration: 0,
      problem: "Disconnect Duration from this Load Audio node's seconds input; the timeline sets clip placement.",
    };
  }

  const start = Math.max(0, Number(settings.start) || 0);
  const selected = settings.whenUnwired === "length"
    ? Math.max(0, Number(settings.length) || 0)
    : Math.max(0, fileDuration - start);
  return {
    connected: true,
    name: source.file,
    duration: selected,
    problem: media.error
      ? "Could not read this source file's duration in the browser."
      : selected <= 0
        ? "This Load Audio selection is empty; choose a valid start and length."
        : "",
  };
}

function makeSelect(current, options, onChange, label) {
  const select = document.createElement("select");
  select.title = label;
  for (const [value, text] of options) {
    const option = document.createElement("option");
    option.value = String(value);
    option.textContent = text;
    select.appendChild(option);
  }
  select.value = String(current);
  select.addEventListener("change", () => onChange(select.value));
  select.addEventListener("pointerdown", (event) => event.stopPropagation());
  return select;
}

function setTrackState(node, name, patch) {
  const current = readState(node).tracks[name] || { start: 0, kind: "dialogue", reference: 0 };
  if (Object.entries(patch).some(([key, value]) => current[key] !== value)) {
    node._atAudioTimelineStopPreview?.();
  }
  writeState(node, { tracks: { [name]: { ...current, ...patch } } });
  node.setDirtyCanvas?.(true, true);
  node.graph?.setDirtyCanvas?.(true, true);
}

function overlapsDialogue(entries) {
  const active = entries
    .filter((entry) => entry.kind === "dialogue" && entry.duration > 0)
    .map((entry) => ({ start: entry.start, end: entry.start + entry.duration, name: entry.input.name }))
    .sort((a, b) => a.start - b.start);
  for (let i = 1; i < active.length; i++) {
    if (active[i].start < active[i - 1].end - 0.001) return true;
  }
  return false;
}

export function buildFace(node, addTrack, removeTrack) {
  injectCSS();
  const root = document.createElement("div");
  root.className = ROOT;
  root.style.setProperty("--at-acc", accentOf(node));

  const top = document.createElement("div");
  top.className = "top";
  const add = document.createElement("button");
  add.type = "button";
  add.className = "add";
  add.textContent = "+ Add audio track";
  add.addEventListener("pointerdown", (event) => event.stopPropagation());
  add.addEventListener("click", addTrack);
  const durationLabel = document.createElement("span");
  durationLabel.className = "duration";
  const play = document.createElement("button");
  play.type = "button";
  play.className = "add";
  play.title = "Play the complete master mix (Audio 1)";
  play.textContent = "▶ Play Timeline";
  const previewStatus = document.createElement("span");
  previewStatus.className = "preview-status";
  previewStatus.setAttribute("role", "status");
  top.append(add, play, previewStatus, durationLabel);

  const ruler = document.createElement("div");
  ruler.className = "ruler";
  const rulerLabel = document.createElement("div");
  rulerLabel.className = "ruler-label";
  rulerLabel.textContent = "Input / role";
  const scale = document.createElement("div");
  scale.className = "scale";
  ruler.append(rulerLabel, scale);

  const tracks = document.createElement("div");
  tracks.className = "tracks";
  const footer = document.createElement("div");
  footer.className = "footer";
  const body = document.createElement("div");
  body.className = "timeline-body";
  const playhead = document.createElement("div");
  playhead.className = "playhead";
  playhead.hidden = true;
  playhead.setAttribute("aria-hidden", "true");
  body.append(ruler, tracks, playhead);
  root.append(top, body, footer);

  node._atAudioTimelineStopPreview = createPreviewControl(play, previewStatus, () => previewRequest(node), (progress) => {
    playhead.hidden = progress === null;
    if (progress === null) return;
    const x = scale.offsetLeft + progress * Math.max(0, scale.offsetWidth - playhead.offsetWidth);
    playhead.style.transform = `translateX(${x}px)`;
  });

  let renderToken = 0;
  let lastSignature = null;
  let lastPreviewSignature = null;
  async function render() {
    const token = ++renderToken;
    const duration = sceneDuration(node);
    lastSignature = sourceSignature(node, duration);
    const previewSignature = sourceSignature(node, duration, false);
    if (lastPreviewSignature !== null && previewSignature !== lastPreviewSignature) {
      node._atAudioTimelineStopPreview();
    }
    lastPreviewSignature = previewSignature;
    const sceneSeconds = duration || DEFAULT_DURATION;
    durationLabel.textContent = duration
      ? `${formatTime(duration)} scene`
      : "Connect 10. Duration";
    scale.replaceChildren();
    const tickStep = sceneSeconds > 10 ? 2 : 1;
    for (let seconds = 0; seconds <= sceneSeconds; seconds += tickStep) {
      const tick = document.createElement("div");
      tick.className = seconds === sceneSeconds ? "tick end" : "tick";
      tick.style.left = `${(seconds / sceneSeconds) * 100}%`;
      const label = document.createElement("span");
      label.textContent = formatTime(seconds);
      tick.appendChild(label);
      scale.appendChild(tick);
    }

    const state = readState(node);
    const inputs = timelineInputs(node);
    const entries = await Promise.all(inputs.map(async (input) => {
      const clip = await clipInfo(node, input);
      const saved = state.tracks[input.name] || { start: 0, kind: "dialogue", reference: 0 };
      return { input, ...clip, ...saved };
    }));
    if (token !== renderToken) return;

    tracks.replaceChildren();
    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = "track";
      const meta = document.createElement("div");
      meta.className = "track-meta";
      const name = document.createElement("div");
      name.className = "track-name";
      name.textContent = entry.connected ? `Track ${entry.input.name.slice(6)}` : `Track ${entry.input.name.slice(6)} · empty`;
      const sourceName = document.createElement("div");
      sourceName.className = "track-source";
      sourceName.textContent = entry.name;
      sourceName.title = entry.name;

      const controls = document.createElement("div");
      controls.className = "track-controls";
      const kind = makeSelect(entry.kind, [
        ["dialogue", "Speech"],
        ["background", "Bed"],
      ], (value) => setTrackState(node, entry.input.name, { kind: value }), "Speech clips cannot overlap; background audio may overlap.");
      const reference = makeSelect(entry.reference, [
        [0, "No ref"],
        [1, "Voice ref 1"],
        [2, "Voice ref 2"],
      ], (value) => setTrackState(node, entry.input.name, { reference: Number(value) }), "Select at most one clean voice-reference clip per speaker.");
      controls.append(kind, reference);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "remove";
      remove.textContent = "×";
      remove.title = "Remove this input track";
      remove.addEventListener("pointerdown", (event) => event.stopPropagation());
      remove.addEventListener("click", (event) => {
        event.stopPropagation();
        removeTrack(entry.input.name);
      });
      controls.appendChild(remove);
      meta.append(name, sourceName, controls);

      const lane = document.createElement("div");
      lane.className = "lane";
      if (entry.connected) {
        const clip = document.createElement("div");
        clip.className = "clip" + (entry.duration > 0 ? "" : " unknown");
        clip.textContent = entry.name;
        clip.title = entry.duration > 0
          ? `${entry.name} · ${formatTime(entry.start)} · ${formatTime(entry.duration)}`
          : `${entry.name} · duration unavailable`;
        const widthPct = entry.duration > 0
          ? Math.min(100, (entry.duration / sceneSeconds) * 100)
          : 12;
        const maxStart = Math.max(0, sceneSeconds - (entry.duration || 0));
        clip.style.width = `${widthPct}%`;
        clip.style.left = `${(Math.min(entry.start, maxStart) / sceneSeconds) * 100}%`;
        clip.addEventListener("pointerdown", (event) => {
          if (event.button !== 0 || !entry.duration) return;
          event.preventDefault();
          event.stopPropagation();
          const x0 = event.clientX;
          const start0 = entry.start;
          const laneWidth = lane.getBoundingClientRect().width;
          try { clip.setPointerCapture(event.pointerId); } catch (_error) {}
          const move = (pointer) => {
            const delta = ((pointer.clientX - x0) / Math.max(1, laneWidth)) * sceneSeconds;
            const moved = Math.max(0, Math.min(maxStart, Math.round((start0 + delta) * 10) / 10));
            clip.style.left = `${(moved / sceneSeconds) * 100}%`;
            clip.title = `${entry.name} · ${formatTime(moved)} · ${formatTime(entry.duration)}`;
            setTrackState(node, entry.input.name, { start: moved });
            entry.start = moved;
            updateFooter(entries, duration, footer);
          };
          const stop = () => {
            clip.removeEventListener("pointermove", move);
            clip.removeEventListener("pointerup", stop);
            clip.removeEventListener("pointercancel", stop);
            node.setDirtyCanvas?.(true, true);
          };
          clip.addEventListener("pointermove", move);
          clip.addEventListener("pointerup", stop, { once: true });
          clip.addEventListener("pointercancel", stop, { once: true });
        });
        lane.appendChild(clip);
      } else {
        const empty = document.createElement("div");
        empty.className = "empty";
        empty.textContent = "Connect an ArtThreads Load Audio output to this input";
        lane.appendChild(empty);
      }
      row.append(meta, lane);
      tracks.appendChild(row);
    }
    updateFooter(entries, duration, footer);
    if (!duration) {
      footer.textContent = "Connect 10. Duration.seconds; the timeline boundary follows that value.";
      footer.className = "footer warn";
    } else if (!entries.some((entry) => entry.connected)) {
      footer.textContent = "Add tracks, then connect Load Audio outputs to their sockets.";
      footer.className = "footer warn";
    }
  }

  node._atAudioTimelineRender = render;
  render();
  node._atAudioTimelineWatch = setInterval(() => {
    const signature = sourceSignature(node);
    if (signature === lastSignature) return;
    render();
  }, 250);
  return root;
}

function updateFooter(entries, duration, footer) {
  if (!duration) return;
  const problem = entries.find((entry) => entry.problem);
  if (problem) {
    footer.textContent = problem.problem;
    footer.className = "footer error";
    return;
  }
  if (overlapsDialogue(entries)) {
    footer.textContent = "Dialogue clips overlap. Move one; the mixer rejects overlapping speech.";
    footer.className = "footer error";
    return;
  }
  const outside = entries.find((entry) => entry.connected && entry.duration > 0
    && entry.start + entry.duration > duration + 0.001);
  if (outside) {
    footer.textContent = `${outside.name} extends past the scene end. Move it earlier or increase Duration.`;
    footer.className = "footer error";
    return;
  }
  footer.textContent = "Master output is Audio 1; the two voice-reference outputs are Audio 2 and Audio 3.";
  footer.className = "footer";
}

export function renderFace(node) {
  node?._atAudioTimelineRender?.();
}

export function destroyFace(node) {
  if (!node) return;
  if (node._atAudioTimelineWatch) {
    clearInterval(node._atAudioTimelineWatch);
    node._atAudioTimelineWatch = null;
  }
  node._atAudioTimelineStopPreview?.();
  node._atAudioTimelineStopPreview = null;
  node._atAudioTimelineRender = null;
}
