'use strict';
const durationMs = 180000;
const platePattern = ['plain','plain','glass','plain','fragile','plain'];
const plateType = i => platePattern[i % platePattern.length];
const glassStrength = i => plateType(i) === 'glass' ? 2 : 0;
// In mixed mode both tools get each type of plate.
const mixedFasteners = ['bolt','nut','nut','bolt'];
function fastenerAt(i) {
  const mode = game.dataset.fastenerMode;
  return mode === 'mixed' ? mixedFasteners[i % mixedFasteners.length] : mode;
}
const makeStage = s => ({mode:'normal', ...s, pattern:s.pattern.replaceAll(" ",""), beat:60000/s.bpm});
const railPattern = 'YYYY BBBB YYBB YYBB YYYB BBBY YYBB YYBB YBYB YYYY YBBB BYYB BYYB BYYY BBBB Y'.replaceAll(' ','');
const freeMode = {name:'프리 모드', mode:'free', pattern:railPattern};
const rhythmMode = {name:'박자 모드', mode:'rhythm', pattern:railPattern};
const freeGuards = 3;
// End every tempo with 125 ms left for the last tap and its full bonus window.
const makePractice = bpm => makeStage({
  name:'노말 모드', track:'metronome', isPractice:true, bpm, firstBeatMs:60000/bpm - 125,
  pattern:railPattern,
  colorOnBeat:true,
});
const $ = id => document.getElementById(id);
const game = $('game'), gauge = $('gauge');
const isPlaying = () => game.classList.contains('playing');
const inner = $('beat-inner'), outer = $('beat-outer'), center = $('beat-center');
const hitMarker = $('beat-hit'), hitFlash = $('beat-flash');
const pastHits = $('past-hits');
const finishing = [];
const pulseDuration = 210;
const feverGauge = $('fever-gauge');
// Gauge changes are percentage points. Drain rates use seconds, the song clock uses ms.
const rules = {
  beatGain:2, boostBeatGain:1, extraBeatGain:4, offBeatLoss:.25, missedBeatLoss:1,
  feverGain:4, missLoss:8, feverMissLoss:20,
  feverDrainPerSecond:18, feverAcceleration:1,
  boostAt:50, exitAt:25, doubleExitAt:50, feverReturnValue:50, graceBeats:4
};
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
// Real milliseconds on either side of a click, independent of animation speed.
const timing = {
  normal:{perfect:90,good:110},
  boost:{perfect:80,good:100}
};
const timedFast = () => fever?.mode === 'boost' || fever?.mode === 'double';
const timingWindow = () => timedFast() ? timing.boost : timing.normal;
// Sweep the moving chevron's exact shape between the two bonus boundaries.
const entryX = $('beat-entry').x.baseVal.value, exitX = $('beat-exit').x.baseVal.value;
const edgeAt = x => Array.from($('beat-shape').points, p => (p.x + x) + ',' + p.y);
$('beat-band').setAttribute('points', [...edgeAt(entryX), ...edgeAt(exitX).reverse()].join(' '));
const bandWidth = entryX - exitX;
const travelSpeed = bandWidth / (2 * timing.normal.perfect);
const options = $('options'), optionsButton = $('options-button');
const guideKeys = {
  'gauge-position':'color-rail.gauge-position',
  'beat-display':'color-rail.beat-display.v2',
  'beat-spacing':'color-rail.beat-spacing',
  'plate-mode':'color-rail.plate-mode',
  'fastener-mode':'color-rail.fastener-mode',
  'boost-trigger':'color-rail.double-trigger'
};
const tiles = [...document.querySelectorAll('.train > .tile')];
const historyRow = document.querySelector('.history');
const carrier = document.querySelector('.carrier');
let stage, selected, count, score, pending, song, frame, motion, messageTimer, fever, rhythm;
let freeClicks = null;
// The belt also moves when a plate breaks. Only tightened parts count as work.
let plateIndex, mistakes;
let hit = null;
const chordWindowMs = 60;
let pendingPress = null;
let glassHits = 0, coveredBeat = -1;
const boostReady = () => fever.mode === 'normal' && game.dataset.boostTrigger === 'manual'
  && fever.value >= rules.boostAt - 1e-7;
const singleColor = () => game.dataset.plateMode === 'single';
function color(i) {
  return singleColor() || stage.pattern[i % stage.pattern.length] === 'Y' ? 'yellow' : 'blue';
}
const isFragile = i => plateType(i) === 'fragile' && !singleColor();
const glassLeft = () => glassStrength(plateIndex) - glassHits;
const colorMismatch = () => selected !== color(plateIndex);
const needsSwitch = () => !glassLeft() && colorMismatch();
const speeds = {normal:1, boost:1.5, double:2, fever:2};
const beatRate = () => speeds[fever.mode];
const beatInterval = () => stage.beat / beatRate();
function nearestBeat(t) {
  const interval = beatInterval();
  return fever.beatOrigin + Math.max(0, Math.round((t - fever.beatOrigin) / interval)) * interval;
}
// Count from a fixed beat within each tempo, without accumulating rounded intervals.
function nextUnjudgedBeat() {
  const interval = beatInterval();
  const index = Math.floor((fever.judgedThrough - fever.beatOrigin) / interval + 1e-9) + 1;
  return fever.beatOrigin + Math.max(0,index) * interval;
}
function graceRemaining() {
  const step = beatInterval();
  if (timedFast()) {
    return Math.max(0,1 + Math.round((fever.graceThrough - nextUnjudgedBeat()) / step));
  }
  if (fever.mode === 'fever') {
    const left = (fever.graceThrough - fever.time) / step;
    return Math.max(0,Math.min(rules.graceBeats,Math.ceil(left - 1e-9)));
  }
  return 0;
}
// Keep animation phase separate from the actual timing error.
function cuePhase(t,beat) {
  // An early activation keeps the incoming click at its previous tempo.
  if (timedFast() && t < fever.beatOrigin) return (t - beat) * fever.previousRate;
  return (t - beat) * beatRate();
}
function beatCredit(t,beat) {
  const distance = Math.abs(t - beat);
  const {perfect,good} = timingWindow();
  if (distance <= perfect + 1e-7) return 1;
  return distance <= good + 1e-7 ? .5 : 0;
}
// Normal and rhythm use the same inclusive GOOD edge for both input and timeout.
function beatExpired(t,beat) {
  return t > beat && !beatCredit(t,beat);
}

