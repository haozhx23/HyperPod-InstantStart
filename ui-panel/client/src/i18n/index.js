import i18n from 'i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import { initReactI18next, useTranslation } from 'react-i18next';
import common from './msg/common';
import shell from './msg/shell';
import cluster from './msg/cluster';
import clusterStatus from './msg/clusterStatus';
import nodeGroups from './msg/nodeGroups';
import inference from './msg/inference';
import storage from './msg/storage';
import training from './msg/training';
import monitoring from './msg/monitoring';
import trainingHistory from './msg/trainingHistory';
// Namespaces of components that release-manifest.yaml removes by `paths`: the msg
// file is listed in the same feature's `paths`, and these lines carry its sentinel.
import fsxLustreConfig from './msg/fsxLustreConfig';
import verl from './msg/verl';
import managedInference from './msg/managedInference';

// Interface language: English (the source) or Simplified Chinese
// (developer-docs/I18N_GUIDE.md). The first visit follows the browser's language;
// the choice is then kept in localStorage. Text the backend sends (operation
// results, errors, kubectl/AWS output) is shown as the backend wrote it.

export const NS = {
  common,
  shell,
  cluster,
  clusterStatus,
  nodeGroups,
  inference,
  storage,
  training,
  monitoring,
  trainingHistory,
  fsxLustreConfig,
  verl,
  managedInference,
};

const pick = (lang) => Object.fromEntries(Object.entries(NS).map(([k, v]) => [k, v[lang]]));

export const LANGS = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: '简体中文' },
];
export const LANG_STORAGE_KEY = 'hyperpod_lang';

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: pick('en') }, zh: { translation: pick('zh') } },
    supportedLngs: ['en', 'zh'],
    nonExplicitSupportedLngs: true, // zh-CN, zh-TW → zh
    load: 'languageOnly',
    fallbackLng: 'en',
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: LANG_STORAGE_KEY,
      caches: ['localStorage'],
    },
    interpolation: { escapeValue: false }, // React escapes
  });

export const currentLang = () => (i18n.resolvedLanguage === 'zh' ? 'zh' : 'en');
/** BCP 47 tag for toLocaleString / Intl date formatting and <html lang>. */
export const localeTag = () => (currentLang() === 'zh' ? 'zh-CN' : 'en-US');

const syncHtmlLang = () => {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = currentLang() === 'zh' ? 'zh-CN' : 'en';
  }
};
syncHtmlLang();
i18n.on('languageChanged', syncHtmlLang);

export function useLang() {
  const { i18n: inst } = useTranslation();
  return inst.resolvedLanguage === 'zh' ? 'zh' : 'en';
}

export default i18n;
