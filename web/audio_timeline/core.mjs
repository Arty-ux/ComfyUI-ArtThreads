export const CLASS = "ArtThreadsAudioTimeline";
export const HIDDEN_INPUT = "AudioTimelineState";
export const STATE_PROP = "audioTimelineState";
export const DEFAULT_DURATION = 10;

const INPUT_NAME = /^audio_\d+$/;

export function readState(node) {
  const raw = node?.properties?.[STATE_PROP];
  const source = raw?.tracks && typeof raw.tracks === "object" ? raw.tracks : {};
  const tracks = {};
  for (const [name, value] of Object.entries(source)) {
    if (!INPUT_NAME.test(name) || !value || typeof value !== "object") continue;
    const start = Number(value.start);
    const reference = Number(value.reference);
    tracks[name] = {
      start: Number.isFinite(start) ? Math.max(0, Math.min(15, start)) : 0,
      kind: value.kind === "background" ? "background" : "dialogue",
      reference: [0, 1, 2].includes(reference) ? reference : 0,
    };
  }
  return { tracks };
}

export function writeState(node, patch) {
  if (!node) return { tracks: {} };
  const current = readState(node);
  const tracks = { ...current.tracks };
  if (patch?.tracks && typeof patch.tracks === "object") {
    for (const [name, value] of Object.entries(patch.tracks)) {
      if (value === null) delete tracks[name];
      else if (INPUT_NAME.test(name) && value && typeof value === "object") {
        const start = Number(value.start);
        const reference = Number(value.reference);
        tracks[name] = {
          start: Number.isFinite(start) ? Math.max(0, Math.min(15, start)) : 0,
          kind: value.kind === "background" ? "background" : "dialogue",
          reference: [0, 1, 2].includes(reference) ? reference : 0,
        };
      }
    }
  }
  const next = { tracks };
  node.properties = node.properties || {};
  node.properties[STATE_PROP] = next;
  return next;
}

export function injectedState(node) {
  return readState(node);
}

export function inputIndex(name) {
  const match = INPUT_NAME.exec(name || "");
  return match ? Number(match[0].slice(6)) : Number.POSITIVE_INFINITY;
}

export function timelineInputs(node) {
  return (node?.inputs || [])
    .filter((input) => INPUT_NAME.test(input?.name || ""))
    .sort((a, b) => inputIndex(a.name) - inputIndex(b.name));
}

export function sceneDuration(node) {
  const slot = node?.inputs?.find((input) => input?.name === "duration_seconds");
  if (!slot || slot.link == null || !node.graph) return null;
  let link = node.graph.links?.[slot.link];
  if (!link && typeof node.graph.links?.get === "function") link = node.graph.links.get(slot.link);
  const source = link ? node.graph.getNodeById?.(link.origin_id) : null;
  if (!source || source.mode === 2 || source.mode === 4) return null;
  const stateSeconds = Number(source.properties?.durationState?.seconds);
  if (Number.isFinite(stateSeconds) && stateSeconds > 0) return Math.min(15, stateSeconds);
  const liveSeconds = Number(source._atLiveSeconds);
  return Number.isFinite(liveSeconds) && liveSeconds > 0 ? Math.min(15, liveSeconds) : null;
}

export function formatTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(total / 60);
  const secs = total - mins * 60;
  return `${mins}:${secs.toFixed(1).padStart(4, "0")}`;
}