function showBeatWindow(t,beat,credit) {
  gauge.classList.toggle('bonus',credit === 1);
  gauge.classList.toggle('good',credit === .5);
  const focus = Math.max(0,1 - Math.abs(t-beat) / timingWindow().perfect);
  return reduceMotion.matches ? 1.06 : 1.06 + .10*credit + .14*focus;
}
// At 360 and 480 BPM the windows overlap. Hand off at the midpoint so only
// the nearest beat owns an input and an earlier miss cannot be skipped.
function cueLimit() {
  return Math.min(timingWindow().good,beatInterval()/2);
}

// A switch and a drive can both score, but only one can advance the streak per beat.
function registerBeat(beat) {
  if (beat <= fever.judgedThrough + 1e-7) return 0;
  fever.judgedThrough = beat;
  return ++fever.streak;
}

// A failed action or a skipped beat costs the whole extra bar first.
function loseCharge(points) {
  if (fever.extra !== null) {
    fever.extra = null;
    return true;
  }
  changeFever(-points);
  return false;
}

function changeFever(amount, requestBoost = false) {
  // A zero-length overlay still protects the full base bar. null means no overlay.
  if (fever.extra !== null && amount > 0) {
    fever.extra = Math.min(100,fever.extra + amount);
  } else {
    const value = fever.value + amount;
    fever.value = value < 1e-7 ? 0 : value >= 100 - 1e-7 ? 100 : value;
    if (fever.value < 100) fever.extra = null;
    else if (fever.mode !== 'fever' && amount > 0) fever.extra = 0;
  }
  // Restore the base gauge before game-over checks, without triggering 1.5x on exit.
  let mode = fever.mode;
  if (mode === 'fever') {
    if (fever.value === 0) {
      fever.value = rules.feverReturnValue;
      mode = 'normal';
    }
  } else if (mode === 'double') {
    if (fever.value <= rules.doubleExitAt + 1e-7) mode = 'normal';
    else if (fever.extra === 100) mode = 'fever';
  } else if (fever.value === 100) {
    mode = 'double';
  } else if (mode === 'boost') {
    if (fever.value <= rules.exitAt + 1e-7) mode = 'normal';
  } else if (fever.value >= rules.boostAt - 1e-7 && (game.dataset.boostTrigger === 'auto' || requestBoost)) {
    mode = 'boost';
  }
  if (mode === fever.mode) return;
  const previousRate = beatRate();
  fever.previousRate = previousRate;
  fever.previousScale = guideScale(fever.time);
  const anchor = nearestBeat(fever.time);
  fever.beatOrigin = mode === 'normal' ? stage.firstBeatMs : anchor;
  if (speeds[mode] > previousRate && fever.time > anchor) {
    // The last click already played. Preserve the fraction of the beat that
    // has passed, so the next marker and click accelerate from the same phase.
    fever.beatOrigin = fever.time - (fever.time - anchor) * previousRate / speeds[mode];
    if (hit?.beat === anchor) hit.beat = fever.beatOrigin;
  }
  if (speeds[mode] > previousRate || previousRate === 2) {
    fever.judgedThrough = Math.max(fever.judgedThrough,fever.time);
  }
  fever.mode = mode;
  fever.modeStart = fever.time;
  // Protect the next four distinct beats. The activation press does not use
  // a beat of grace, and hitting one early still consumes its slot.
  fever.graceThrough = 0;
  if (timedFast()) {
    fever.graceThrough = nextUnjudgedBeat() + (rules.graceBeats - 1) * beatInterval();
  }
  if (mode === 'fever') {
    fever.extra = null;
    fever.streak = 0;
    fever.graceThrough = fever.beatOrigin + rules.graceBeats * beatInterval();
    gauge.classList.remove('bonus','good');
    center.removeAttribute('transform');
  }
  if (mode === 'normal') fever.streak = 0;
  // Entering fever at the same 2x tempo must not restart the audio loop.
  if (beatRate() !== previousRate) song?.setTempo?.(beatInterval(),fever.beatOrigin);
}

function advanceFever(t) {
  if (t <= fever.time) return;
  if (fever.mode === 'fever') {
    // Integrate the rising drain so the same input sequence works at any frame rate.
    // Start the drain and its acceleration together after the fourth fever tap.
    const from = Math.max(fever.time,fever.graceThrough);
    const seconds = Math.max(0,t - from) / 1000;
    const age = (from - fever.graceThrough) / 1000;
    const a = rules.feverAcceleration;
    const rate = rules.feverDrainPerSecond + a * age;
    const loss = seconds * (rate + a * seconds / 2);
    const remaining = fever.value;
    if (loss < remaining - 1e-7) {
      fever.time = t;
      changeFever(-loss);
      return;
    }
    // A long frame can cross both grace and the end of fever.
    const untilExit = 2 * remaining / (rate + Math.sqrt(rate * rate + 2 * a * remaining));
    fever.time = from + untilExit * 1000;
    changeFever(-remaining);
  }
  fever.time = t;
  while (fever.value > 0) {
    const beat = nextUnjudgedBeat();
    if (!beatExpired(t,beat) && nearestBeat(t) <= beat + 1e-7) break;
    fever.judgedThrough = beat;
    // A well-timed strike on glass covers the beat without scoring the part.
    if (Math.abs(beat - coveredBeat) < 1e-7) continue;
    fever.streak = 0;
    if (timedFast() && beat <= fever.graceThrough + 1e-7) continue;
    if (loseCharge(rules.missedBeatLoss)) message('박자 놓침 · 추가 게이지 소멸');
  }
}

