'use client';

import React, { useEffect, useRef } from 'react';

export default function ZhaherBackdrop() {
  const bgRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const bgEl = bgRef.current;
    if (!bgEl) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const finePointer = window.matchMedia('(pointer: fine)').matches;

    let rafMove = 0;
    const onPointerMove = (e: PointerEvent) => {
      if (reducedMotion || !finePointer) return;
      if (rafMove) return;
      const x = e.clientX / window.innerWidth - 0.5;
      const y = e.clientY / window.innerHeight - 0.5;
      rafMove = window.requestAnimationFrame(() => {
        rafMove = 0;
        bgEl.style.setProperty('--px', x.toFixed(3));
        bgEl.style.setProperty('--py', y.toFixed(3));
      });
    };

    if (finePointer && !reducedMotion) {
      window.addEventListener('pointermove', onPointerMove, { passive: true });
    }

    return () => {
      if (finePointer && !reducedMotion) {
        window.removeEventListener('pointermove', onPointerMove);
      }
      if (rafMove) window.cancelAnimationFrame(rafMove);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    interface Star {
      x: number;
      y: number;
      r: number;
      phase: number;
      speed: number;
    }

    let stars: Star[] = [];
    let rafId = 0;
    let lastDraw = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      canvas.width = Math.max(1, Math.floor(w * dpr));
      canvas.height = Math.max(1, Math.floor(h * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const count = Math.min(64, Math.max(24, Math.floor((w * h) / 28000)));
      stars = Array.from({ length: count }, () => ({
        x: Math.random() * w,
        y: Math.random() * h,
        r: 0.8 + Math.random() * 1.5,
        phase: Math.random() * Math.PI * 2,
        speed: 0.0014 + Math.random() * 0.0022,
      }));
    };

    const draw = (ts: number) => {
      rafId = window.requestAnimationFrame(draw);
      if (document.hidden) return;
      const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
      if (!isDark) return;
      if (ts - lastDraw < 50) return; // ~20fps lightweight starfield
      lastDraw = ts;

      const w = canvas.clientWidth || window.innerWidth;
      const h = canvas.clientHeight || window.innerHeight;
      ctx.clearRect(0, 0, w, h);

      for (const s of stars) {
        const alpha = 0.25 + 0.65 * (0.5 + 0.5 * Math.sin(ts * s.speed + s.phase));
        ctx.fillStyle = `rgba(242, 245, 255, ${alpha.toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
    };

    resize();
    window.addEventListener('resize', resize, { passive: true });
    rafId = window.requestAnimationFrame(draw);

    return () => {
      window.removeEventListener('resize', resize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return (
    <div id="zh-bg" ref={bgRef} aria-hidden="true">
      <div className="dots" />
      <div className="glow" />
      <i className="shape sph s1">
        <b />
      </i>
      <i className="shape cube s2">
        <b />
      </i>
      <i className="shape sph s3">
        <b />
      </i>
      <i className="shape cube s4">
        <b />
      </i>
      <i className="shape sph s5">
        <b />
      </i>
      <i className="moon" />
      <canvas id="zh-stars" ref={canvasRef} />
    </div>
  );
}
