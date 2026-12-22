// Capture one mono turn. Flush the last short block before acknowledging stop.
class PcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.samples = new Int16Array(1024);
    this.offset = 0;
    this.stopped = false;
    this.port.onmessage = () => {
      this.stopped = true;
      this.flush();
      this.port.postMessage('end');
    };
  }
  flush() {
    if (!this.offset) return;
    const chunk = this.samples.slice(0, this.offset);
    this.port.postMessage(chunk.buffer, [chunk.buffer]);
    this.offset = 0;
  }
  process(inputs) {
    if (this.stopped) return false;
    const mono = inputs[0]?.[0];
    if (mono)
      for (const value of mono) {
        this.samples[this.offset++] = Math.max(-32768, Math.min(32767, value * 32768));
        if (this.offset === this.samples.length) this.flush();
      }
    return true;
  }
}
registerProcessor('pcm-capture', PcmCapture);
