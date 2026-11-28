/** Class levels (owner only; feature 002, T109). The section guard keeps professors out. */
import { Link } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { LevelsEditor } from '../../../../src/features/planning/levels-editor';

export default function ClassLevelsScreen() {
  const { t } = useTranslation();
  return (
    <View className="gap-4">
      <Link href="/admin/schedule" className="text-primary">
        {t('levels.back')}
      </Link>
      <LevelsEditor />
    </View>
  );
}
