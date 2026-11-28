// Jest transform for this TypeScript-only package (the client uses jest-expo instead).
module.exports = {
  presets: ['@babel/preset-typescript'],
  plugins: ['@babel/plugin-transform-modules-commonjs'],
};
