/**
 * SuggestionCard — an amended image prompt cannot be accepted over its limit.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { SuggestionCard } from '@/components/characters/optimizer/components/SuggestionCard';
import type { OptimizerSuggestion } from '@/components/characters/optimizer/types';

function renderEditing(overrides: Partial<OptimizerSuggestion>) {
  const onEdit = jest.fn();
  const suggestion: OptimizerSuggestion = {
    id: 's-1', field: 'physicalDescription', subId: 'mediumPrompt', currentValue: '', proposedValue: 'auburn hair',
    rationale: 'r', significance: 0.5, memoryExcerpts: [], ...overrides,
  };
  render(<SuggestionCard suggestion={suggestion} onAccept={jest.fn()} onReject={jest.fn()} onEdit={onEdit} index={0} total={1} />);
  fireEvent.click(screen.getByRole('button', { name: /Edit & Accept/ }));
  return { onEdit, box: screen.getByRole('textbox'), accept: screen.getByRole('button', { name: 'Accept Amended Version' }) };
}

describe('SuggestionCard length limit', () => {
  it('counts an image prompt and refuses it over the limit', () => {
    const { onEdit, box, accept } = renderEditing({});
    expect(screen.getByText('11/500')).toBeInTheDocument();

    fireEvent.change(box, { target: { value: 'a'.repeat(501) } });
    expect(accept).toBeDisabled();

    fireEvent.change(box, { target: { value: 'a'.repeat(500) } });
    fireEvent.click(accept);
    expect(onEdit).toHaveBeenCalledWith('a'.repeat(500));
  });

  it('sets no limit on a field without one', () => {
    const { box, accept } = renderEditing({ subId: 'fullDescription' });
    fireEvent.change(box, { target: { value: 'a'.repeat(5000) } });
    expect(accept).toBeEnabled();
    expect(screen.queryByText(/\/\d+$/)).not.toBeInTheDocument();
  });
});
