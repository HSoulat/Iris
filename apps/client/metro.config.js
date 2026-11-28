// Metro configuration: the Expo defaults, wrapped by Uniwind so `global.css` (Tailwind 4 with
// light and dark theme variables) compiles for web and native.
const { getDefaultConfig } = require('expo/metro-config');
const { withUniwindConfig } = require('uniwind/metro');

const config = getDefaultConfig(__dirname);

module.exports = withUniwindConfig(config, {
  cssEntryFile: './global.css',
  dtsFile: './uniwind-types.d.ts',
});
