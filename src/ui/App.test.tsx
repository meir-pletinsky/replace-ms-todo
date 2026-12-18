import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { axe } from 'vitest-axe';
import { renderApp } from '../test/renderApp';

const openList = async (
  harness: Awaited<ReturnType<typeof renderApp>>,
  name: string,
): Promise<void> => {
  const nav = screen.getByRole('navigation');
  await harness.user.click(within(nav).getByRole('button', { name: new RegExp(`^${name}`) }));
  await screen.findByRole('heading', { level: 1, name });
};

describe('accessibility', () => {
  it('has no accessibility violations on the main views', async () => {
    const harness = await renderApp();
    await screen.findByText('Buy groceries');
    expect(await axe(harness.container)).toHaveNoViolations();
    for (const name of ['Important', 'Planned', 'Completed', 'My Tasks']) {
      await openList(harness, name);
      expect(await axe(harness.container)).toHaveNoViolations();
    }
  });
});

describe('task actions', () => {
  it('adds, completes and stars a task, and the server reflects it', async () => {
    const harness = await renderApp();
    await openList(harness, 'Home');

    await harness.user.type(
      screen.getByRole('textbox', { name: 'Add a task' }),
      'Sweep floor{Enter}',
    );
    expect(await screen.findByText('Sweep floor')).toBeInTheDocument();
    await waitFor(() =>
      expect(harness.server.getTasksSnapshot('list-home').map((task) => task.title)).toContain(
        'Sweep floor',
      ),
    );

    await harness.user.click(
      screen.getByRole('checkbox', { name: 'Mark “Sweep floor” as completed' }),
    );
    await waitFor(() => {
      const stored = harness.server
        .getTasksSnapshot('list-home')
        .find((task) => task.title === 'Sweep floor');
      expect(stored?.status).toBe('completed');
    });

    await harness.user.click(
      screen.getByRole('button', { name: 'Open details for “Fix the leaking tap”' }),
    );
    await harness.user.click(
      screen.getAllByRole('button', {
        name: 'Mark “Fix the leaking tap” as important',
      })[0] as HTMLElement,
    );
    await waitFor(() =>
      expect(harness.server.getTasksSnapshot('list-home').map((task) => task.title)).toContain(
        '⭐ Fix the leaking tap',
      ),
    );
  });
});
