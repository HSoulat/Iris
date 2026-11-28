import { StyleSheet, Text, View } from 'react-native';

/**
 * Legacy page wrapper for screens not yet rebuilt on the design system. The header, footer,
 * and scrolling now come from the group layout (`PublicShell`), so this only spaces content.
 */
export function PublicPage({ children }: { children: React.ReactNode }) {
  return <View style={styles.content}>{children}</View>;
}

export function ResourceMessage({ title, message }: { title: string; message: string }) {
  return (
    <View accessibilityLiveRegion="polite" style={styles.message}>
      <Text accessibilityRole="header" style={styles.heading}>
        {title}
      </Text>
      <Text>{message}</Text>
    </View>
  );
}

export function HtmlText({ html }: { html: string }) {
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|blockquote)>/gi, '\n\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'");

  return <Text style={styles.body}>{text.trim()}</Text>;
}

export const styles = StyleSheet.create({
  page: {
    alignSelf: 'center',
    flexGrow: 1,
    maxWidth: 960,
    padding: 24,
    width: '100%',
  },
  brand: {
    fontSize: 28,
    fontWeight: '700',
    marginBottom: 16,
  },
  navigation: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 20,
    marginBottom: 28,
  },
  content: {
    gap: 20,
  },
  message: {
    gap: 8,
    paddingVertical: 20,
  },
  heading: {
    fontSize: 24,
    fontWeight: '600',
  },
  body: {
    fontSize: 16,
    lineHeight: 25,
  },
  card: {
    borderRadius: 10,
    borderWidth: 1,
    gap: 8,
    padding: 16,
  },
  title: {
    fontSize: 19,
    fontWeight: '600',
  },
  muted: {
    fontSize: 14,
  },
});