function drawFever() {
  const {mode,value} = fever;
  const active = mode === 'fever';
  const ready = boostReady(), extra = fever.extra !== null;
  if (game.dataset.beatMode !== mode || feverGauge.classList.contains('ready') !== ready
      || feverGauge.classList.contains('extra') !== extra) {
    game.dataset.beatMode = mode;
    feverGauge.classList.toggle('ready',ready);
    feverGauge.classList.toggle('extra',extra);
    feverGauge.setAttribute('aria-label',active ? '피버 게이지 · 0%에서 1배속과 기본 게이지 50%로 복귀'
      : extra ? '추가 피버 게이지 · 100%에서 자동 발동'
      : ready ? '피버 게이지 · 좌우 방향키 또는 마우스 좌우 버튼을 동시에 눌러 1.5배속 발동' : '기본 게이지');
    $('fever-mode').textContent = ready ? '← + →' : beatRate() + (active ? '× 피버' : '×');
    $('extra-percent').hidden = !extra;
    gauge.setAttribute('aria-label', active ? '피버 · 박자와 관계없이 조이기' : '박자 가이드');
    $('beat-window').setAttribute('display',active ? 'none' : 'inline');
    if (stage.isPractice) $('stage-name').textContent = (stage.bpm * beatRate()) + ' BPM';
  }
  const left = graceRemaining();
  if (feverGauge.dataset.grace !== String(left)) {
    feverGauge.dataset.grace = left;
    $('grace-status').hidden = !left;
    $('grace-count').textContent = left ? '보호 ' + left + '박자' : '';
  }
  // Only show the trigger and exit percentages once the threshold is reached.
  const percent = active || value === 100 ? Math.ceil(value)
    : mode === 'double' ? Math.min(99, Math.max(rules.doubleExitAt + 1, Math.round(value)))
    : mode === 'boost' || ready || value === rules.boostAt ? Math.min(99, Math.max(rules.exitAt + 1, Math.round(value)))
    : value === 0 ? 0 : Math.min(rules.boostAt - 1, Math.max(1, Math.round(value)));
  feverGauge.classList.toggle('low',value < 15);
  $('fever-fill').style.transform = 'scaleX(' + value / 100 + ')';
  if (extra) {
    $('extra-fill').style.transform = 'scaleX(' + fever.extra / 100 + ')';
    const label = '+' + fever.extra + '%';
    if ($('extra-percent').textContent !== label) $('extra-percent').textContent = label;
  }
  if (feverGauge.getAttribute('aria-valuenow') !== String(percent)) {
    feverGauge.setAttribute('aria-valuenow',percent);
    $('fever-percent').textContent = percent + '%';
  }
  const status = percent + '%' + (extra ? ', 추가 ' + fever.extra + '%' : '') + (left ? ', 보호 ' + left + '박자' : '');
  if (feverGauge.getAttribute('aria-valuetext') !== status) feverGauge.setAttribute('aria-valuetext',status);
}

function setGuideOption(name, value, save = true) {
  const choices = [...options.querySelectorAll(`input[name="${name}"]`)];
  const choice = choices.find(input => input.value === value) || choices.find(input => input.defaultChecked);
  choice.checked = true;
  game.setAttribute('data-' + name, choice.value);
  if (name === 'beat-display') {
    outer.setAttribute('display',choice.value === 'all' ? 'inline' : 'none');
  }
  if (name === 'fastener-mode' && stage) render();
  if (name === 'plate-mode') {
    $('swatch').title = singleColor() ? '조이기' : '드릴 색 변경';
    if (stage) {
      if (singleColor()) selected = 'yellow';
      else if (needsSwitch()) selected = color(plateIndex);
      pending = false;
      clearHit();
      message('');
      render();
    }
  }
  if (name === 'boost-trigger' && song && fever && syncClock(song.elapsedMs())) {
    changeFever(0);
    drawFever();
  }
  if (song && fever && name !== 'gauge-position') drawBeat(fever.time);
  if (save) {
    try { localStorage.setItem(guideKeys[name], choice.value); } catch { /* Storage can be blocked on file://. */ }
  }
}

function pauseRhythm() {
  rhythm?.setPaused(!options.hidden || document.hidden);
}
document.addEventListener('visibilitychange',pauseRhythm);

function showOptions(open) {
  cancelPress();
  options.hidden = !open;
  pauseRhythm();
  if (open) options.scrollTop = 0;
  optionsButton.setAttribute('aria-expanded', String(open));
  const mode = game.dataset.mode;
  const focus = open ? options.querySelector(mode === 'free' ? '.plate-mode :checked' : ':checked')
    : isPlaying() ? game : !$('go').hidden ? $('go') : $(mode === 'normal' ? 'practice' : 'start-' + mode);
  focus.focus({preventScroll:true});
}

for (const [name, key] of Object.entries(guideKeys)) {
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* Keep the default. */ }
  setGuideOption(name, saved, false);
}
optionsButton.onclick = () => showOptions(options.hidden);
$('options-close').onclick = () => showOptions(false);
options.onchange = e => setGuideOption(e.target.name, e.target.value);

// Interpolate from the previous spacing. At 480 BPM each marker owns at
// most 62.5 ms on either side of its beat, even for a wider timing window.
function guideScale(t) {
  if (!timedFast()) return 1;
  const start = Math.max(fever.modeStart,fever.beatOrigin);
  if (t <= start) return fever.previousScale;
  const handoff = fever.beatOrigin + beatInterval()/2;
  const progress = Math.min(1,(t-start)/Math.max(1,handoff-start));
  const edge = Math.min(timing.boost.perfect,beatInterval()/2);
  const scale = timing.normal.perfect / (beatRate() * edge);
  return fever.previousScale + (scale-fever.previousScale)*progress;
}
function beatX(d,scale = 1) {
  const narrow = game.dataset.beatSpacing === 'narrow';
  // Both fever spacings end at the same distance from the drill.
  if (fever.mode === 'fever') return 76 + (narrow ? 96 : 144) * (.5 - d / stage.beat);
  // Only standard spacing adds an extra band width per beat before the timing marks.
  const untilEntry = -timing.normal.perfect - d*scale;
  const speed = !narrow && untilEntry > 0 ? travelSpeed + bandWidth / stage.beat : travelSpeed;
  return entryX + untilEntry * speed;
}

