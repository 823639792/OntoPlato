const fusionBuild = import.meta.env?.VITE_DATAGOV_SHELL === 'ontoplato'

export function isFusionSyncRead(browser = window) {
  return fusionBuild && browser.parent !== browser && new URLSearchParams(browser.location.search).get('fusionSyncRead') === '1'
}

/**
 * The module runs inside the platform origin, so it can read the synchronization list over the
 * platform route directly; the host bridge remains for deployments where the module is framed
 * from another origin. Both paths return the wrapper's `data` payload.
 */
async function readFromPlatform(operation, value, browser) {
  const token = browser.localStorage?.getItem('data_agent_token')
  if (!token) return undefined
  const path = operation === 'list'
    ? `/api/datagov-sync/releases?page=${value}`
    : `/api/datagov-sync/releases/${value}`
  const response = await browser.fetch(path, { headers: { tk: token }, credentials: 'same-origin' })
  const body = await response.json().catch(() => null)
  if (response.ok && body && typeof body.data === 'object') return body.data
  throw Object.assign(new Error(response.status === 403 ? '当前域没有同步记录读取权限' : '平台同步记录暂不可用'), { status: response.status })
}

export async function readFusionSync(operation, value, browser = window) {
  // The nested module carries no embed context of its own, but it shares the platform origin
  // and session storage, which is enough for the direct route.
  try {
    const direct = await readFromPlatform(operation, value, browser)
      if (direct !== undefined) return direct
  } catch (error) {
    if (error?.status) throw error
  }
  const parent = browser.parent
  const origin = browser.location.origin
  const requestId = Array.from(browser.crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('-')
  return new Promise((resolve, reject) => {
    function complete() {
      browser.clearTimeout(timer)
      browser.removeEventListener('message', receive)
    }
    function receive(event) {
      const data = event.data
      if (event.source !== parent || event.origin !== origin || data?.type !== 'datagov:plugin-sync-result' || data.requestId !== requestId) return
      complete()
      if (data.status === 200 && data.data && typeof data.data === 'object') resolve(data.data)
      else reject(new Error(data.status === 403 ? '当前域没有同步记录读取权限' : '平台同步记录暂不可用'))
    }
    const timer = browser.setTimeout(() => { complete(); reject(new Error('读取平台同步记录超时')) }, 31000)
    browser.addEventListener('message', receive)
    try {
      parent.postMessage({ type: 'datagov:plugin-sync-read', requestId, operation, ...(operation === 'list' ? { page: value } : { batchId: value }) }, origin)
    } catch (error) {
      complete()
      reject(error)
    }
  })
}
