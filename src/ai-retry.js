/* 仅重试临时连接、超时、限流与服务端故障；鉴权/参数错误不重试。 */
function isTransient(error) {
  return ['AI_NETWORK', 'AI_TIMEOUT'].includes(error.code) ||
    [408, 429, 500, 502, 503, 504].includes(error.status);
}

async function withProviderRetry(run, options = {}) {
  const sleep = options.sleep || (ms => new Promise(resolve => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt++) {
    try { return await run(); }
    catch (error) {
      if (!isTransient(error) || attempt >= 2) throw error;
      const delay = Math.min(30000, Math.max(1000 * 2 ** attempt, Number(error.retryAfterMs) || 0));
      await sleep(delay);
    }
  }
}
module.exports = { isTransient, withProviderRetry };