// Preserve the original press for scoring and position. The display clock
// starts only after the mouse/key chord has been resolved.
function pulseBeat(t, beat, good) {
  const confirmed = Math.max(t,song.elapsedMs());
  finishHit(confirmed);
  hit = {start:t, confirmed, beat, good, inFever:fever.mode === 'fever', x:beatX(cuePhase(t,beat),guideScale(t)),
    marker:hitMarker, flash:hitFlash};
  // A pulse can outlive the glass or the whole plate. Keep its original symbol and color.
  hitMarker.style.color = 'var(--' + color(plateIndex) + ')';
  $('hit-symbol').setAttribute('href',inner.getAttribute('href'));
  $('beat-halo').setAttribute('opacity',good ? .16 : .35);
  // A delayed mouse press may resolve after the next cue is already visible.
  drawBeat(confirmed);
}

// Keep the previous animation alive if another action arrives before it ends.
function finishHit(t) {
  if (!hit) return;
  if (drawPulse(hit,t)) {
    const copy = hitMarker.cloneNode(true);
    copy.removeAttribute('id');
    const flash = copy.querySelector('#beat-flash');
    for (const part of copy.children) part.removeAttribute('id');
    pastHits.append(copy);
    finishing.push({...hit,marker:copy,flash});
  }
  hit = null;
  hitMarker.setAttribute('opacity',0);
}

function clearHit() {
  hit = null;
  hitMarker.setAttribute('opacity', 0);
  finishing.length = 0;
  pastHits.replaceChildren();
}

function drawPulse(effect,t) {
  const {marker,flash,beat,good,inFever,confirmed} = effect;
  const early = !inFever && timedFast() && effect.start < beat;
  if (early && t < beat) {
    marker.setAttribute('transform',`translate(${beatX(cuePhase(t,beat),guideScale(t))} 0)`);
    marker.setAttribute('opacity',1);
    flash.setAttribute('opacity',0);
    return true;
  }
  const start = early ? Math.max(beat,confirmed) : confirmed;
  const p = Math.max(0,t-start) / pulseDuration;
  if (p >= 1 - 1e-7) {
    marker.setAttribute('opacity',0);
    return false;
  }
  // Quick expansion, a short hold, then ease back to normal before fading out.
  const grow = Math.min(1,p / .26);
  const shrink = Math.min(1,Math.max(0,(p - .36) / .5));
  const pulse = (1 - (1-grow)**3) * (1 - shrink*shrink*(3-2*shrink));
  const scale = 1 + (good ? .30 : .75) * (reduceMotion.matches ? .2 : 1) * pulse;
  // In fever, successful hits drift toward the center.
  const x = early ? beatX(0) : inFever ? effect.x - Math.max(0, effect.x - 84) * shrink : effect.x;
  marker.setAttribute('transform', `translate(${x} 0) scale(${scale})`);
  marker.setAttribute('opacity',Math.min(1,(1-p) / .2));
  flash.setAttribute('opacity',(good ? .45 : 1) * (1 - shrink));
  return true;
}

function drawFeedback(t, cueBeat) {
  for (let i=finishing.length-1; i>=0; i--) {
    if (drawPulse(finishing[i],t)) continue;
    finishing[i].marker.remove();
    finishing.splice(i,1);
  }
  if (hit && !drawPulse(hit,t) && cueBeat > hit.beat + 1e-7) hit = null;
}

// The preview passes its position to the current cue halfway between beats.
function drawPreview(d, active, spacing, limit) {
  const progress = Math.max(0, .5 + d / stage.beat);
  const opacity = progress * (2 - progress);
  outer.setAttribute('transform', `translate(${beatX(d - stage.beat,spacing)} 0) scale(${.88 + .12 * opacity})`);
  outer.setAttribute('opacity', opacity);
  // Fade the current cue out as the preview moves into its place.
  const fadeMs = Math.min(110, Math.max(1,stage.beat / 2 - limit));
  const fade = active ? (d / stage.beat - .3) * 5 : (d - limit) / fadeMs;
  return 1 - fade;
}

function drawBeat(t) {
  const active = fever.mode === 'fever';
  const preview = game.dataset.beatDisplay === 'all';
  let beat = nearestBeat(t);
  // In single mode the next cue takes over as soon as the old window expires.
  if (!preview && !active && t-beat > cueLimit() + 1e-7) beat += beatInterval();
  const d = cuePhase(t,beat);
  const credit = active ? 0 : beatCredit(t,beat);
  const spacing = guideScale(t);
  const x = beatX(d,spacing);
  const limit = cueLimit() * beatRate();
  const gap = stage.beat - 2 * limit;
  const opacity = preview ? drawPreview(d,active,spacing,limit)
    : active ? (.5 - Math.abs(d) / stage.beat) * 8
    : gap <= 1e-7 ? 1 : (d + stage.beat - limit) / Math.min(80,gap);
  const scale = showBeatWindow(t,beat,credit);
  drawFeedback(t,beat);
  inner.setAttribute('transform', `translate(${x} 0)`);
  const replaced = hit && hit.beat >= beat - 1e-7;
  inner.setAttribute('opacity', replaced ? 0 : Math.min(1,Math.max(0,opacity)));
  center.setAttribute('transform', `scale(${scale})`);
}

function setPlate(tile, colorName) {
  tile.dataset.color = colorName;
  if (tile.querySelector('.plate-base')) return;
  const base = document.createElement('span');
  base.className = 'plate-base';
  tile.prepend(base);
}

function makeFastener(kind) {
  return $(kind + '-part').content.firstElementChild.cloneNode(true);
}

