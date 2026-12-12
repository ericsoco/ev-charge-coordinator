import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/svelte';
import LoaderSpinner from '../src/lib/LoaderSpinner.svelte';
import { SPINNER_CLASS } from '../src/lib/spinner';

describe('LoaderSpinner', () => {
  it('renders the shared ring inside a status region with the label', () => {
    const { container, getByRole, getByText } = render(LoaderSpinner, {
      props: { label: 'Loading messages…' },
    });
    const ring = container.querySelector(`div.${SPINNER_CLASS}`);
    expect(ring).not.toBeNull();
    expect(ring!.getAttribute('aria-hidden')).toBe('true');
    expect(getByRole('status')).not.toBeNull();
    expect(getByText('Loading messages…')).not.toBeNull();
  });

  it('omits the label slot when label is empty', () => {
    const { container, queryByText } = render(LoaderSpinner, { props: { label: '' } });
    expect(container.querySelector(`div.${SPINNER_CLASS}`)).not.toBeNull();
    expect(queryByText('Loading…')).toBeNull();
  });
});