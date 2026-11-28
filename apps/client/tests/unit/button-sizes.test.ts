import { describe, expect, it } from '@jest/globals';

import { buttonTextVariants, buttonVariants } from '../../src/ui/button';

// Feature 010 (T124): the `lg` size is the hero call to action, 48 px tall, 16 px semibold.
describe('Button size lg', () => {
  it('is 48 px tall', () => {
    expect(buttonVariants({ size: 'lg' })).toContain('h-12');
  });

  it('sets its label to text-base semibold', () => {
    const text = buttonTextVariants({ size: 'lg' });
    expect(text).toContain('text-base');
    expect(text).toContain('font-semibold');
  });

  it('leaves the other sizes untouched', () => {
    expect(buttonTextVariants({ size: 'default' })).not.toContain('text-base');
  });
});
