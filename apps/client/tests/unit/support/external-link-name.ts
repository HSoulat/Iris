/**
 * Matches the accessible name of a web `ExternalLink` ("<label>, <opens externally hint>").
 * The web anchor is a raw DOM element that carries only `data-testid`, which RNTL's
 * `getByTestId` does not read, so tests query it by this name.
 */
export function externalLinkName(label: string): RegExp {
  return new RegExp(`^${label.replace(/[.*+?^${'$'}{}()|[\]\\]/g, '\\$&')}, `);
}
