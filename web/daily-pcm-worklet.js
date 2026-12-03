// デイリーの音声入力（ADR 028）。マイクの音を 16kHz・16bit の PCM にして、約 100ms ごとに渡す。
// 音はこのタブから音声認識（ElevenLabs）へ直接送り、Worker にも保存先にも置かない。
class Pcm16Chunker extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Int16Array(1600);
    this.length = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        const v = Math.max(-1, Math.min(1, channel[i]));
        this.buffer[this.length++] = v < 0 ? v * 0x8000 : v * 0x7fff;
        if (this.length === this.buffer.length) {
          this.port.postMessage(this.buffer.buffer.slice(0));
          this.length = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("pcm16-chunker", Pcm16Chunker);