function fitFastener(tile,kind) {
  if (tile.dataset.fastener === kind) return;
  tile.dataset.fastener = kind;
  tile.querySelector('.fastener')?.remove();
  tile.append(makeFastener(kind));
}

function renderPlates() {
  game.dataset.fastener = fastenerAt(plateIndex);
  tiles.forEach((tile,i) => {
    const index = plateIndex + i;
    const remaining = i === 0 ? glassLeft() : glassStrength(index);
    const fragile = isFragile(index);
    const name = color(index);
    setPlate(tile,name);
    fitFastener(tile,fastenerAt(index));
    tile.classList.toggle('fragile',fragile);
    tile.classList.toggle('glass',remaining > 0);
    const plate = (name === 'blue' ? '파란 판' : '노란 판') + (tile.dataset.fastener === 'nut' ? ' · 너트' : ' · 볼트');
    tile.setAttribute('aria-label',remaining ? plate + ' · 유리막을 아무 색으로 ' + remaining + '번 치기'
      : fragile ? plate + ' · 취약판 · 색을 틀리면 파괴' : plate);
  });
  const remaining = glassLeft();
  const symbol = remaining ? '#glass-chevron' : '#chevron';
  inner.setAttribute('href',symbol);
  outer.setAttribute('href',symbol);
  gauge.classList.toggle('has-glass',remaining > 0);
  $('glass-count').textContent = remaining || '';
  $('target').classList.toggle('cracked',remaining > 0 && glassHits > 0);
}

// Simulate the next inputs without touching the rail or the player's drill.
function previewActions(length) {
  let index = plateIndex, drill = selected, remaining = glassLeft();
  const actions = [];
  while (actions.length < length) {
    const target = color(index);
    if (remaining) {
      actions.push({action:'glass',color:drill,remaining});
      remaining--;
    } else if (drill !== target) {
      actions.push({action:'switch',color:target});
      drill = target;
    } else {
      actions.push({action:fastenerAt(index),color:target});
      remaining = glassStrength(++index);
    }
  }
  return actions;
}

function drawGuards() {
  const guard = $('free-guard');
  const left = Math.max(0,freeGuards - mistakes);
  if (guard.dataset.left === String(left)) return;
  guard.dataset.left = left;
  $('guard-count').textContent = left ? '방패 ' + left + '개 남음' : '다음 실수 시 종료';
  guard.querySelectorAll('use').forEach((shield,i) => shield.classList.toggle('spent',i >= left));
}

function render() {
  const target = color(plateIndex), change = needsSwitch();
  game.dataset.choice = selected;
  game.dataset.targetColor = target;
  gauge.classList.toggle('needs-switch', change);
  $('selected-name').textContent = (selected === 'blue' ? '파랑' : '노랑') +
    (fastenerAt(plateIndex) === 'nut' ? ' 드릴 · 육각 소켓' : ' 드릴 · 십자 비트');
  if (stage.mode === 'rhythm') {
    $('stage-progress').textContent = '작업 ' + count + '장';
    $('restart-count').textContent = '재시작 ' + mistakes + '회';
  } else if (stage.mode === 'free') {
    drawGuards();
    $('stage-progress').textContent = '작업 ' + count + '장 · 파괴 ' + (plateIndex-count) + '장';
  } else {
    $('stage-progress').textContent = stage.isPractice
      ? '작업 ' + count + '장 · 가산점 +' + (score - count)
      : count + ' / ' + stage.goal + '장';
  }
  $('score').textContent = String(score).padStart(2,'0');
  renderPlates();
}

function panel(title, button = '', action = null, stats = '') {
  cancelPress();
  cancelAnimationFrame(frame);
  clearHit();
  song?.stop();
  song = null;
  freeClicks?.stop();
  freeClicks = null;
  rhythm = null;
  game.classList.remove('playing');
  $('title').textContent = title;
  $('stats').hidden = !stats;
  $('stats').textContent = stats;
  $('mode-setup').hidden = !!stats;
  $('back-to-menu').hidden = action !== retry;
  $('end-practice').hidden = true;
  $('go').textContent = button;
  $('go').onclick = action;
  $('go').hidden = $('go').disabled = !action;
  $('panel').hidden = false;
  showOptions(false);
}

function selectMode(mode) {
  game.dataset.mode = mode;
  game.setAttribute('aria-describedby',mode === 'normal' ? 'controls' : mode + '-controls');
  for (const button of $('mode-select').children) {
    const selected = button.id === 'mode-' + mode;
    button.setAttribute('aria-pressed',selected);
    $(button.getAttribute('aria-controls')).hidden = !selected;
  }
  optionsButton.title = mode === 'free' ? '옵션' : '옵션 · P 키로 박자 가이드 위치 전환';
}
$('mode-normal').onclick = () => selectMode('normal');
$('mode-free').onclick = () => selectMode('free');
$('mode-rhythm').onclick = () => selectMode('rhythm');
$('start-free').onclick = () => start(freeMode);
$('start-rhythm').onclick = () => start(rhythmMode);

function menu() {
  const mode = game.dataset.mode;
  reset(mode === 'rhythm' ? rhythmMode : mode === 'free' ? freeMode : makePractice(120));
  panel('COLOR RAIL');
}
$('back-to-menu').onclick = menu;

function stats() {
  const lost = plateIndex - count;
  if (stage.mode === 'free') return '작업 ' + count + '장　파괴 ' + lost + '장　실수 ' + mistakes + '회';
  if (stage.mode === 'rhythm') return '패턴 성공 ' + score + '회　작업 ' + count + '장　재시작 ' + mistakes + '회';
  return stage.isPractice
    ? '작업 ' + count + '장' + (lost ? '　파괴 ' + lost + '장' : '') + '　가산점 +' + (score - count) + '　점수 ' + score
    : '완료 ' + count + ' / ' + stage.goal + '　점수 ' + score;
}

function finishPractice() {
  panel(stage.name + ' 종료','메인 메뉴',menu,stats());
}

