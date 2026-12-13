(() => {
  const frame = document.getElementById('composition');
  const playback = document.getElementById('playback');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');

  // Keep the template's authored viewport even when the studio panel is small.
  function fit() {
    const ratio = innerWidth / innerHeight;
    const [width, height] = ratio < 0.8 ? [1080, 1920] : ratio > 1.25 ? [1920, 1080] : [1080, 1080];
    const scale = Math.min(innerWidth / width, innerHeight / height);
    frame.width = width;
    frame.height = height;
    frame.style.transform = 'scale(' + scale + ') translate(-50%, -50%)';
  }
  fit();
  window.addEventListener('resize', fit);

  window.addEventListener('load', () => {
    const player = frame.contentWindow?.releasePreview;
    if (!player) return;
    let paused = motion.matches;
    let time = paused ? 1.4 : 0;
    let previous, handle;

    function tick(now) {
      time = (time + Math.max(0, now - previous) / 1000) % player.duration;
      previous = now;
      player.seek(time);
      handle = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(handle);
      playback.textContent = paused ? 'Воспроизвести' : 'Пауза';
      player.seek(time);
      if (!paused && !document.hidden) {
        previous = performance.now();
        handle = requestAnimationFrame(tick);
      }
    }
    playback.addEventListener('click', () => {
      paused = !paused;
      sync();
    });
    motion.addEventListener('change', () => {
      if (motion.matches) {
        paused = true;
        time = 1.4;
        sync();
      }
    });
    document.addEventListener('visibilitychange', sync);
    sync();
    document.querySelector('.fallback').setAttribute('aria-hidden', 'true');
    document.body.classList.add('is-ready');
    playback.hidden = false;
  }, { once: true });
})();
