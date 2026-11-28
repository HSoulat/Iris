/**
 * Sample screen for the shared patterns (feature 007, T013): PageHeader, RecordList paged
 * through `usePagedList`, FormSection with FormField, and FormActions. Only the unit tests
 * (`tests/unit/ui-patterns.test.tsx`) render it; it is not routed.
 */
import { View } from 'react-native';

import { usePagedList, type CursorPage } from '../../features/admin/paged-list';
import { Button } from '../button';
import { FormActions, FormField, FormSection } from '../form-section';
import { Input } from '../input';
import { PageHeader } from '../page-header';
import { RecordList, type RecordColumn } from '../record-list';
import { StatusBadge } from '../status-badge';
import { Text } from '../text';

type Person = { id: string; name: string; status: 'active' | 'paused' };

const PAGES: Record<string, CursorPage<Person>> = {
  first: {
    items: [
      { id: '1', name: 'Alice', status: 'active' },
      { id: '2', name: 'Bob', status: 'paused' },
    ],
    page: { nextCursor: 'second' },
  },
  second: {
    items: [{ id: '3', name: 'Carol', status: 'active' }],
    page: { nextCursor: null },
  },
};

// Module-level so the identity is stable: a new identity restarts the list.
const fetchPage = async (cursor: string | undefined): Promise<CursorPage<Person>> =>
  PAGES[cursor ?? 'first'];

const COLUMNS: RecordColumn<Person>[] = [
  { key: 'name', header: 'Name', render: (p) => p.name },
  {
    key: 'status',
    header: 'Status',
    render: (p) => (
      <StatusBadge
        tone={p.status === 'active' ? 'success' : 'warning'}
        label={p.status === 'active' ? 'Active' : 'Paused'}
      />
    ),
  },
];

export function PatternsSample() {
  const paged = usePagedList<Person>(fetchPage);
  return (
    <View className="gap-6">
      <PageHeader
        title="Sample page"
        description="Sample description"
        actions={
          <Button>
            <Text>Add</Text>
          </Button>
        }
      />
      <RecordList<Person>
        columns={COLUMNS}
        rowKey={(p) => p.id}
        rowName={(p) => p.name}
        rowActions={(p) => [
          { key: 'edit', label: 'Edit', onPress: () => undefined },
          { key: 'delete', label: `Delete ${p.name}`, onPress: () => undefined, destructive: true },
        ]}
        paged={paged}
        emptyTitle="Nobody yet"
        errorKey="states.error"
      />
      <FormSection title="Details">
        <FormField
          testID="field-name"
          label="Name"
          help="Shown on the schedule"
          error="Name is required"
        >
          <Input value="" onChangeText={() => undefined} />
        </FormField>
      </FormSection>
      <FormActions onSave={() => undefined} onCancel={() => undefined} />
    </View>
  );
}
