let queue: Promise<unknown> = Promise.resolve()

// Serialize all guest-data requests, including the first cookie-creating reads.
export function guestRequest(path: string, options: RequestInit = {}): Promise<unknown> {
  const operation = async () => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 15_000)
    try {
      const response = await fetch(`/api${path}`, { ...options, credentials: 'same-origin', headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...options.headers }, signal: controller.signal })
      const data: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const message = data && typeof data === 'object' && 'error' in data && typeof data.error === 'string' ? data.error : 'Unable to access guest data.'
        throw new Error(message)
      }
      return data
    } finally { window.clearTimeout(timeout) }
  }
  const result = queue.then(operation,operation)
  queue = result.catch(() => undefined)
  return result
}
