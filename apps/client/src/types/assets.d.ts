// Side-effect stylesheet imports (Uniwind's global.css). TypeScript 6 checks side-effect
// imports, and the declaration in expo/types comes from the gitignored expo-env.d.ts, which
// a fresh checkout (CI) doesn't have.
declare module '*.css';

// Metro resolves bundled font files to an asset module ID.
declare module '*.ttf' {
  const asset: number;
  export default asset;
}
