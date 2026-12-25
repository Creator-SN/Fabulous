import Axios from 'axios'

// The generated client accepts a cancellation token rather than a timeout.
export async function callPaperBackend(controller, method, ...args) {
    if (typeof controller?.[method] !== 'function') throw new Error('Paper search API is unavailable')
    const cancel = Axios.CancelToken.source()
    const timer = setTimeout(() => cancel.cancel('Paper search request timed out'), 30000)
    try {
        return await controller[method](...args, cancel)
    } finally {
        clearTimeout(timer)
    }
}
