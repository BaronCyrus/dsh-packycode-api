/** Codex can request one DSH tool. Only the host resolves attachments and runs it. */
import { FORWARDED_SOURCES } from './claude-user-text.js'
import { IMAGE_TOOL_NAME } from './images.js'

export const isCodexImageCall = (tool, call) => tool?.name === IMAGE_TOOL_NAME
  && call.tool === IMAGE_TOOL_NAME && call.namespace == null

export function codexImageTool(parameters) {
  if (!parameters?.properties) return
  // Share the installed tool's engine/quality choices. Short handles keep
  // the model from having to transcribe digests or invent attachment metadata.
  const { properties, required } = parameters
  return {
    type: 'function', name: IMAGE_TOOL_NAME,
    description: 'Generate or edit images with the user’s PackyCode image settings and separate image key. Use only for requested image output. For edits use the supplied PackyCode image handles. Never replace an edit with a new generation, change settings or retry a failed paid request. DSH displays the result in chat. Reply briefly without Markdown links.',
    inputSchema: {
      type: 'object', additionalProperties: false, required,
      properties: {
        ...properties,
        referenceImages: { type: 'array', items: { type: 'string' }, description: 'For edits, 1-16 PackyCode image handles, in order. Omit for a new image. No paths.' },
        maskImage: { type: 'string', description: 'Only for a separate user-provided PNG mask matching the first reference. Use its PackyCode image handle. Omit for ordinary edits.' },
      },
    },
  }
}

function handle(block) {
  const id = block?.attachment?.attachmentId
  if (block?.type === 'image' && !block.offloaded && /^sha256:[a-f0-9]{64}$/u.test(id)) return 'img_' + id.slice(7, 23)
}

/** Rebuild from this step's visible user attachments and successful image calls.
 * DSH checks full session ownership again before reading any bytes. */
export function codexImageReferences(messages) {
  const refs = new Map()
  const calls = new Set()
  const generated = []
  function add(block) {
    const key = handle(block)
    if (!key) return
    const { attachmentId, mediaType, bytes, width, height } = block.attachment
    if (refs.has(key) && refs.get(key)?.attachmentId !== attachmentId) refs.set(key, undefined)
    else refs.set(key, { attachmentId, mediaType, bytes, width, height })
    return key
  }
  const labeled = messages.map(message => {
    if (message.role === 'assistant') {
      for (const part of message.content) if (part.type === 'tool-call' && part.name === IMAGE_TOOL_NAME) calls.add(part.id)
    }
    if (message.role === 'tool' && message.isError === false && message.source?.kind === 'tool'
      && message.source.callId === message.toolCallId && calls.has(message.toolCallId)) {
      for (const part of message.content) {
        const key = add(part)
        if (key) generated.push(key)
      }
    }
    if (message.role !== 'user' || !FORWARDED_SOURCES.includes(message.source?.kind)
      || !message.content.some(handle)) return message
    return { ...message, content: message.content.flatMap(part => {
      const key = add(part)
      return key ? [{ type: 'text', text: 'PackyCode image handle: ' + key }, part] : [part]
    }) }
  })
  return {
    messages: labeled, generated,
    resolve(args, schema) {
      if (!args || typeof args !== 'object' || Array.isArray(args)
        || Object.keys(args).some(key => !Object.hasOwn(schema.properties, key))) return
      const { referenceImages, maskImage } = args
      if (referenceImages !== undefined && (!Array.isArray(referenceImages) || referenceImages.length > 16
        || referenceImages.some(key => !refs.get(key)))) return
      if (maskImage != null && !refs.get(maskImage)) return
      return {
        ...args,
        ...(referenceImages && { referenceImages: referenceImages.map(key => refs.get(key)) }),
        ...(maskImage != null && { maskImage: refs.get(maskImage) }),
      }
    },
  }
}

export const imageFailure = (invalid = false) => ({
  success: false,
  contentItems: [{ type: 'inputText', text: invalid
    ? 'Invalid PackyCode image arguments or unavailable attachment. Do not retry or substitute a new generation. Ask the user to check the request and attachments.'
    : 'PackyCode image request failed or was denied. Do not retry. Ask the user to check the tool result and image settings in DSH.' }],
})

/** Return only the bounded, prepared preview. Keep the original, local path,
 * raw DSH errors and credentials out of the CLI's context. */
export function codexImageResult(receipt, context) {
  const key = receipt.isError === false && handle(receipt.content.find(part => part.type === 'image'))
  if (!key) return imageFailure()
  const result = context.messages.findLast(m => m.role === 'toolResult' && m.toolCallId === receipt.toolCallId)
  const preview = result?.content.find(part => part.type === 'image')
  const contentItems = [{ type: 'inputText', text: 'Image saved and displayed in DSH. PackyCode image handle: ' + key }]
  if (preview) contentItems.push({ type: 'inputImage', imageUrl: 'data:' + preview.mimeType + ';base64,' + preview.data })
  return { success: true, contentItems }
}
