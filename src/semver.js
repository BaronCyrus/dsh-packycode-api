/** Parse a strict `x.y.z[-pre][+build]` version; anything else is undefined. */
export function parseSemver(value) {
  if (typeof value !== 'string') return undefined
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(value.trim())
  if (match === null) return undefined
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] }
}

const prereleaseParts = value => value.split('.').map(part => /^\d+$/u.test(part) ? BigInt(part) : part)

/** Compare two versions: -1/0/1, or undefined when either side is not semver. */
export function compareSemver(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (left === undefined || right === undefined) return undefined
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  if (left.pre === right.pre) return 0
  if (left.pre === undefined) return 1
  if (right.pre === undefined) return -1
  const leftParts = prereleaseParts(left.pre)
  const rightParts = prereleaseParts(right.pre)
  for (let i = 0; i < Math.min(leftParts.length, rightParts.length); i++) {
    const leftPart = leftParts[i], rightPart = rightParts[i]
    if (leftPart === rightPart) continue
    if (typeof leftPart !== typeof rightPart) return typeof leftPart === 'bigint' ? -1 : 1
    return leftPart < rightPart ? -1 : 1
  }
  return Math.sign(leftParts.length - rightParts.length)
}
