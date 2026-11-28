// Expo app configuration. `app.json` stays the base config (Expo passes its `expo` block in as
// `config`); this file only fails the build when a source-code offer setting is invalid, so no
// build path (web export, dev server, Android prebuild/run) can ship a wrong source link
// (feature 006).
const { SourceConfigError, readSourceSettings } = require('./source-config');

module.exports = ({ config }) => {
  try {
    readSourceSettings(process.env);
  } catch (error) {
    if (error instanceof SourceConfigError) {
      throw new Error(
        `Invalid ${error.variable}: ${error.reason}. ` +
          'See docs/operations/configuration.md#source-code-offer.',
        { cause: error },
      );
    }
    throw error;
  }
  return config;
};
