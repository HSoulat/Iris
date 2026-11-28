// Plain Expo preset: Uniwind needs no Babel plugin (plan, Structure Decision).
module.exports = function (api) {
  api.cache(true);
  return { presets: ['babel-preset-expo'] };
};
