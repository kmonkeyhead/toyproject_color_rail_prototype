'use strict';

window.WorkSong = (() => {
  // One buffer contains a short wooden tap followed by silence for the rest
  // of the beat. Looping it on the audio thread keeps frame drops inaudible.
  function makeTap(ctx, beat) {
    const rate = ctx.sampleRate;
    const buffer = ctx.createBuffer(1, Math.round(rate * beat / 1000), rate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < rate * .055; i++) {
      const t = i / rate, phase = 2 * Math.PI * t;
      const body = .36 * Math.sin(683 * phase) * Math.exp(-118 * t);
      const edge = .28 * Math.sin(1493 * phase) * Math.exp(-175 * t);
      const strike = .20 * Math.sin(3266 * phase) + .16 * (2 * Math.random() - 1);
      samples[i] = Math.min(1, t * 5000) * (body + edge + strike * Math.exp(-270 * t));
    }
    return buffer;
  }

  function metronome({durationMs, beat, firstBeatMs, onError}) {
    const ctx = new AudioContext({latencyHint:'interactive'});
    const tap = makeTap(ctx, beat);
    const volume = ctx.createGain();
    volume.connect(ctx.destination);
    // Give all tempos the same initial 375 ms to get ready before the first tap.
    const origin = ctx.currentTime + Math.max(0, 375 - firstBeatMs) / 1000;
    // The main beat never stops. Keep the same half-beat loop through fever.
    function loop(offsetMs, output) {
      const source = ctx.createBufferSource();
      source.buffer = tap;
      source.loop = true;
      source.connect(output);
      source.start(origin + (firstBeatMs + offsetMs) / 1000);
      source.stop(origin + durationMs / 1000);
      return source;
    }
    const extra = ctx.createGain();
    extra.gain.value = 0;
    extra.connect(volume);
    const main = loop(0, volume), halfway = loop(beat / 2, extra);
    let elapsed = 0, stopped = false;

    function setBeatMode(mode) {
      extra.gain.value = mode === 'double' || mode === 'fever' ? 1 : 0;
    }

    function elapsedMs() {
      if (stopped) return elapsed;
      // Judge against the sample reaching the device, including output latency.
      const stamp = ctx.getOutputTimestamp?.();
      const audible = stamp?.performanceTime > 0
        ? stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000
        : ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
      const now = Math.min(ctx.currentTime, audible);
      elapsed = Math.min(durationMs, Math.max(elapsed, (now - origin) * 1000));
      return elapsed;
    }
    function stop() {
      if (stopped) return;
      stopped = true;
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', resume);
      main.disconnect();
      halfway.disconnect();
      extra.disconnect();
      volume.disconnect();
      ctx.close();
    }
    function resume() {
      if (!document.hidden && !stopped) ctx.resume().catch(() => { if (!stopped) onError(); });
    }
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', resume);
    resume();
    return {elapsedMs, stop, setBeatMode, setMuted(muted) { volume.gain.value = muted ? 0 : 1; }};
  }

  return {start:metronome};
})();
