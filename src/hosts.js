/**
 * Which hosts a read goes to.
 *
 * The console provides token usage and public pricing. PackyAPI's model
 * endpoints serve per-key billing under /v1, but do not serve /api/*.
 *
 * @module dsh-packycode-api/hosts
 */

import { DEFAULT_API_HOST, DEFAULT_STATUS_HOST, LEGACY_STATUS_HOSTS } from './constants.js'

/** Accept an absolute http(s) origin and drop a trailing slash. */
export function normalizeHost(value, fallback) {
  const text = typeof value === 'string' ? value.trim() : ''
  if (text === '') return fallback
  let url
  try {
    url = new URL(text)
  } catch {
    return fallback
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`
}

const retired = new Set(LEGACY_STATUS_HOSTS.map(host => new URL(host).hostname))

/** Resolve old settings without rewriting the user's profile. */
export function normalizeStatusHost(value, fallback = DEFAULT_STATUS_HOST) {
  const host = normalizeHost(value, fallback)
  return retired.has(new URL(host).hostname) ? DEFAULT_STATUS_HOST : host
}

/** The optimized endpoint is used only when the user explicitly selected it. */
export function isBillingHost(host) {
  return host === DEFAULT_API_HOST || host === 'https://slb-v1.api.fan'
}

/**
 * The status hosts one per-key read tries, in order: an explicit override,
 * the current default, then the model hosts.
 * @param hosts - the resolved host settings.
 * @returns unique origins.
 */
export function statusHostOrder(hosts) {
  return [...new Set([
    normalizeStatusHost(hosts?.statusHost), DEFAULT_STATUS_HOST,
    normalizeStatusHost(hosts?.apiHost, DEFAULT_API_HOST), DEFAULT_API_HOST,
  ])]
}
