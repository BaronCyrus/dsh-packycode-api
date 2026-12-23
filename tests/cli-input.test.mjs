import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationInput } from '../src/cli-input.js'

const text = value => ({ type: 'text', text: value })
const row = content => ({ role: 'user', content })
const message = (kind, id, ...blocks) => ({ ...row(blocks), id, source: { kind } })
const image = data => ({ type: 'image', data, mimeType: 'image/png' })
const reminder = '<system-reminder>\nprivate instructions\n</system-reminder>'

test('only image-bearing user rows supply previews, even with extra system reminders and hidden sources', () => {
  const request = { messages: [
    message('agent-instructions', 'instructions', text(reminder)),
    message('user', 'old', text('same'), { type: 'image', offloaded: true }, { type: 'image' }),
    message('runtime-context', 'hidden', text('runtime'), { type: 'image' }),
    message('user', 'new', text('same'), { type: 'image' }, { type: 'image' }),
  ] }
  const context = { messages: [
    row(reminder), row([text('same'), text('offloaded'), image('first')]), row(reminder),
    { role: 'toolResult', content: [image('tool')] }, row([text('runtime'), image('private')]),
    row([text('same'), image('second'), image('third')]),
  ] }
  assert.deepEqual(conversationInput(context, request), [
    { role: 'user', id: 'old', blocks: [text('same'), image('first')] },
    { role: 'user', id: 'new', blocks: [text('same'), image('second'), image('third')] },
  ])
})

test('equal-size preview rows cannot substitute a hidden attachment when the host supplies preview IDs', () => {
  const attachment = digit => ({ attachmentId: 'sha256:' + digit.repeat(64) })
  const hint = digit => text(`Image "private.png" (${attachment(digit).attachmentId}); request preview 512x512px.`)
  const request = { messages: [
    message('runtime-context', 'hidden', { type: 'image', attachment: attachment('a') }),
    message('user', 'new', { type: 'image', attachment: attachment('b') }),
  ] }
  const messages = [row([hint('a'), image('hidden')]), row([hint('b'), image('public')])]
  assert.deepEqual(conversationInput({ messages }, request)[0].blocks, [image('public')])
  assert.throws(() => conversationInput({ messages: messages.reverse() }, request), error => {
    assert.match(error.message, /DSH attachment/)
    assert.doesNotMatch(error.message, /sha256|private|hidden/)
    return true
  })
})

test('missing, extra or regrouped image previews stop the request without exposing content', () => {
  const request = { messages: [
    message('runtime-context', 'hidden', { type: 'image' }),
    message('user', 'new', text('private'), { type: 'image' }, { type: 'image' }),
  ] }
  const block = image('private')
  for (const messages of [
    [row([block, block])],
    [row([block]), row([block, block]), row([block])],
    [row([block, block]), row([block])],
  ]) {
    assert.throws(() => conversationInput({ messages }, request, 'Codex CLI'), error => {
      assert.match(error.message, /Codex CLI.*image.*DSH.*\d.*pi-ai.*\d/i)
      assert.doesNotMatch(error.message, /private|hidden/)
      return true
    })
  }
})
