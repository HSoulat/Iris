import type { HomeSectionKey } from '@iris/api-client';
import type { BandTone } from '../../ui/band';

/**
 * Band tone of a home section (design system bands): the tone follows the content, never the
 * position, so any owner order gives the same result. Sections that show cards (class rows,
 * teacher chips, news, pass offers) sit on `surface`; the flat "no classes" empty state, which
 * is text only, sits on `section`.
 */
export function homeSectionTone(key: HomeSectionKey, opts: { noClasses?: boolean } = {}): BandTone {
  return key === 'upcoming_classes' && opts.noClasses ? 'section' : 'surface';
}
