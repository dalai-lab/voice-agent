import React, { useEffect, useRef } from 'react';

export const VoiceWaveCanvas: React.FC = () => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let targetMouseX = -9999;
    let targetMouseY = -9999;
    let smoothMouseX = -9999;
    let smoothMouseY = -9999;
    let step = 0;
    let lastTime = performance.now();
    let animationFrameId: number;

    const resize = () => {
      const parent = canvas.parentElement;
      if (!parent) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = parent.clientWidth;
      height = parent.clientHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    window.addEventListener('resize', resize);
    resize();

    const handleMouseMove = (e: MouseEvent) => {
      const rect = canvas.getBoundingClientRect();
      targetMouseX = e.clientX - rect.left;
      targetMouseY = e.clientY - rect.top;
    };

    window.addEventListener('mousemove', handleMouseMove);

    const drawMinimalWaves = (dt: number) => {
      const isMobile = width < 640;
      const layers = isMobile ? 3 : 4;
      const points = isMobile ? 36 : 64;
      const spacingX = width / (points - 1);

      // Frame-rate independent slow drift (same calm speed on 60Hz and 120Hz+)
      step += dt * 0.00055;

      // Smoothly ease cursor position so mouse lift never snaps
      if (targetMouseX > -9000) {
        if (smoothMouseX < -9000) {
          smoothMouseX = targetMouseX;
          smoothMouseY = targetMouseY;
        } else {
          const ease = Math.min(1, dt * 0.005);
          smoothMouseX += (targetMouseX - smoothMouseX) * ease;
          smoothMouseY += (targetMouseY - smoothMouseY) * ease;
        }
      }

      const layerConfigs = [
        { yRatio: 0.64, amp: isMobile ? 18 : 30, speed: 0.85, freq: 0.055, alpha: 0.08, crest: 0.18 },
        { yRatio: 0.69, amp: isMobile ? 22 : 34, speed: 1.05, freq: 0.068, alpha: 0.11, crest: 0.24 },
        { yRatio: 0.74, amp: isMobile ? 16 : 26, speed: 1.25, freq: 0.08, alpha: 0.14, crest: 0.30 },
        { yRatio: 0.79, amp: isMobile ? 14 : 22, speed: 1.4, freq: 0.09, alpha: 0.10, crest: 0.20 },
      ];

      for (let i = 0; i < layers; i++) {
        const cfg = layerConfigs[i];
        const baseY = height * cfg.yRatio;
        const pts: Array<{ x: number; y: number }> = [];

        for (let j = 0; j < points; j++) {
          const x = j * spacingX;
          const distToMouse = Math.hypot(x - smoothMouseX, baseY - smoothMouseY);
          const mouseFactor = Math.max(0, 1 - distToMouse / 320);
          const smoothFactor = mouseFactor * mouseFactor * (3 - 2 * mouseFactor);
          const mouseLift = smoothFactor * -16;

          const w1 = Math.sin(j * cfg.freq + step * cfg.speed + i * 1.2) * cfg.amp;
          const w2 = Math.cos(j * (cfg.freq * 0.6) - step * (cfg.speed * 0.65) + i * 0.7) * (cfg.amp * 0.42);
          pts.push({ x, y: baseY + w1 + w2 + mouseLift });
        }

        // Smooth closed path for silky filled wave
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let j = 1; j < pts.length - 1; j++) {
          const midX = (pts[j].x + pts[j + 1].x) / 2;
          const midY = (pts[j].y + pts[j + 1].y) / 2;
          ctx.quadraticCurveTo(pts[j].x, pts[j].y, midX, midY);
        }
        const last = pts[pts.length - 1];
        ctx.lineTo(last.x, last.y);

        // Subtle orange crest highlight
        const crestGrad = ctx.createLinearGradient(0, 0, width, 0);
        crestGrad.addColorStop(0, 'rgba(255, 85, 0, 0)');
        crestGrad.addColorStop(0.25, `rgba(255, 105, 30, ${cfg.crest * 0.6})`);
        crestGrad.addColorStop(0.5, `rgba(255, 90, 20, ${cfg.crest})`);
        crestGrad.addColorStop(0.75, `rgba(255, 105, 30, ${cfg.crest * 0.6})`);
        crestGrad.addColorStop(1, 'rgba(255, 85, 0, 0)');
        ctx.strokeStyle = crestGrad;
        ctx.lineWidth = 1;
        ctx.stroke();

        // Close down to bottom and fill with vertical fade into #090A0F
        ctx.lineTo(width, height);
        ctx.lineTo(0, height);
        ctx.closePath();

        const fillGrad = ctx.createLinearGradient(0, baseY - cfg.amp, 0, height);
        fillGrad.addColorStop(0, `rgba(255, 85, 0, ${cfg.alpha})`);
        fillGrad.addColorStop(0.55, `rgba(234, 65, 20, ${cfg.alpha * 0.4})`);
        fillGrad.addColorStop(1, 'rgba(9, 10, 15, 0)');
        ctx.fillStyle = fillGrad;
        ctx.fill();
      }
    };

    const animate = (now: number) => {
      const dt = Math.min(50, Math.max(0, now - lastTime));
      lastTime = now;
      ctx.clearRect(0, 0, width, height);
      drawMinimalWaves(dt);
      animationFrameId = requestAnimationFrame(animate);
    };

    animationFrameId = requestAnimationFrame(animate);

    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('mousemove', handleMouseMove);
      cancelAnimationFrame(animationFrameId);
    };
  }, []);

  return (
    <canvas
      id="voiceWaveCanvas"
      ref={canvasRef}
      className="pointer-events-none absolute inset-0 h-full w-full z-0"
    />
  );
};
