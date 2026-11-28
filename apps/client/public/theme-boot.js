// Applies the stored theme and language before the bundle runs (FR-039; CSP forbids inline).
// Sets the class Uniwind adopts. Automatic resolves the device theme to light/dark, because
// Uniwind always keeps the resolved class on <html>; a different boot value would flip later.
(function () {
  var root = document.documentElement;
  var appearance = 'system';
  var language = 'fr';
  // Server-side include data block (research R9): read, never fetched, never executed.
  var boot = null;
  try {
    var block = document.getElementById('iris-boot');
    var parsed = block && JSON.parse(block.textContent || '');
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.secondaryLanguageEnabled === 'boolean'
    ) {
      boot = parsed;
      // Read by the settings store so it does not parse the block again.
      globalThis.__IRIS_BOOT__ = parsed;
      // The served title is the build placeholder; show the studio name before React's <Head>.
      if (typeof parsed.studioName === 'string' && parsed.studioName) {
        document.title = parsed.studioName;
      }
    }
  } catch {
    // Missing or malformed: neutral start screen, the app fetches the settings.
  }
  try {
    appearance = localStorage.getItem('iris.appearance') || 'system';
    language = localStorage.getItem('iris.language') || 'fr';
  } catch {
    // Private mode: defaults.
  }
  if (appearance !== 'light' && appearance !== 'dark') appearance = 'system';
  if (language !== 'en' || (boot && !boot.secondaryLanguageEnabled)) language = 'fr';
  root.classList.remove('light', 'dark');
  if (appearance === 'system') {
    var dark = false;
    try {
      dark = !!(typeof globalThis.matchMedia === 'function' && globalThis.matchMedia('(prefers-color-scheme: dark)').matches);
    } catch {
      // No matchMedia: light.
    }
    root.classList.add(dark ? 'dark' : 'light');
    root.style.colorScheme = 'light dark';
  } else {
    root.classList.add(appearance);
    root.style.colorScheme = appearance;
  }
  root.lang = language;
})();