for (const button of $('practice-modes').querySelectorAll('button')) {
  const mode = makePractice(Number(button.value));
  button.textContent = mode.bpm + ' BPM';
  button.onclick = () => start(mode);
}
$('end-practice').onclick = () => {
  if (isPlaying() && (!fever || syncClock(song.elapsedMs()))) finishPractice();
};

function reset(next) {
  cancelPress();
  glassHits = 0;
  coveredBeat = -1;
  for (const a of $('glass-shards').getAnimations({subtree:true})) a.cancel();
  $('plate-shards').replaceChildren();
  motion?.cancel();
  historyRow.replaceChildren();
  game.classList.remove('driving','tightening','miss','charging','soft-hit');
  stage = next;
  selectMode(stage.mode);
  fever = stage.mode === 'normal'
    ? {value:100/3, extra:null, mode:'normal', modeStart:0, beatOrigin:stage.firstBeatMs, time:0, graceThrough:0, judgedThrough:-1, streak:0}
    : null;
  clearHit();
  plateIndex = count = score = mistakes = 0;
  pending = false;
  selected = 'yellow';
  $('stage-number').textContent = !fever || stage.isPractice ? stage.name : String(stage.number).padStart(2,'0');
  $('stage-name').textContent = !fever ? '' : stage.isPractice ? stage.bpm + ' BPM' : stage.name;
  game.querySelector('.score-label').textContent = stage.mode === 'rhythm' ? '패턴 성공' : '점수';
  delete gauge.dataset.rhythmState;
  message('');
  if (!fever) {
    game.dataset.beatMode = stage.mode;
    gauge.classList.remove('bonus','good');
    gauge.setAttribute('aria-label',stage.mode === 'rhythm' ? '입력 순서 · 탁 탁 탁탁탁' : '작업 표시');
    center.setAttribute('transform','scale(1.3)');
  } else drawFever();
  render();
}

function start(next) {
  if (!options.hidden) showOptions(false);
  reset(next);
  $('end-practice').hidden = !stage.isPractice && !!fever;
  $('panel').hidden = true;
  game.classList.add('playing');
  game.focus();
  if (stage.mode === 'free') {
    // Free play does not require an audio clock and can continue without sound.
    try { freeClicks = WorkSong.freeClicks(); }
    catch { message('효과음을 재생할 수 없습니다'); }
    return;
  }
  function audioError() {
    panel('재생 오류','메인 메뉴',menu,'박자 소리를 재생할 수 없습니다. 브라우저의 소리 설정을 확인하세요.');
  }
  try {
    if (stage.mode === 'rhythm') {
      song = WorkSong.start({...rhythmTrack,onError:audioError});
      rhythm = new RhythmPattern(song,previewActions,reason => {
        mistakes++;
        $('restart-count').textContent = '재시작 ' + mistakes + '회';
        if (reason) message(reason);
      });
      pauseRhythm();
    } else {
      song = WorkSong.start({track:stage.track, durationMs, beat:stage.beat, firstBeatMs:stage.firstBeatMs, onError:audioError});
    }
  } catch (error) {
    if (!stage.isPractice && stage.mode !== 'rhythm') throw error;
    return audioError();
  }
  tick();
}

function retry() {
  start(stage);
}

function gameOver() {
  if (fever ? fever.value > 0 : mistakes <= freeGuards) return false;
  if (fever) drawFever();
  panel('게임 오버','다시 도전',retry,stats());
  return true;
}

// Settle expired windows before both inputs and animation frames.
function syncClock(t) {
  advanceFever(Math.min(t,durationMs));
  if (gameOver()) return false;
  if (t < durationMs) return true;
  if (stage.isPractice) finishPractice();
  else {
    const clear = count >= stage.goal;
    const end = clear && !stage.next;
    panel(clear ? '스테이지 완료' : '목표 미달',end ? '메인 메뉴' : clear ? '다음 스테이지' : '다시 도전',
      end ? menu : () => start(clear ? stage.next : stage),stats());
  }
  return false;
}

function tick() {
  const t = song.elapsedMs();
  if (rhythm) {
    rhythm.update(t);
    frame = requestAnimationFrame(tick);
    return;
  }
  // Keep animating, but don't expire a beat while a possible chord is pending.
  if (!syncClock(pendingPress?.time ?? t)) return;
  const sec = Math.ceil((durationMs-t)/1000);
  $('stage-clock').textContent = Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
  drawFever();
  drawBeat(t);
  frame = requestAnimationFrame(tick);
}

function message(text, destroyed = false) {
  clearTimeout(messageTimer);
  $('gauge-feedback').classList.toggle('destroyed',destroyed);
  $('gauge-feedback').textContent = text;
  if (text) messageTimer = setTimeout(() => $('gauge-feedback').textContent = '',420);
}

function advance(destroyed = false) {
  const pitch = tiles[1].getBoundingClientRect().left - tiles[0].getBoundingClientRect().left;
  // Only the last unfinished step can still be visible at the drill on a rapid repeat.
  const shift = Math.min(pitch,Math.max(0,carrier.getBoundingClientRect().left-game.getBoundingClientRect().left));
  const offset = pitch + shift;
  motion?.cancel();
  const tile = document.createElement('div');
  tile.className = 'tile';
  // Only the tool uses stepped poses. Reserve a separate smooth belt slide
  // after contact and shorten it only when the next beat is too close.
  const beatBudget = fever ? beatInterval() * .87 : Infinity;
  const driveMs = Math.min(beatBudget,160);
  const turnMs = driveMs * .46;
  const duration = destroyed ? 140 : Math.min(turnMs + 140,beatBudget);
  if (destroyed) {
    // Leave a gap so the plates already on the belt keep their spacing.
    tile.setAttribute('aria-hidden','true');
    shatterPlate(shift);
  } else {
    setPlate(tile,color(plateIndex));
    fitFastener(tile,fastenerAt(plateIndex));
    game.style.setProperty('--engaged-socket',tile.dataset.fastener === 'nut' ? 1 : 0);
    tile.style.setProperty('--turn-ms',turnMs + 'ms');
    game.style.setProperty('--drive-ms',driveMs + 'ms');
    game.classList.add('tightening');
    count++;
  }
  historyRow.append(tile);
  while (historyRow.childElementCount > 7 + Math.ceil(offset/pitch)) historyRow.firstChild.remove();
  glassHits = 0;
  coveredBeat = -1;
  plateIndex++;
  // The plate's switch bonus is available before or after breaking the glass, once.
  pending = colorMismatch();
  if (reduceMotion.matches) return;
  carrier.style.setProperty('--tread-overhang',Math.ceil(offset/pitch)*pitch+'px');
  // The outgoing plate is already in history. Hold it under the drill while the
  // fastener turns. An early repeat first takes up any unfinished belt travel.
  const frames = [{transform:'translateX('+offset+'px)',easing:'ease-out'}];
  if (!destroyed) {
    const centered = 'translateX('+pitch+'px)';
    const release = turnMs / duration;
    frames.push({transform:centered,offset:release/4},{transform:centered,offset:release,easing:'ease-in-out'});
  }
  frames.push({transform:'translateX(0)'});
  motion = carrier.animate(frames,{duration});
}

