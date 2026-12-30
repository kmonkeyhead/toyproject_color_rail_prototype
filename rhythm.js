'use strict';

// The taps, input windows and spacing of the five actions share one schedule.
const rhythmTrack = {
  patternMs:[0,500,1000,1250,1500],
  cycleMs:2000
};

// Leave half a slow beat at each end of the guide, including across the loop.
const trackX = ms => 760 * (ms / rhythmTrack.cycleMs - 3/8);

class RhythmPattern {
  constructor(clock,preview,onMiss) {
    this.clock = clock;
    this.preview = preview;
    this.onMiss = onMiss;
    this.gauge = document.getElementById('gauge');
    this.progress = document.getElementById('rhythm-progress');
    this.cursor = document.getElementById('rhythm-cursor');
    const {patternMs,cycleMs} = rhythmTrack;
    const nextTwo = patternMs.slice(0,2).map(ms => cycleMs + ms);
    const marks = times => times.map(ms => 'M' + trackX(ms) + ' -42V42').join('');
    document.getElementById('rhythm-marks').setAttribute('d',marks(patternMs));
    document.getElementById('rhythm-preview-marks').setAttribute('d',marks(nextTwo));
    const row = document.getElementById('rhythm-cues');
    const template = row.querySelector('.rhythm-action');
    row.querySelectorAll('.rhythm-action').forEach(el => el.remove());
    template.setAttribute('class','rhythm-action');
    const makeIcons = (group,times) => times.map(ms => {
      const icon = template.cloneNode(true);
      icon.setAttribute('transform','translate(' + trackX(ms) + ' 0) scale(1.06)');
      group.append(icon);
      return icon;
    });
    // The last two icons preview the next cycle without adding input windows.
    this.actions = makeIcons(row,patternMs);
    this.cues = this.actions.concat(makeIcons(document.getElementById('rhythm-preview'),nextTwo));
    this.paused = false;
    this.waitForInput();
  }

  get due() { return this.first === null ? null : this.first + rhythmTrack.patternMs[this.next]; }

  waitForInput() {
    this.first = null;
    this.next = 0;
    this.frozenUntil = 0;
    this.drawnIndex = null;
    this.draw(0);
  }

  setPaused(paused) {
    if (paused === this.paused) return;
    this.paused = paused;
    if (paused) {
      this.clock.silence();
      this.gauge.dataset.rhythmState = 'hold';
    } else this.waitForInput();
  }

  fail(t,reason) {
    this.draw(t,true);
    this.frozenUntil = t + 650;
    this.clock.silence();
    this.onMiss(reason);
  }

  update(t) {
    if (this.paused || t < this.frozenUntil) return false;
    if (this.frozenUntil) this.waitForInput();
    if (this.first === null) return true;
    if (beatExpired(t,this.due)) {
      this.fail(t,'박자 놓침');
      return false;
    }
    this.draw(t);
    return true;
  }

  judgePress(t) {
    // Classify at press time, even if the previous animation frame was early.
    if (!this.update(t)) return 0;
    if (this.first === null) {
      // This press performs the first action. The next four follow the audio clock.
      this.first = this.clock.startPattern();
      return 1;
    }
    const credit = beatCredit(t,this.due);
    if (!credit) this.fail(t,'엇박');
    return credit;
  }

  hit(t) {
    const complete = ++this.next === this.actions.length;
    if (complete) {
      this.first += rhythmTrack.cycleMs;
      this.next = 0;
    }
    this.draw(t);
    return complete;
  }

  // Recompute only upcoming actions, since a switch on glass can change their order.
  showActions(index) {
    const upcoming = this.preview(this.cues.length - index);
    upcoming.forEach(({action,color,remaining},offset) => {
      const icon = this.cues[index + offset];
      icon.dataset.action = action;
      icon.dataset.color = color;
      icon.querySelector('text').textContent = remaining || '';
      if (!remaining) icon.querySelector('.rhythm-icon').setAttribute('href','#guide-' + action);
    });
  }

  draw(t,failed = false) {
    const {cycleMs,patternMs} = rhythmTrack;
    const waiting = this.first === null;
    let phase = waiting ? 0 : t - this.first;
    // Output latency can leave the audible clock just behind the first press.
    if (this.next === 1) phase = Math.max(0,phase);
    const wrapping = this.next === 0 && phase < -cycleMs/8 && !failed;
    if (wrapping) phase += cycleMs;
    const index = wrapping ? this.actions.length : this.next;
    const credit = failed ? 0 : waiting ? 1 : beatCredit(t,this.due);
    const scale = showBeatWindow(t,this.due ?? 0,credit);
    const state = failed ? 'miss' : waiting ? 'ready' : credit ? 'hit' : 'play';
    if (this.drawnIndex !== index || this.gauge.dataset.rhythmState !== state) {
      if (this.drawnIndex !== index && !failed) this.showActions(index);
      this.gauge.dataset.rhythmState = state;
      this.drawnIndex = index;
      this.actions.forEach((icon,i) => {
        const size = failed && i === index ? 1.3 : 1.06;
        icon.transform.baseVal.getItem(1).setScale(size,size);
        icon.classList.toggle('current',i === index && !!credit);
        icon.classList.toggle('failed',i === index && failed);
      });
    }
    if (credit) this.actions[index].transform.baseVal.getItem(1).setScale(scale,scale);
    const x = trackX(failed ? patternMs[index] : phase);
    this.cursor.setAttribute('transform','translate(' + x + ' 0)');
    this.progress.setAttribute('stroke-dasharray',(x + 380) / 760 + ' 1');
  }
}
