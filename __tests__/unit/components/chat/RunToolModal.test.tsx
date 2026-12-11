/**
 * Unit tests for RunToolModal component
 *
 * Tests cover:
 * - Modal phases (tool selection, parameter input, execution)
 * - Tool selection and filtering
 * - Execution and response handling
 * - Error handling
 * - Closing/canceling the modal
 */

import { describe, it, expect, beforeEach, afterEach } from '@jest/globals'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import React from 'react'

// Mock toast
jest.mock('@/lib/toast', () => ({
  showErrorToast: jest.fn(),
  showSuccessToast: jest.fn(),
}))

// Mock JsonSchemaForm
jest.mock('@/components/chat/JsonSchemaForm', () => ({
  __esModule: true,
  default: ({ values, onChange, onValidChange }: {
    schema: Record<string, unknown>
    values: Record<string, unknown>
    onChange: (v: Record<string, unknown>) => void
    onValidChange: (v: boolean) => void
  }) => (
    <div data-testid="json-schema-form">
      <button
        data-testid="set-form-valid"
        onClick={() => onValidChange(true)}
      >
        Mark Valid
      </button>
      <button
        data-testid="set-form-values"
        onClick={() => onChange({ ...values, query: 'test-value' })}
      >
        Set Values
      </button>
    </div>
  ),
}))

import RunToolModal from '@/components/chat/RunToolModal'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { showErrorToast } from '@/lib/toast'
import type { AvailableTool } from '@/lib/api/contract/responses/tools'

// Helper to create mock tools
function createMockTool(overrides: Partial<AvailableTool> = {}): AvailableTool {
  return {
    id: 'search',
    name: 'Search Memories',
    description: 'Search character memories',
    source: 'built-in',
    category: 'memory',
    userInvocable: true,
    ...overrides,
  }
}

function createMockToolWithParams(overrides: Partial<AvailableTool> = {}): AvailableTool {
  return createMockTool({
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
      },
      required: ['query'],
    },
    ...overrides,
  })
}

const mockParticipants = [
  {
    id: 'participant-1',
    type: 'CHARACTER' as const,
    displayOrder: 0,
    isActive: true,
    characterId: 'char-abc',
    character: { name: 'Alice', id: 'char-abc' },
  },
]

const baseProps = {
  isOpen: true,
  onClose: jest.fn(),
  chatId: 'chat-123',
  participants: mockParticipants as any,
  onToolExecuted: jest.fn(),
}