// Launch fragments from the center, then let them fall back onto the belt.
function launchShard(shard,vx,vy,spin,duration,gravity = 95) {
  const frames = Array.from({length:9},(_,j) => {
    const t = j/8;
    return {
      transform:'translate(' + vx*t + 'px,' + (vy*t + gravity*t*t) + 'px) rotate(' + spin*t + 'deg) scale(' + (1-.55*t) + ')',
      opacity:Math.min(1,(1-t)*2)
    };
  });
  return shard.animate(frames,{duration});
}

function shatterGlass() {
  if (reduceMotion.matches) return;
  Array.from($('glass-shards').children).forEach((shard,i) => {
    const {x,y,width,height} = shard.getBBox();
    const vx = (x + width/2 - 56) * 2.2;
    const vy = (y + height/2 - 48) * 1.7 - 65;
    const spin = (i % 2 ? 1 : -1) * (95 + i*9);
    launchShard(shard,vx,vy,spin,240 + i%4*18);
  });
}

function shatterPlate(shift) {
  if (reduceMotion.matches) return;
  const pieces = $('plate-shards');
  const scale = pieces.offsetWidth / 112;
  pieces.style.marginLeft = shift + 'px';
  // Split only the plate. The loose bolt or nut leaves as a single piece.
  const parts = [
    ['0 0,22% 0,29% 21%,23% 24%,37% 40%,36% 54%,22% 62%,24% 53%,0 79%',-135,-106,-94],
    ['22% 0,75% 0,71% 17%,77% 21%,63% 38%,51% 30%,37% 40%,23% 24%,29% 21%',-36,-156,72],
    ['75% 0,100% 0,100% 79%,78% 57%,73% 61%,64% 54%,63% 38%,77% 21%,71% 17%',109,-125,105],
    ['0 79%,24% 53%,22% 62%,36% 54%,46% 68%,31% 100%,0 100%',-120,-12,114],
    ['31% 100%,46% 68%,56% 68%,69% 100%',-48,16,-72],
    ['69% 100%,56% 68%,64% 54%,73% 61%,78% 57%,100% 79%,100% 100%',85,-34,-86],
    ['37% 40%,51% 30%,63% 38%,64% 54%,56% 68%,46% 68%,36% 54%',-63,-80,172]
  ];
  for (const [clip,vx,vy,spin] of parts) {
    const shard = document.createElement('div');
    shard.className = 'tile fragile';
    setPlate(shard,color(plateIndex));
    shard.style.clipPath = 'polygon(' + clip + ')';
    pieces.append(shard);
    launchShard(shard,vx*scale,vy*scale,spin,330,150*scale).onfinish = () => shard.remove();
  }
  const part = makeFastener(fastenerAt(plateIndex));
  pieces.append(part);
  launchShard(part,-84*scale,-135*scale,215,330,170*scale).onfinish = () => part.remove();
}

function strikeGlass(t,mouseChord) {
  game.classList.add('driving');
  if (fever) {
    if (mouseChord && boostReady()) changeFever(0,true);
    const beat = nearestBeat(t);
    const credit = beatCredit(t,beat);
    if (credit) coveredBeat = beat;
    if (credit || fever.mode === 'fever') pulseBeat(t,beat,credit === .5);
  }
  glassHits++;
  message('');
  if (!glassLeft()) shatterGlass();
}

function wrongColor(change,cleared = false) {
  const destroyed = isFragile(plateIndex);
  if (destroyed) {
    if (!change) game.classList.add('driving');
    advance(true);
  } else game.classList.add('miss');
  const reason = change ? '색 변경 실패' : '색 불일치';
  const result = destroyed ? (cleared ? '취약판 파괴' : reason + ' · 취약판 파괴') : reason;
  message(result + (cleared ? ' · 추가 게이지 소멸' : ''),destroyed);
}

function input(change, t = song?.elapsedMs(), mouseChord = false) {
  if (!isPlaying() || (change && singleColor())) return;
  freeClicks?.play();
  if (fever && !syncClock(t)) return;
  const rhythmCredit = rhythm?.judgePress(t);
  if (rhythm && !rhythmCredit) return;
  if (change) selected = selected === 'yellow' ? 'blue' : 'yellow';
  game.classList.remove('driving','tightening','miss','charging','soft-hit');
  void game.offsetWidth;
  if (fever) {
    if (!change && glassLeft()) strikeGlass(t,mouseChord);
    else timedAction(change,t,mouseChord);
  } else if (needsSwitch()) {
    wrongColor(change);
    if (rhythm) rhythm.fail(t);
    else mistakes++;
  } else {
    message('');
    if (change) pending = false;
    else if (glassLeft()) strikeGlass(t,false);
    else {
      advance();
      game.classList.add('driving');
    }
    if (rhythm) {
      if (rhythmCredit === .5) {
        game.classList.add('soft-hit');
        message('GOOD');
      }
      if (rhythm.hit(t)) score++;
    } else score = count;
  }
  render();
  if (!rhythm && !gameOver() && fever) drawFever();
}

