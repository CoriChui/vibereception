// Global test setup.
//
// Initializing the i18n instance here registers it as the default react-i18next
// instance for the whole suite, so components that call `useTranslation()` render
// real (English) copy instead of raw translation keys. In jsdom the detector
// resolves to `en` (no ?lang, empty localStorage, navigator.language = en-US).
import '@/lib/i18n';
