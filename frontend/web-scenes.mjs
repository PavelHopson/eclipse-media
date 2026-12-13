import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Only compile the checked-in HyperFrames templates. Never consume a draft,
// queue entry or URL as a source of executable code.
const scenes = ['scene-signal', 'scene-inputs', 'scene-pipeline', 'scene-quality', 'scene-close'];

export function buildWebScenes(studio) {
  const host = readFileSync(join(studio, 'index.html'), 'utf8');
  const runtime = host.match(/<script\s+src="vendor\/gsap-3\.14\.2\.min\.js"\s+integrity="sha384-[\w+/=]+"\s+crossorigin="anonymous"\s*><\/script>/)?.[0];
  if (!runtime) throw new Error('Missing integrity-checked GSAP runtime');

  const templates = [], factories = [];
  let duration = 0;
  for (const id of scenes) {
    const slot = host.match(new RegExp('<div[^>]*id="' + id + '-slot"[^>]*>'))?.[0];
    const start = Number(slot?.match(/data-start="(\d+)"/)?.[1]);
    const length = Number(slot?.match(/data-duration="(\d+)"/)?.[1]);
    const source = readFileSync(join(studio, 'compositions', id + '.html'), 'utf8');
    const parts = source.match(/<template>([\s\S]*?)<script>([\s\S]*?)<\/script>\s*<\/template>/);
    if (!parts || start !== duration || !(length > 0) || !parts[1].includes('data-composition-id="' + id + '"')
        || /<script|\son\w+=|javascript:/i.test(parts[1]) || !parts[2].includes("window.__timelines['" + id + "'] = tl")) {
      throw new Error('Invalid release scene: ' + id);
    }
    templates.push('<template id="' + id + '" data-start="' + start + '" data-duration="' + length + '">' + parts[1] + '</template>');
    factories.push('() => {' + parts[2] + '}');
    duration += length;
  }
  const html = [
    '<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>Eclipse Release Signal</title>',
    '<style>body{margin:0;overflow:hidden;background:#030405}',
    // Reserve room below the copy and away from the playback control.
    '@media (aspect-ratio: 1/1) { #root .hero-copy { transform: translateY(-12vw) }',
    '#root .orbit { left: 8vw; bottom: 7vw; width: 23vw } }</style>', runtime,
    '</head><body><main></main>', ...templates,
    '<script src="web-scenes.js"></script><script src="web-stage.js"></script></body></html>',
  ].join('\n');

  const script = 'const initScenes = [' + factories.join(',\n') + '];\n';
  return { html, script };
}
