import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from '@jest/globals';

import { DIALOG_OVERLAY_Z_INDEX } from '../../src/ui/dialog';
import { SELECT_CONTENT_Z_INDEX } from '../../src/ui/select';

// T172: on the web, Radix copies the Select content's z-index to its fixed wrapper. Inside a
// modal Dialog the listbox must sit above the Dialog overlay (z-50), or the overlay intercepts
// the press on an option (phone filter sheet).
describe('Select layer', () => {
  it('stacks the listbox above the dialog overlay', () => {
    expect(SELECT_CONTENT_Z_INDEX).toBeGreaterThan(DIALOG_OVERLAY_Z_INDEX);
  });

  // T191: the web primitive renders our content inside Radix's own content element, so the
  // z-index on our content never reaches Radix's fixed wrapper; a global rule must set it.
  it('sets the Radix popper wrapper z-index to the listbox level in global.css', () => {
    const css = readFileSync(join(__dirname, '../../global.css'), 'utf8');
    const rule = /\[data-radix-popper-content-wrapper\]\s*\{([^}]*)\}/.exec(css);
    expect(rule).not.toBeNull();
    expect(rule?.[1]).toContain(`z-index: ${SELECT_CONTENT_Z_INDEX}`);
  });
});
