// Each HyperFrames scene owns #root and its styles. Mount just the active
// template and drive its original paused timeline from the preview clock.
(() => {
  // Leave the parent fallback visible if a static dependency failed to load.
  if (!window.gsap || typeof initScenes === 'undefined') return;
  const scenes = Array.from(document.querySelectorAll('template'));
  const stage = document.querySelector('main');
  const last = scenes.at(-1);
  let active, timeline;
  function seek(seconds) {
    const index = scenes.findLastIndex(scene => Number(scene.dataset.start) <= seconds);
    const scene = scenes[index];
    if (active !== scene) {
      timeline?.kill();
      stage.replaceChildren(scene.content.cloneNode(true));
      initScenes[index]();
      timeline = window.__timelines[scene.id];
      active = scene;
    }
    timeline.time(seconds - Number(scene.dataset.start), false);
  }
  seek(1.4);
  window.releasePreview = {
    duration: Number(last.dataset.start) + Number(last.dataset.duration),
    seek,
  };
})();
