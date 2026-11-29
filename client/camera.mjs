export class CanvasCamera {
  constructor(svg, onChange = () => {}) {
    this.svg = svg;
    this.onChange = onChange;
    this.current = {
      x: 0,
      y: 0,
      width: 1100,
      height: 660,
    };
    this.target = this.current;
    this.frame = null;
  }
  draw() {
    const b = this.current;
    this.svg.setAttribute('viewBox', `${b.x} ${b.y} ${b.width} ${b.height}`);
    this.onChange();
  }
  setBounds(bounds, animate = false) {
    this.target = bounds;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!animate || reduced || !window.requestAnimationFrame) {
      if (this.frame !== null) window.cancelAnimationFrame?.(this.frame);
      this.frame = null;
      this.current = {
        ...bounds,
      };
      this.draw();
      return;
    }
    if (this.frame !== null) return;
    let last = performance.now();
    const tick = (now) => {
      const blend = 1 - Math.exp(-Math.max(1, now - last) / 105);
      last = now;
      let remaining = 0;
      for (const key of ['x', 'y', 'width', 'height']) {
        this.current[key] += (this.target[key] - this.current[key]) * blend;
        remaining = Math.max(remaining, Math.abs(this.target[key] - this.current[key]));
      }
      if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || remaining < 0.15) {
        this.current = {
          ...this.target,
        };
        remaining = 0;
      }
      this.draw();
      this.frame = remaining ? window.requestAnimationFrame(tick) : null;
    };
    this.frame = window.requestAnimationFrame(tick);
  }
}
