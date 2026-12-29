/**
 * A tool call that a model plainly made and nobody could read: what it is called
 * when it gives no name, and what the model is told about it.
 *
 * Such a call is handed on marked `argumentsUnreadable`, never dropped, because
 * a model that is not told goes on as if the tool had run. `processToolCalls`
 * answers it and never hands it to the executor.
 *
 * @module tools/unreadable-call
 */

/** Stands in the tool's place in rows and status lines when the call names none. No tool goes by it. */
export const UNREADABLE_CALL_NAME = 'unreadable_call'

/**
 * Where a call that could not be read at all was written, which decides the
 * advice. Absent on a call that names its tool and is only broken in its
 * arguments.
 *
 * - `simple-json`: a `<tool_call>` body that is not JSON, or names no tool
 * - `markup`: a whole block of tool markup in the text that its reader cannot read
 * - `provider`: the provider reported a malformed call and sent none (Gemini)
 */
export type UnreadableCallForm = 'simple-json' | 'markup' | 'provider'

/** "this search call", or "this tool call" when no tool was named. */
export function describeCall(toolName: string): string {
  return toolName === UNREADABLE_CALL_NAME ? 'this tool call' : `this ${toolName} call`
}

/** The answer to a call that could not be read, which is never run. */
export function unreadableCallMessage(toolName: string, form?: UnreadableCallForm): string {
  const call = describeCall(toolName)
  switch (form) {
    case 'simple-json':
      return `Rejected: ${call} could not be read, so it was NOT executed. A call must be one valid JSON object that gives the tool under "name" and its arguments under "arguments", like this: <tool_call>{"name":"tool_name","arguments":{"key":"value"}}</tool_call>. Make the call again in that form.`
    case 'markup':
      return `Rejected: ${call} was written as markup that could not be read, so it was NOT executed. Make the call again in the way you were told to call tools, not as markup in the text of the reply.`
    case 'provider':
      return `Rejected: ${call} was malformed and could not be read, so it was NOT executed. Make the call again in the way you were told to call tools, with all its arguments in one valid JSON object.`
    default:
      return `Rejected: the arguments of ${call} were not valid JSON, so the call was NOT executed. Make the call again with all its arguments in one valid JSON object.`
  }
}
