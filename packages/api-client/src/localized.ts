/**
 * Owner- and teacher-written content: a required French version and an optional English one
 * (FR-051, FR-052). The client shows English when the interface is English and English exists.
 */
export interface LocalizedText {
  fr: string;
  en: string | null;
}

export type Language = 'fr' | 'en';