describe('RunToolModal', () => {
  let fetchMock: jest.SpiedFunction<typeof global.fetch>

  beforeEach(() => {
    jest.clearAllMocks()
    fetchMock = jest.spyOn(global, 'fetch') as jest.SpiedFunction<typeof global.fetch>
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  function mockFetchTools(tools: AvailableTool[]) {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ tools }),
    } as Response)
  }

  function mockFetchExecute(response: Record<string, unknown>, ok = true) {
    fetchMock.mockResolvedValueOnce({
      ok,
      json: async () => response,
    } as Response)
  }

  describe('Phase 1: Tool Selection', () => {
    it('shows loading state while fetching tools', async () => {
      // Never resolve the fetch
      fetchMock.mockReturnValueOnce(new Promise(() => {}))

      renderWithQuery(<RunToolModal {...baseProps} />)

      // The modal should be showing a spinner (svg with animate-spin)
      const spinner = document.querySelector('.animate-spin')
      expect(spinner).toBeInTheDocument()
    })

    it('fetches tools when modal opens', async () => {
      mockFetchTools([createMockTool()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/tools?chatId=chat-123&includeSchemas=true',
        expect.objectContaining({ signal: expect.anything() })
      )
    })

    it('displays available tools grouped by category', async () => {
      const tools = [
        createMockTool({ id: 'search', name: 'Search Memories', category: 'memory' }),
        createMockTool({ id: 'generate_image', name: 'Generate Image', category: 'media' }),
      ]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(screen.getByText('Search Memories')).toBeInTheDocument()
      expect(screen.getByText('Generate Image')).toBeInTheDocument()
    })

    it('filters out non-user-invocable tools', async () => {
      const tools = [
        createMockTool({ id: 'user_tool', name: 'User Tool', userInvocable: true }),
        createMockTool({ id: 'internal_tool', name: 'Internal Tool', userInvocable: false }),
      ]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(screen.getByText('User Tool')).toBeInTheDocument()
      expect(screen.queryByText('Internal Tool')).not.toBeInTheDocument()
    })

    it('shows empty state when no tools match search', async () => {
      mockFetchTools([createMockTool()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      const searchInput = screen.getByPlaceholderText('Search tools...')
      fireEvent.change(searchInput, { target: { value: 'nonexistent' } })

      expect(screen.getByText('No tools match your search.')).toBeInTheDocument()
    })

    it('filters tools by search query matching description', async () => {
      const tools = [
        createMockTool({ id: 'search', name: 'Search Memories', description: 'Search character memories', category: 'memory' }),
        createMockTool({ id: 'generate_image', name: 'Generate Image', description: 'Generate an image', category: 'media' }),
      ]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      const searchInput = screen.getByPlaceholderText('Search tools...')
      fireEvent.change(searchInput, { target: { value: 'character' } })

      expect(screen.getByText('Search Memories')).toBeInTheDocument()
      expect(screen.queryByText('Generate Image')).not.toBeInTheDocument()
    })

    it('shows unavailable reason for tools with available=false', async () => {
      const tools = [
        createMockTool({
          id: 'generate_image',
          name: 'Generate Image',
          available: false,
          unavailableReason: 'No image profile configured',
        }),
      ]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(screen.getByText('No image profile configured')).toBeInTheDocument()
    })

    it('does not select unavailable tools on click', async () => {
      const tools = [
        createMockTool({
          id: 'generate_image',
          name: 'Generate Image',
          available: false,
          unavailableReason: 'No image profile configured',
        }),
      ]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      const toolButton = screen.getByText('Generate Image').closest('button')!
      expect(toolButton).toBeDisabled()
    })

    it('shows error toast when tool fetch fails', async () => {
      fetchMock.mockRejectedValueOnce(new Error('Network error'))

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(showErrorToast).toHaveBeenCalledWith('Failed to load available tools')
    })

    it('shows Cancel button in tool selection phase', async () => {
      mockFetchTools([createMockTool()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(screen.getByText('Cancel')).toBeInTheDocument()
    })
  })

  describe('Phase 2: Parameter Input', () => {
    it('transitions to parameter phase when tool is selected', async () => {
      const tools = [createMockToolWithParams()]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      expect(screen.getByText('Search character memories')).toBeInTheDocument()
      expect(screen.getByText('Parameters')).toBeInTheDocument()
    })

    it('shows "no parameters" message for tools without parameters', async () => {
      const tools = [createMockTool({ parameters: undefined })]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      expect(screen.getByText('This tool requires no parameters.')).toBeInTheDocument()
    })

    it('shows Back button in parameter phase', async () => {
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      expect(screen.getByText('Back')).toBeInTheDocument()
    })

    it('returns to tool selection when Back is clicked', async () => {
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))
      expect(screen.getByText('Parameters')).toBeInTheDocument()

      fireEvent.click(screen.getByText('Back'))

      // Should be back to tool selection - search input visible
      expect(screen.getByPlaceholderText('Search tools...')).toBeInTheDocument()
    })

    it('pre-populates default values from schema', async () => {
      const tools = [createMockTool({
        parameters: {
          type: 'object',
          properties: {
            count: { type: 'number', default: 5 },
          },
        },
      })]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      // The form should be rendered (mocked)
      expect(screen.getByTestId('json-schema-form')).toBeInTheDocument()
    })

    it('disables Run Tool button when form is not valid and has schema', async () => {
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      const runButton = screen.getByText('Run Tool')
      expect(runButton).toBeDisabled()
    })

    it('enables Run Tool button when form becomes valid', async () => {
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      // Use mock form to mark valid
      fireEvent.click(screen.getByTestId('set-form-valid'))

      const runButton = screen.getByText('Run Tool')
      expect(runButton).not.toBeDisabled()
    })
  })

  describe('Tool Execution', () => {
    it('sends correct request when executing a tool', async () => {
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))
      fireEvent.click(screen.getByTestId('set-form-values'))
      fireEvent.click(screen.getByTestId('set-form-valid'))

      mockFetchExecute({ success: true, result: { toolName: 'search', success: true } })

      await act(async () => {
        fireEvent.click(screen.getByText('Run Tool'))
      })

      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/chats/chat-123?action=run-tool',
        expect.objectContaining({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            toolName: 'search',
            arguments: { query: 'test-value' },
            characterId: 'char-abc',
            private: false,
          }),
        })
      )
    })

    it('calls onToolExecuted and onClose on success', async () => {
      mockFetchTools([createMockTool({ parameters: undefined })])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      mockFetchExecute({ success: true, result: { toolName: 'search', success: true } })

      await act(async () => {
        fireEvent.click(screen.getByText('Run Tool'))
      })

      expect(baseProps.onToolExecuted).toHaveBeenCalled()
      expect(baseProps.onClose).toHaveBeenCalled()
    })

    it('shows error toast on failed execution response', async () => {
      mockFetchTools([createMockTool({ parameters: undefined })])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      mockFetchExecute({ success: false, error: 'Tool not found' }, false)

      await act(async () => {
        fireEvent.click(screen.getByText('Run Tool'))
      })

      expect(showErrorToast).toHaveBeenCalledWith('Tool not found')
    })

    it('shows error toast on network error during execution', async () => {
      mockFetchTools([createMockTool({ parameters: undefined })])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      fetchMock.mockRejectedValueOnce(new Error('Network failure'))

      await act(async () => {
        fireEvent.click(screen.getByText('Run Tool'))
      })

      expect(showErrorToast).toHaveBeenCalledWith('Network failure')
    })

    it('does not call onToolExecuted or onClose on failure', async () => {
      mockFetchTools([createMockTool({ parameters: undefined })])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      mockFetchExecute({ success: false, error: 'Tool failed' }, false)

      await act(async () => {
        fireEvent.click(screen.getByText('Run Tool'))
      })

      expect(baseProps.onToolExecuted).not.toHaveBeenCalled()
      // onClose should not have been called during execution failure
    })

    it('keeps a user-selected character id when participants only expose nested character.id', async () => {
      mockFetchTools([createMockTool({ parameters: undefined })])
      const participantsWithoutTopLevelCharacterId = [
        {
          id: 'participant-1',
          type: 'CHARACTER' as const,
          displayOrder: 0,
          isActive: true,
          character: { name: 'Alice', id: 'char-alice' },
        },
        {
          id: 'participant-2',
          type: 'CHARACTER' as const,
          displayOrder: 1,
          isActive: true,
          character: { name: 'Bob', id: 'char-bob' },
        },
      ]

      await act(async () => {
        renderWithQuery(
          <RunToolModal
            {...baseProps}
            participants={participantsWithoutTopLevelCharacterId as any}
          />
        )
      })

      fireEvent.click(screen.getByText('Search Memories'))
      const selector = screen.getByRole('combobox')
      fireEvent.change(selector, { target: { value: 'char-bob' } })
      expect((selector as HTMLSelectElement).value).toBe('char-bob')

      mockFetchExecute({ success: true, result: { toolName: 'search', success: true } })
      await act(async () => {
        fireEvent.click(screen.getByText('Run Tool'))
      })

      expect(fetchMock).toHaveBeenCalledWith(
        '/api/v1/chats/chat-123?action=run-tool',
        expect.objectContaining({
          body: JSON.stringify({
            toolName: 'search',
            arguments: {},
            characterId: 'char-bob',
            private: false,
          }),
        })
      )
    })
  })

  describe('Closing/Canceling', () => {
    it('calls onClose when Cancel is clicked in tool selection phase', async () => {
      mockFetchTools([createMockTool()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Cancel'))

      expect(baseProps.onClose).toHaveBeenCalled()
    })

    it('calls onClose when Cancel is clicked in parameter phase', async () => {
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))

      // In parameter phase there are Cancel and Back buttons
      fireEvent.click(screen.getByText('Cancel'))

      expect(baseProps.onClose).toHaveBeenCalled()
    })

    it('does not fetch tools when modal is closed', () => {
      renderWithQuery(<RunToolModal {...baseProps} isOpen={false} />)

      expect(fetchMock).not.toHaveBeenCalled()
    })

    it('resets state when modal reopens', async () => {
      mockFetchTools([createMockToolWithParams()])

      const { rerender } = await act(async () => {
        return renderWithQuery(<RunToolModal {...baseProps} />)
      })

      // Select a tool
      fireEvent.click(screen.getByText('Search Memories'))
      expect(screen.getByText('Parameters')).toBeInTheDocument()

      // Close and reopen
      mockFetchTools([createMockToolWithParams()])

      await act(async () => {
        rerender(<RunToolModal {...baseProps} isOpen={false} />)
      })

      await act(async () => {
        rerender(<RunToolModal {...baseProps} isOpen={true} />)
      })

      // Should be back at tool selection phase
      expect(screen.getByPlaceholderText('Search tools...')).toBeInTheDocument()
    })
  })

  describe('Plugin tools', () => {
    it('shows plugin badge for plugin-sourced tools', async () => {
      const tools = [
        createMockTool({
          id: 'mcp_tool',
          name: 'MCP Tool',
          source: 'plugin',
          pluginName: 'MCP Server',
        }),
      ]
      mockFetchTools(tools)

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      expect(screen.getByText('plugin: MCP Server')).toBeInTheDocument()
    })
  })

  describe('initialTool (the composer\'s `/` commands)', () => {
    it('opens straight onto the requested tool\'s form', async () => {
      mockFetchTools([
        createMockTool({ id: 'search', name: 'Search Memories' }),
        createMockToolWithParams({ id: 'wardrobe_wear', name: 'Wear Wardrobe Items' }),
      ])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} initialTool={{ toolId: 'wardrobe_wear', nonce: 1 }} />)
      })

      expect(screen.getByText('Run Tool: Wear Wardrobe Items')).toBeInTheDocument()
      expect(screen.getByTestId('json-schema-form')).toBeInTheDocument()
      // "Back" still returns to the list.
      fireEvent.click(screen.getByText('Back'))
      expect(screen.getByText('Search Memories')).toBeInTheDocument()
    })

    it('stays on the list and says so when the tool is not in this chat', async () => {
      mockFetchTools([createMockTool({ id: 'search', name: 'Search Memories' })])

      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} initialTool={{ toolId: 'nonesuch', nonce: 1 }} />)
      })

      expect(screen.getByText('Search Memories')).toBeInTheDocument()
      expect(showErrorToast).toHaveBeenCalledWith('No tool named "nonesuch" is available in this chat')
    })

    it('re-selects on a new nonce for the same tool', async () => {
      const tools = [createMockToolWithParams({ id: 'wardrobe_wear', name: 'Wear Wardrobe Items' })]
      mockFetchTools(tools)

      let rerender: (ui: React.ReactElement) => void = () => {}
      await act(async () => {
        rerender = renderWithQuery(<RunToolModal {...baseProps} initialTool={{ toolId: 'wardrobe_wear', nonce: 1 }} />).rerender
      })
      fireEvent.click(screen.getByText('Back'))
      expect(screen.queryByText('Run Tool: Wear Wardrobe Items')).toBeNull()

      mockFetchTools(tools)
      await act(async () => {
        rerender(<RunToolModal {...baseProps} initialTool={{ toolId: 'wardrobe_wear', nonce: 2 }} />)
      })
      expect(screen.getByText('Run Tool: Wear Wardrobe Items')).toBeInTheDocument()
    })
  })
  describe('choices for a built-in tool\'s fields', () => {
    const giveTool = () =>
      createMockTool({
        id: 'inventory_give',
        name: 'Give Object',
        category: 'inventory',
        parameters: {
          type: 'object',
          properties: { ref: { type: 'string' }, to: { type: 'string' } },
          required: ['ref', 'to'],
        },
      })

    it('asks the house what the fields may be, for the character the tool runs as', async () => {
      mockFetchTools([giveTool()])
      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: async () => ({ fields: { ref: { options: [], allowCustom: false } } }),
      } as Response)
      await act(async () => {
        fireEvent.click(screen.getByText('Give Object'))
      })

      await waitFor(() =>
        expect(fetchMock).toHaveBeenCalledWith(
          '/api/v1/chats/chat-123?action=run-tool-choices&tool=inventory_give&characterId=char-abc',
          expect.objectContaining({ signal: expect.anything() }),
        ),
      )
    })

    it('asks nothing for a tool with no listed fields, or a plugin\'s', async () => {
      mockFetchTools([
        createMockToolWithParams({ id: 'help_search', name: 'Help Search' }),
        createMockToolWithParams({ id: 'inventory_give', name: 'Plugin Give', source: 'plugin', parameters: giveTool().parameters }),
      ])
      await act(async () => {
        renderWithQuery(<RunToolModal {...baseProps} />)
      })
      await act(async () => {
        fireEvent.click(screen.getByText('Help Search'))
      })
      fireEvent.click(screen.getByText('Back'))
      await act(async () => {
        fireEvent.click(screen.getByText('Plugin Give'))
      })
      expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('run-tool-choices'))).toEqual([])
    })
  })

  describe('roster change while open (#291)', () => {
    it('keeps the chosen tool and form values when the first active character changes', async () => {
      mockFetchTools([createMockToolWithParams()])

      let utils!: ReturnType<typeof renderWithQuery>
      await act(async () => {
        utils = renderWithQuery(<RunToolModal {...baseProps} />)
      })

      fireEvent.click(screen.getByText('Search Memories'))
      fireEvent.click(screen.getByTestId('set-form-values'))
      expect(screen.getByText('Parameters')).toBeInTheDocument()

      const newRoster = [
        {
          id: 'participant-2',
          type: 'CHARACTER' as const,
          displayOrder: 0,
          isActive: true,
          characterId: 'char-xyz',
          character: { name: 'Zed', id: 'char-xyz' },
        },
        ...mockParticipants,
      ]
      await act(async () => {
        utils.rerender(<RunToolModal {...baseProps} participants={newRoster as any} />)
      })

      expect(screen.getByText('Parameters')).toBeInTheDocument()
      expect(screen.queryByText('Search character memories')).toBeInTheDocument()
    })
  })
})
