'use strict';

window.WorkSong = (() => {
  // Share the same short strike between single presses and timed loops.
  const tapMs = 55;
  function makeClicks(ctx, periodMs = tapMs, onsetsMs = [0]) {
    // All nine practice intervals are whole sample counts at 44.1 kHz.
    const rate = 44100;
    const buffer = ctx.createBuffer(1, Math.round(rate * periodMs / 1000), rate);
    const tap = new Float32Array(Math.round(rate * tapMs / 1000));
    for (let i = 0; i < tap.length; i++) {
      const t = i / rate, phase = 2 * Math.PI * t;
      const body = .36 * Math.sin(683 * phase) * Math.exp(-118 * t);
      const edge = .28 * Math.sin(1493 * phase) * Math.exp(-175 * t);
      const strike = .20 * Math.sin(3266 * phase) + .16 * (2 * Math.random() - 1);
      tap[i] = Math.min(1, t * 5000) * (body + edge + strike * Math.exp(-270 * t));
    }
    const samples = buffer.getChannelData(0);
    for (const ms of onsetsMs) samples.set(tap, Math.round(rate * ms / 1000));
    return buffer;
  }

  function freeClicks() {
    const ctx = new AudioContext({latencyHint:'interactive'});
    const buffer = makeClicks(ctx);
    let last = null;
    const close = () => ctx.close();
    return {
      play() {
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.connect(ctx.destination);
        source.onended = () => { if (last === source) last = null; };
        source.start();
        last = source;
      },
      stop() {
        // A game-ending input should still sound in full.
        if (last && ctx.state === 'running') last.onended = close;
        else close();
      }
    };
  }

  function metronome({durationMs, beat, patternMs, cycleMs, firstBeatMs, onError}) {
    const ctx = new AudioContext({latencyHint:'interactive'});
    const buffer = makeClicks(ctx, patternMs ? cycleMs : beat, patternMs);
    const volume = ctx.createGain();
    volume.connect(ctx.destination);
    // Normal mode gives every tempo the same initial 375 ms lead-in.
    const origin = ctx.currentTime + (patternMs ? 0 : Math.max(0, 375 - firstBeatMs) / 1000);
    const lengthMs = patternMs ? Infinity : durationMs;
    const end = origin + lengthMs / 1000;
    let loop = null, elapsed = 0, stopped = false;

    function startLoop(start, interval) {
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      // Only shorten the silence after the tap, keeping its pitch unchanged.
      source.loopEnd = interval;
      source.connect(volume);
      source.start(start);
      if (Number.isFinite(end)) source.stop(end);
      loop = {source,start,interval};
    }
    function setTempo(intervalMs, anchorMs) {
      const now = ctx.currentTime;
      const interval = intervalMs / 1000;
      // Start at the next scheduled tick, even if the input landed slightly late.
      const nextTick = (start,period) => start + Math.max(0,Math.ceil((now-start)/period)) * period;
      const start = nextTick(origin + anchorMs / 1000,interval);
      if (loop) loop.source.stop(Math.min(start,nextTick(loop.start,loop.interval),end));
      if (start < end) startLoop(start,interval);
    }
    // Keep the clock running while the player waits to start a new phrase.
    function silence() {
      if (stopped || !loop) return;
      loop.source.stop();
      loop.source.disconnect();
      loop = null;
    }
    function startPattern() {
      if (stopped) return;
      const start = ctx.currentTime;
      startLoop(start,cycleMs / 1000);
      return (start - origin) * 1000;
    }
    if (!patternMs) setTempo(beat,firstBeatMs);

    function elapsedMs() {
      if (stopped) return elapsed;
      // Judge against the sample reaching the device, including output latency.
      const stamp = ctx.getOutputTimestamp?.();
      const audible = stamp?.performanceTime > 0
        ? stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000
        : ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
      const now = Math.min(ctx.currentTime, audible);
      elapsed = Math.min(lengthMs, Math.max(elapsed, (now - origin) * 1000));
      return elapsed;
    }
    function stop() {
      if (stopped) return;
      stopped = true;
      window.removeEventListener('pagehide', stop);
      document.removeEventListener('visibilitychange', resume);
      loop?.source.disconnect();
      volume.disconnect();
      ctx.close();
    }
    function resume() {
      if (!document.hidden && !stopped) ctx.resume().catch(() => { if (!stopped) onError(); });
    }
    window.addEventListener('pagehide', stop);
    document.addEventListener('visibilitychange', resume);
    resume();
    if (patternMs) return {elapsedMs, stop, silence, startPattern};
    return {elapsedMs, stop, setTempo, setMuted(muted) { volume.gain.value = muted ? 0 : 1; }};
  }

  return {start:metronome, freeClicks};
})();
