// Test-only: records its (stereo) input for N samples and posts it back.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.buf = null; this.port.onmessage = e => { this.n = e.data.n; this.buf = [new Float32Array(this.n), new Float32Array(this.n)]; this.i = 0; }; }
  process(inputs) {
    const inp = inputs[0];
    if (this.buf && inp && inp.length) {
      const n = inp[0].length;
      for (let k = 0; k < n && this.i < this.n; k++, this.i++) { this.buf[0][this.i] = inp[0][k]; this.buf[1][this.i] = (inp[1] || inp[0])[k]; }
      if (this.i >= this.n) { this.port.postMessage(this.buf); this.buf = null; }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
