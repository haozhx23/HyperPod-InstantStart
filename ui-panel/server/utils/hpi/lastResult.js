/**
 * 列表接口（部署、网关、全局网关）按 key 记住最近一次结果，供 `?cached=1` 直接返回。
 * key 里带活跃集群 tag，切集群后不会拿到另一个集群的列表。
 * 前端进入 tab 时先用 ?cached=1 显示，命中（cached: true）再不带参数重新读取；
 * 不带参数的请求总是现读，并更新这里的结果。
 */

const last = new Map();

async function respond(req, key, load) {
  if (req.query.cached === '1' && last.has(key)) return { ...last.get(key), cached: true };
  const body = await load();
  last.set(key, body);
  return { ...body, cached: false };
}

module.exports = { respond, _reset: () => last.clear() };
