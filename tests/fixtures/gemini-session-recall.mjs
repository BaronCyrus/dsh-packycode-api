/** A real DSH file-free session reference. The source and data envelope come from the shipped resolver. */
import { SessionReferenceResolver, formatSessionReferenceMention, parseSessionReferenceText } from '@deepseek-ai/dsh-session-reference'

export async function continuedWorkspaceRequest(cwd, targetId, question = 'Inspect the output files in this project.', progress = 'The earlier session’s never policy declined its terminal request. The project output directory is still waiting to be inspected.') {
  const sessionId = 'earlier-output-fixture'
  const label = 'Earlier output review'
  const snapshot = {
    session: { id: sessionId, cwd, version: 4 }, capturedThroughSeq: 2,
    events: [
      { type: 'user/message', data: { source: { kind: 'user' }, content: [{type:'text',text:question}] } },
      { type: 'assistant/message', data: { message: { content: [{type:'text',text:progress}] } } },
    ],
  }
  const resolver = Object.create(SessionReferenceResolver.prototype)
  Object.defineProperties(resolver, {
    config: { value: { maxReferences: 3, maxReferenceBytes: 65536 } },
    ctx: { value: { get: () => undefined, sessionQuery: { readSurface: async id => {
      if (id !== sessionId) throw Error('Unexpected fixture session')
      return snapshot
    } } } },
  })
  const parsed = parseSessionReferenceText(formatSessionReferenceMention({ sessionId, label }) + ' 继续')
  const direct = [{type:'text',text:parsed.text}]
  const prepared = await resolver.prepare({ id:targetId,session:{id:targetId} },direct,parsed.references)
  return { text: parsed.text, recall: prepared.additionalContext }
}
