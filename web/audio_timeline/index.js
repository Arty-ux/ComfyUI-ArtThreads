// Audio Timeline ArtThreads — dynamic AUDIO inputs and persistent timeline UI.

import { app } from "/scripts/app.js";
import {
  applyAdaptiveCanvasOnly,
  installCanvasZoomPassthrough,
  installResizeFloor,
} from "../shared/index.mjs";
import { registerPromptInjector } from "../shared/graph_prompt.mjs?v=video-input-2";
import { HIDDEN_INPUT, CLASS, injectedState, timelineInputs, writeState } from "./core.mjs";
import { buildFace, destroyFace, renderFace } from "./ui.mjs?v=dynamic-track-refresh-1";

const MIN_H = 205;
const DEFAULT_W = 620;
const DEFAULT_H = 290;

registerPromptInjector(CLASS, (node, entry) => {
  entry.inputs = entry.inputs || {};
  entry.inputs[HIDDEN_INPUT] = JSON.stringify(injectedState(node));
});

function nextInputName(node) {
  const numbers = timelineInputs(node)
    .map((input) => Number(input.name.slice(6)))
    .filter(Number.isFinite);
  return `audio_${Math.max(0, ...numbers) + 1}`;
}

function addTrack(node) {
  const name = nextInputName(node);
  const input = node.addInput(name, "AUDIO");
  input.label = `Track ${name.slice(6)}`;
  node.setDirtyCanvas?.(true, true);
  renderFace(node);
}

function removeTrack(node, name) {
  const index = node.inputs?.findIndex((input) => input?.name === name) ?? -1;
  if (index < 0) return;
  node.removeInput(index);
  writeState(node, { tracks: { [name]: null } });
  node.setDirtyCanvas?.(true, true);
  renderFace(node);
}

app.registerExtension({
  name: "ArtThreads.AudioTimeline",

  beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== CLASS || nodeType.prototype._atAudioTimelinePatched) return;
    nodeType.prototype._atAudioTimelinePatched = true;

    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      originalCreated?.apply(this, arguments);
      const root = buildFace(this, () => addTrack(this), (name) => removeTrack(this, name));
      const widget = this.addDOMWidget(`${HIDDEN_INPUT}_ui`, "artthreads_audio_timeline", root, {
        serialize: false,
        getMinHeight: () => MIN_H,
      });
      applyAdaptiveCanvasOnly(widget);
      widget.serialize = false;
      installCanvasZoomPassthrough(root);
      this._atAudioTimelineFloorOff = installResizeFloor(root, () => MIN_H);
      if (!Array.isArray(this.size)) this.size = [DEFAULT_W, DEFAULT_H];
      this.size[0] = Math.max(this.size[0], DEFAULT_W);
      this.size[1] = Math.max(this.size[1], DEFAULT_H);
      queueMicrotask(() => renderFace(this));
    };

    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const result = originalConfigure?.apply(this, arguments);
      renderFace(this);
      queueMicrotask(() => renderFace(this));
      return result;
    };

    const originalConnectionsChange = nodeType.prototype.onConnectionsChange;
    nodeType.prototype.onConnectionsChange = function () {
      const result = originalConnectionsChange?.apply(this, arguments);
      queueMicrotask(() => renderFace(this));
      return result;
    };

    const originalRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      this._atAudioTimelineFloorOff?.();
      this._atAudioTimelineFloorOff = null;
      destroyFace(this);
      return originalRemoved?.apply(this, arguments);
    };
  },
});
