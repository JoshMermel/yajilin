// ---- line colors: a preset palette, or one the player builds (the strip under "Color separate lines" in the settings)
import { PRESETS, CUSTOM, MIN_CUSTOM, MAX_CUSTOM, lightColors, resolvePalette, eyesOf, alikeMatrix } from './palettes.js';
import { $, store } from './dom.js';

const themeName = () => (document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light');
const pathColors = (settings) => resolvePalette(settings.palette, settings.custom, themeName());
/** What the board needs to color lines with the chosen palette, in the current theme. */
export function paletteOptions(settings) {
  const colors = pathColors(settings);
  return { pathColors: colors, pathAlike: alikeMatrix(colors, eyesOf(settings.palette)) };
}

/** Wire up the palette controls. Returns a function that redraws them (after the theme or the "color lines" switch changes). */
export function setupPaletteUI({ settings, board }) {
  function renderPaletteUI() {
    const custom = settings.palette === CUSTOM;
    $('palette-group').hidden = !settings.colorLines;
    $('setting-palette').value = settings.palette;
    $('palette-desc').textContent = custom ? 'Colors you pick yourself' : PRESETS.find((p) => p.id === settings.palette).desc;
    $('palette-custom').hidden = !custom;
    const strip = $('palette-strip');
    strip.replaceChildren();
    (custom ? settings.custom : pathColors(settings)).forEach((color, i, all) => {
      const sw = document.createElement('span');
      sw.className = 'swatch'; sw.style.background = color; sw.title = `Color ${i + 1}`;
      if (custom) {
        const input = document.createElement('input');
        input.type = 'color'; input.value = color; input.setAttribute('aria-label', `Color ${i + 1}`);
        input.addEventListener('input', () => { settings.custom[i] = input.value; sw.style.background = input.value; changeCustom(false); });   // live, and the picker stays open
        sw.append(input);
        if (all.length > MIN_CUSTOM) {
          const x = document.createElement('button');
          x.type = 'button'; x.className = 'swatch-x'; x.textContent = '×'; x.setAttribute('aria-label', `Remove color ${i + 1}`);
          x.addEventListener('click', () => { settings.custom.splice(i, 1); changeCustom(true); });
          sw.append(x);
        }
      }
      strip.append(sw);
    });
    $('palette-add').disabled = custom && settings.custom.length >= MAX_CUSTOM;
  }
  function changeCustom(redraw) {
    if (settings.custom) store.set('yj_pathCustom', JSON.stringify(settings.custom));
    board.setOptions(paletteOptions(settings));
    if (redraw) renderPaletteUI();
  }
  for (const p of [...PRESETS, { id: CUSTOM, name: 'Custom…' }]) $('setting-palette').add(new Option(p.name, p.id));
  $('setting-palette').addEventListener('change', (e) => {
    if (e.target.value === CUSTOM && !settings.custom) settings.custom = lightColors(settings.palette, null).slice(0, 8);   // start from what you were using
    settings.palette = e.target.value;
    store.set('yj_pathPalette', settings.palette);
    changeCustom(true);
  });
  $('palette-add').addEventListener('click', () => {
    settings.custom.push(PRESETS[0].light.find((c) => !settings.custom.includes(c)) || '#808080');
    changeCustom(true);
  });
  $('palette-reset').addEventListener('click', () => { settings.custom = PRESETS[0].light.slice(0, 8); changeCustom(true); });
  renderPaletteUI();
  return renderPaletteUI;
}
