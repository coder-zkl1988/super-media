import { useEffect, useRef, useState } from "react";
import { upload, type Uploaded } from "./api";
import { ErrorNote } from "./ui";

/** 把解码好的声音写成单声道 16 位的 WAV。浏览器录出来的是 webm，本地服务会把它当成视频，转成 WAV 再传。 */
export function toWav(buffer: AudioBuffer): Blob {
  const rate = buffer.sampleRate;
  const length = buffer.length;
  const mono = new Float32Array(length);
  for (let c = 0; c < buffer.numberOfChannels; c += 1) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < length; i += 1) mono[i]! += data[i]! / buffer.numberOfChannels;
  }
  const out = new DataView(new ArrayBuffer(44 + length * 2));
  const ascii = (at: number, s: string) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  ascii(0, "RIFF");
  out.setUint32(4, 36 + length * 2, true);
  ascii(8, "WAVE");
  ascii(12, "fmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, rate, true);
  out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  ascii(36, "data");
  out.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i += 1) out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, mono[i]!)) * 0x7fff, true);
  return new Blob([out.buffer], { type: "audio/wav" });
}

/** 用麦克风录一段，录完转成 WAV 传到本机。最长 limit 秒，到点自动停。 */
export function Recorder({ onDone, limit = 60, label = "开始录音" }: { onDone: (saved: Uploaded) => void; limit?: number; label?: string }) {
  const [state, setState] = useState<"idle" | "recording" | "saving">("idle");
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<{ message: string } | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    },
    [],
  );
  const stop = () => recorder.current?.state === "recording" && recorder.current.stop();
  const start = async () => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return setError({ message: "这个浏览器不能录音。换一个新版的 Chrome、Edge 或 Safari，或者直接上传录好的文件。" });
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch {
      return setError({ message: "没拿到麦克风。看看浏览器地址栏旁边是不是拦下了麦克风权限。" });
    }
    const chunks: Blob[] = [];
    const made = new MediaRecorder(stream);
    recorder.current = made;
    made.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    made.onstop = () => {
      if (timer.current) window.clearInterval(timer.current);
      stream.getTracks().forEach((t) => t.stop());
      setState("saving");
      void (async () => {
        try {
          const context = new AudioContext();
          const decoded = await context.decodeAudioData(await new Blob(chunks, { type: made.mimeType }).arrayBuffer());
          void context.close();
          if (decoded.duration < 1) throw new Error("录得太短了，至少一秒。");
          onDone(await upload(toWav(decoded)));
        } catch (e) {
          setError({ message: e instanceof Error ? e.message : String(e) });
        } finally {
          setState("idle");
        }
      })();
    };
    made.start();
    setSeconds(0);
    setState("recording");
    const began = Date.now();
    timer.current = window.setInterval(() => {
      const passed = Math.floor((Date.now() - began) / 1000);
      setSeconds(passed);
      if (passed >= limit) stop();
    }, 250);
  };
  return (
    <div className="stack" style={{ gap: 4 }}>
      {state === "recording" ? (
        <button type="button" className="btn primary sm" onClick={stop}>
          <span className="dot bad" aria-hidden="true" /> 录音中 {seconds} 秒，点这里停
        </button>
      ) : (
        <button type="button" className="btn sm" disabled={state === "saving"} onClick={() => void start()}>
          {state === "saving" ? "正在存…" : label}
        </button>
      )}
      <ErrorNote error={error} />
    </div>
  );
}
