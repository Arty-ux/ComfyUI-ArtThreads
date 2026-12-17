import { artApiUrl } from "../shared/api_url.mjs";

let audioContext;

export function createPreviewControl(button, status, getRequest, showProgress) {
  let request = null;
  let playing = null;
  let animationFrame = 0;

  function stop() {
    cancelAnimationFrame(animationFrame);
    showProgress(null);
    request?.abort();
    request = null;
    if (playing) {
      playing.onended = null;
      playing.stop();
      playing.disconnect();
      playing = null;
    }
    button.textContent = "▶ Play Timeline";
    status.textContent = "";
    status.title = "";
  }

  button.addEventListener("pointerdown", (event) => event.stopPropagation());
  button.addEventListener("click", async (event) => {
    event.stopPropagation();
    if (request || playing) {
      stop();
      return;
    }

    const controller = new AbortController();
    request = controller;
    button.textContent = "■ Stop";
    status.textContent = "Preparing audio…";
    try {
      const data = getRequest();
      const AudioContext = window.AudioContext || window.webkitAudioContext;
      if (!AudioContext) throw new Error("This browser cannot play the timeline.");
      audioContext ||= new AudioContext();
      await audioContext.resume();
      if (request !== controller) return;

      const response = await fetch(artApiUrl("/artthreads/api/audio_timeline/preview"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
        signal: controller.signal,
      });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.error || "Could not prepare the timeline audio.");
      }
      const buffer = await audioContext.decodeAudioData(await response.arrayBuffer());
      if (request !== controller) return;

      const source = audioContext.createBufferSource();
      source.buffer = buffer;
      source.connect(audioContext.destination);
      source.onended = () => {
        if (playing !== source) return;
        playing = null;
        source.disconnect();
        stop();
      };
      const startedAt = audioContext.currentTime;
      source.start(startedAt);
      playing = source;
      request = null;
      status.textContent = "Playing master mix";

      function updatePlayhead() {
        const progress = (audioContext.currentTime - startedAt) / buffer.duration;
        showProgress(Math.max(0, Math.min(1, progress)));
        animationFrame = requestAnimationFrame(updatePlayhead);
      }
      updatePlayhead();
    } catch (error) {
      if (request !== controller) return;
      stop();
      status.textContent = error.message || "Could not play the timeline.";
      status.title = status.textContent;
    }
  });
  return stop;
}
