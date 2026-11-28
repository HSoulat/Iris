import { beforeAll, describe, expect, it, jest } from '@jest/globals';
import { fireEvent, render, screen, within } from '@testing-library/react-native';

import { HomeTab } from '../../src/features/appearance/home-tab';
import { initI18n } from '../../src/i18n';
import { setLanguage } from '../../src/preferences/language';
import type { KeyValueStorage } from '../../src/preferences/storage';

// Feature 005 (T061, US4 AS5): the introduction is always first and cannot be moved or hidden.
jest.mock('../../src/ui/select', () => jest.requireActual('./support/fake-select'));

const memory: KeyValueStorage = { getItem: () => null, setItem: () => undefined };

beforeAll(async () => {
  await initI18n();
  setLanguage('en', memory);
});

describe('home page tab', () => {
  it('shows the introduction as a fixed first row and the sections as reorderable', async () => {
    await render(
      <HomeTab
        sections={[
          { key: 'teachers', visible: true },
          { key: 'upcoming_classes', visible: true },
          { key: 'news', visible: false },
          { key: 'practical_info', visible: true },
        ]}
        onChange={jest.fn()}
      />,
    );
    const introduction = screen.getByTestId('introduction-row');
    expect(within(introduction).getByText('Introduction')).toBeTruthy();
    expect(
      within(introduction).getByText('Always first: it holds the main link to the schedule.'),
    ).toBeTruthy();
    expect(within(introduction).queryByRole('button')).toBeNull();
    expect(within(introduction).queryByRole('switch')).toBeNull();

    expect(screen.getByLabelText('Move Teachers up')).toBeDisabled();
    expect(screen.getByLabelText('Show Latest news')).toBeTruthy();
  });

  it('lists the next-class section with its label and lets it move and hide (T183)', async () => {
    const onChange = jest.fn();
    await render(
      <HomeTab
        sections={[
          { key: 'next_class', visible: true },
          { key: 'upcoming_classes', visible: true },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByText('Your next class')).toBeTruthy();
    expect(screen.getByLabelText('Move Your next class up')).toBeDisabled();
    expect(screen.getByLabelText('Show Your next class')).toBeChecked();
    await fireEvent(screen.getByLabelText('Show Your next class'), 'onCheckedChange', false);
    expect(onChange).toHaveBeenCalledWith([
      { key: 'next_class', visible: false },
      { key: 'upcoming_classes', visible: true },
    ]);
  });

  it('hides practical_info and keeps it in the saved list (feature 010 T090)', async () => {
    const onChange = jest.fn();
    await render(
      <HomeTab
        sections={[
          { key: 'teachers', visible: true },
          { key: 'news', visible: true },
          { key: 'practical_info', visible: false },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.queryByText('Practical information')).toBeNull();
    expect(screen.queryByLabelText('Show Practical information')).toBeNull();
    fireEvent.press(screen.getByLabelText('Move Latest news up'));
    expect(onChange).toHaveBeenCalledWith([
      { key: 'news', visible: true },
      { key: 'teachers', visible: true },
      { key: 'practical_info', visible: false },
    ]);
  });

  it('lists the 4 sections including pricing, which can be hidden (FR-049)', async () => {
    await render(
      <HomeTab
        sections={[
          { key: 'upcoming_classes', visible: true },
          { key: 'teachers', visible: true },
          { key: 'pricing', visible: true },
          { key: 'news', visible: true },
        ]}
        onChange={jest.fn()}
      />,
    );
    expect(screen.getByLabelText('Show Pricing')).toBeTruthy();
    expect(screen.getByLabelText('Move Pricing up')).toBeTruthy();
  });

  it('writes the number of classes on the upcoming-classes entry (feature 010 T099)', async () => {
    const onChange = jest.fn();
    await render(
      <HomeTab
        sections={[
          { key: 'upcoming_classes', visible: true },
          { key: 'news', visible: true },
        ]}
        onChange={onChange}
      />,
    );
    expect(screen.getByText('Number of classes')).toBeTruthy();
    await fireEvent.press(screen.getByTestId('home-class-count-option-8'));
    expect(onChange).toHaveBeenCalledWith([
      { key: 'upcoming_classes', visible: true, count: 8 },
      { key: 'news', visible: true },
    ]);
  });

  it('keeps the count when the section moves or is hidden', async () => {
    const onChange = jest.fn();
    await render(
      <HomeTab
        sections={[
          { key: 'news', visible: true },
          { key: 'upcoming_classes', visible: true, count: 3 },
        ]}
        onChange={onChange}
      />,
    );
    await fireEvent.press(screen.getByLabelText('Move Upcoming classes up'));
    expect(onChange).toHaveBeenCalledWith([
      { key: 'upcoming_classes', visible: true, count: 3 },
      { key: 'news', visible: true },
    ]);
  });
});
