import type { MicrophoneLease } from './microphone.ts';

// This view owns a cloned microphone lease, never the recognizer's track.
// Its samples and animation frames stay outside React's render cycle.
export function showSpeechWaveform(
  canvas: HTMLCanvasElement,
  acquireMicrophone: () => Promise<MicrophoneLease>,
) {
  let stopped = false;
  let lease: MicrophoneLease | null = null;
  let audio: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let frame = 0;
  let lastFrame = 0;
  let energy = 0;
  let color = '';
  let theme = '';
  const context = canvas.getContext('2d');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

  function stop() {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    source?.disconnect();
    lease?.release();
    lease = null;
    void audio?.close().catch(() => {});
    context?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.dataset.energy = '0';
  }

  async function start() {
    if (!context || typeof AudioContext === 'undefined') return;
    lease = await acquireMicrophone();
    if (stopped) {
      lease.release();
      lease = null;
      return;
    }
    audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 1024;
    const silentOutput = audio.createGain();
    silentOutput.gain.value = 0;
    source = audio.createMediaStreamSource(lease.stream);
    source.connect(analyser);
    analyser.connect(silentOutput);
    silentOutput.connect(audio.destination);
    await audio.resume();
    if (stopped) return;
    const samples = new Float32Array(analyser.fftSize);

    function draw(now: number) {
      if (stopped || !context) return;
      frame = requestAnimationFrame(draw);
      if (now - lastFrame < (reducedMotion.matches ? 120 : 30)) return;
      lastFrame = now;
      const ratio = Math.min(devicePixelRatio || 1, 1.5);
      const width = Math.round(canvas.clientWidth * ratio);
      const height = Math.round(canvas.clientHeight * ratio);
      if (!width || !height) return;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const currentTheme = document.documentElement.dataset.theme || 'light';
      if (currentTheme !== theme) {
        theme = currentTheme;
        color = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
      }
      analyser.getFloatTimeDomainData(samples);
      const rms = Math.sqrt(
        samples.reduce((total, sample) => total + sample * sample, 0) / samples.length,
      );
      const measuredEnergy = Math.min(1, rms * 8);
      energy += (measuredEnergy - energy) * (measuredEnergy > energy ? 0.6 : 0.18);
      canvas.dataset.energy = energy.toFixed(3);
      context.clearRect(0, 0, width, height);
      context.strokeStyle = color || '#cb6545';
      context.lineCap = 'round';
      context.lineJoin = 'round';
      const path = new Path2D();
      const points = 128;
      for (let index = 0; index < points; index++) {
        const sample = samples[Math.floor((index / (points - 1)) * (samples.length - 1))];
        const x = (index / (points - 1)) * width;
        const edge = Math.sin((index / (points - 1)) * Math.PI);
        const y = height / 2 + Math.max(-1, Math.min(1, sample * 5)) * height * 0.34 * edge;
        if (!index) path.moveTo(x, y);
        else path.lineTo(x, y);
      }
      for (const glow of [
        { blur: 25, width: 6, opacity: 0.04 + energy * 0.04 },
        { blur: 12, width: 2.5, opacity: 0.1 + energy * 0.08 },
        { blur: 3, width: 1.2, opacity: 0.3 + energy * 0.35 },
      ]) {
        context.shadowColor = color || '#cb6545';
        context.shadowBlur = glow.blur * ratio;
        context.lineWidth = glow.width * ratio;
        context.globalAlpha = glow.opacity;
        context.stroke(path);
      }
      context.globalAlpha = 1;
    }
    frame = requestAnimationFrame(draw);
    canvas.dataset.audio = 'live';
  }

  void start().catch(() => {
    canvas.dataset.audio = 'unavailable';
    stop();
  });
  return stop;
}
