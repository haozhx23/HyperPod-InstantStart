/**
 * One namespace of interface text, English and Chinese side by side. English is the
 * source; src/i18n/__tests__/messages.test.js fails when the Chinese object has a
 * missing or extra key, or a different set of {{placeholders}}.
 */
export const bilingual = (en, zh) => ({ en, zh });

/**
 * A namespace assembled from several files, one sub-object per file:
 * combine({ panel, scaling }) → { en: { panel: …, scaling: … }, zh: { … } }.
 */
export const combine = (parts) => ({
  en: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.en])),
  zh: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.zh])),
});