function timedAction(change,t,mouseChord) {
  const active = fever.mode === 'fever';
  const beat = nearestBeat(t);
  const credit = active ? 0 : beatCredit(t,beat);
  const good = credit === .5;
  // While covered, either drill color is valid. Switches still use normal beat timing.
  const correct = !needsSwitch();
  if (!correct || !credit) fever.streak = 0;
  // Judge the drive at the displayed tempo. An off-beat penalty must not
  // consume a ready boost before the same click can activate it.
  const streak = correct && credit ? registerBeat(beat) : 0;
  if (correct && (active || credit)) pulseBeat(t, beat, good);
  if (mouseChord && boostReady()) changeFever(0,true);
  if (!correct) {
    finishHit(song.elapsedMs());
    const cleared = loseCharge(active ? rules.feverMissLoss : rules.missLoss);
    // Do not charge a second miss for the same protected beat when its window closes.
    if (cleared && credit) fever.judgedThrough = Math.max(fever.judgedThrough,beat);
    wrongColor(change,cleared);
  } else {
    if (good) game.classList.add('soft-hit');
    let offBeat = '';
    // After losing the extra bar, only a new successful beat can bring it back.
    if (streak === 1 && fever.mode === 'double' && fever.value === 100 && fever.extra === null) {
      fever.extra = 0;
    }
    if (active || (streak >= 2 && !boostReady())) {
      game.classList.add('charging');
      // Each distinct beat charges just one bar. The extra bar starts empty.
      if (active) changeFever(rules.feverGain);
      else if (fever.extra !== null) changeFever(rules.extraBeatGain * credit);
      else if (timedFast()) changeFever(rules.boostBeatGain * credit);
      else changeFever(Math.min(rules.beatGain * credit, rules.boostAt - fever.value));
    } else if (!credit) {
      offBeat = loseCharge(rules.offBeatLoss) ? ' · 추가 게이지 소멸' : ' · −' + rules.offBeatLoss + '%p';
    }
    const feedback = streak === 1 ? ' · 충전 준비' : streak > 1 ? ' · ' + streak + '연속' : '';
    if (change) {
      const points = pending && stage.colorOnBeat ? credit : 0;
      pending = false;
      score += points;
      if (good) message('색 변경 GOOD' + (points ? ' +' + points + '점' : '') + feedback);
      else if (active || credit) message((points ? '색 변경 +1점' : '색 변경 성공') + feedback);
      else message('색 변경 · 엇박' + offBeat);
    } else {
      advance();
      score += active ? 2 : 1 + credit;
      if (active) message('피버 +2점');
      else if (credit) message((good ? 'GOOD +1.5점' : '박자 성공 +2점') + feedback);
      else message('엇박 +1점' + offBeat);
      game.classList.add('driving');
    }
  }
}

// A single action keeps its original press time and target while we wait for a chord.
function cancelPress() {
  if (!pendingPress) return;
  clearTimeout(pendingPress.timer);
  pendingPress = null;
}
function commitPress() {
  if (!pendingPress) return;
  const {time,change} = pendingPress;
  cancelPress();
  input(change,time);
}
function pressControl(device, button, change) {
  if (!fever) return input(change);
  if (pendingPress && pendingPress.device !== device) commitPress();
  if (!song) return;
  if (!pendingPress) {
    pendingPress = {device,button,change,time:song.elapsedMs(),timer:setTimeout(commitPress,chordWindowMs)};
    return;
  }
  if (pendingPress.button === button) return;
  const {time} = pendingPress;
  cancelPress();
  // Mouse chords keep one drive, even on the drill. Arrow chords only accelerate.
  if (device === 'mouse') {
    input(false,time,true);
    return;
  }
  if (game.dataset.boostTrigger !== 'manual' || !syncClock(time) || fever.mode !== 'normal') return;
  if (!boostReady()) {
    message('1.5배속은 게이지 50%부터');
    return;
  }
  changeFever(0,true);
  drawFever();
  drawBeat(fever.time);
}
window.addEventListener('blur',cancelPress);
document.addEventListener('visibilitychange',() => { if (document.hidden) cancelPress(); });
document.onkeyup = e => {
  if (pendingPress?.device === 'keyboard' && pendingPress.button === e.code) commitPress();
};
game.oncontextmenu = e => e.preventDefault();
function pressPlayfield(e) {
  if (e.target.closest('#options, #options-button')) return;
  if (!options.hidden) {
    e.preventDefault();
    showOptions(false);
    return;
  }
  if (!isPlaying() || ![0,2].includes(e.button)) return;
  e.preventDefault();
  const change = e.button === 2 || (!singleColor() && !!e.target.closest('#swatch'));
  if (e.type === 'mousedown') {
    pressControl('mouse',e.button,change);
  } else {
    commitPress();
    input(change);
  }
}
// pointerdown fires only for the first mouse button. Use per-button mouse events
// for chords and keep touch/pen taps immediate.
game.onmousedown = pressPlayfield;
document.onmouseup = e => {
  if (pendingPress?.device === 'mouse' && pendingPress.button === e.button) commitPress();
};
game.onpointerdown = e => {
  if (e.pointerType !== 'mouse') pressPlayfield(e);
};
document.onkeydown = e => {
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (!options.hidden) {
    if (e.code === 'Escape') showOptions(false);
    return;
  }
  if (e.code === 'Escape') { menu(); return; }
  if (!isPlaying()) return;
  if ((fever || rhythm) && e.code === 'KeyP') {
    setGuideOption('gauge-position',game.dataset.gaugePosition === 'center' ? 'top' : 'center');
    return;
  }
  if (e.target === optionsButton) return;
  if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
    e.preventDefault();
    pressControl('keyboard',e.code,true);
  } else if (e.code === 'Space') {
    e.preventDefault();
    commitPress();
    input(false);
  }
};
menu();
