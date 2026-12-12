// Spec 145 (D-180): the browser's dictation recorder, an AudioWorklet served from the page's own origin (CSP script-src
// 'self'). It mixes the microphone to mono, resamples it to 16 kHz by averaging (a box filter, enough for speech) and posts
// 16-bit samples to the page every 100 ms. The page sends them to this JHarness only; nothing else hears them.
"use strict";

class JHarnessDictation extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000; // input samples per output sample
    this.pos = 0;
    this.sum = 0;
    this.n = 0;
    this.out = new Int16Array(1600);
    this.len = 0;
    this.port.onmessage = e => { if (e.data === "flush") this.flush(); };
  }

  flush() {
    if (this.len > 0) {
      const part = this.out.slice(0, this.len);
      this.port.postMessage(part.buffer, [part.buffer]);
      this.len = 0;
    }
  }

  process(inputs) {
    const input = inputs[0];
    if (input && input.length && input[0]) {
      const channels = input.length;
      const frames = input[0].length;
      for (let i = 0; i < frames; i++) {
        let s = 0;
        for (let c = 0; c < channels; c++) s += input[c][i];
        this.sum += s / channels;
        this.n++;
        this.pos += 1;
        if (this.pos >= this.step) {
          this.pos -= this.step;
          const v = Math.max(-1, Math.min(1, this.sum / this.n));
          this.sum = 0;
          this.n = 0;
          this.out[this.len++] = v < 0 ? v * 0x8000 : v * 0x7fff;
          if (this.len === this.out.length) this.flush();
        }
      }
    }
    return true;
  }
}

registerProcessor("jharness-dictation", JHarnessDictation);
