const { runKubectl } = require('./utils/kubectl');
const kubectlContext = require('./utils/kubectlContext');

/**
 * 应用状态服务 V2 - 优化版本
 * 主要改进：
 * 1. 统一的 Pods/Services 查询
 * 2. 智能缓存策略
 * 3. 并发控制和去重
 * 4. 更好的错误处理和超时控制
 *
 * pods 和 services 都是 kubectl 返回的原始对象。
 */

class AppStatusV2 {
  constructor() {
    // entries：集群 context → { data, timestamp }。每个集群一份，原因同 clusterStatusV2
    this.cache = {
      pods: { ttl: 15000, entries: new Map() },
      services: { ttl: 30000, entries: new Map() },
      combined: { ttl: 15000, entries: new Map() }
    };
    this.defaultTimeout = 20000; // 20秒默认超时
  }

  /**
   * 带超时和去重的kubectl执行函数
   *
   * 2026-09-20：实现搬到 `utils/kubectl.js`，这里只是保留方法名的薄壳。
   * 原来的 `this.activeQueries` 去重表随之删除——去重表现在在共享层，key 含目标
   * 集群 context，所以 **clusterStatusV2 与本服务互相之间也能去重**（两者会查同一份
   * `get pods -A -o json`），而且切集群后不会复用上一个集群的在飞结果。
   * reject 的形状也从普通对象换成 Error（D5）。
   */
  executeKubectlWithDedup(command, timeout = this.defaultTimeout, context) {
    return runKubectl(command, { timeout, trim: true, dedup: true, context });
  }

  /**
   * 检查缓存是否有效
   */
  isCacheValid(cacheKey, context = kubectlContext.resolveActiveContext()) {
    const { ttl, entries } = this.cache[cacheKey];
    const entry = entries.get(context);
    return Boolean(entry && (Date.now() - entry.timestamp) < ttl);
  }

  /**
   * 更新缓存
   */
  updateCache(cacheKey, data, context, generation, previous) {
    // 查询期间缓存被清除，或另一个请求已写入更新的结果：不写回旧结果
    if (this.cache[cacheKey].entries !== generation || generation.get(context) !== previous) return;
    generation.set(context, { data: { ...data, cached: false }, timestamp: Date.now() });
  }

  /**
   * 获取缓存数据
   */
  getCachedData(cacheKey, context) {
    return { ...this.cache[cacheKey].entries.get(context).data, cached: true };
  }

  /**
   * 获取 Pods 状态（带缓存）
   */
  async getPods(forceRefresh = false, target) {
    try {
      target = target || kubectlContext.resolveClusterTarget();
      const { context } = target;
      if (!forceRefresh && this.isCacheValid('pods', context)) {
        console.log('Returning cached pods data');
        return this.getCachedData('pods', context);
      }
      const generation = this.cache.pods.entries;
      const previous = generation.get(context);
      console.log('Fetching fresh pods data...');
      const startTime = Date.now();
      
      const output = await this.executeKubectlWithDedup('get pods -A -o json', 15000, context);
      const pods = JSON.parse(output).items || [];
      
      const result = {
        pods,
        fetchTime: Date.now() - startTime,
        timestamp: Date.now(),
        count: pods.length,
        version: 'v2'
      };

      this.updateCache('pods', result, context, generation, previous);
      console.log(`Pods data fetched in ${result.fetchTime}ms: ${result.count} pods`);
      
      return result;
    } catch (error) {
      console.error('Pods fetch error:', error);
      throw {
        error: error.message || 'Failed to fetch pods',
        timestamp: Date.now(),
        version: 'v2'
      };
    }
  }

  /**
   * 获取 Services 状态（带缓存）
   * 同时获取 default 和 hyperpod-inference-system namespace 的服务
   */
  async getServices(forceRefresh = false, target) {
    try {
      target = target || kubectlContext.resolveClusterTarget();
      const { context } = target;
      if (!forceRefresh && this.isCacheValid('services', context)) {
        console.log('Returning cached services data');
        return this.getCachedData('services', context);
      }
      const generation = this.cache.services.entries;
      const previous = generation.get(context);
      console.log('Fetching fresh services data...');
      const startTime = Date.now();
      
      // 并行获取两个 namespace 的服务
      const [defaultOutput, hyperpodOutput] = await Promise.allSettled([
        this.executeKubectlWithDedup('get services -n default -o json', 15000, context),
        this.executeKubectlWithDedup('get services -n hyperpod-inference-system -o json', 15000, context)
      ]);

      const failures = [];
      for (const [namespace, output] of [['default', defaultOutput], ['hyperpod-inference-system', hyperpodOutput]]) {
        if (output.status !== 'rejected') continue;
        const detail = output.reason?.stderr || output.reason?.message || String(output.reason);
        // 可选命名空间确实不存在是正常情况；权限、网络、凭证等错误必须保留。
        if (namespace === 'hyperpod-inference-system' &&
            /namespaces? "hyperpod-inference-system" not found/.test(detail)) continue;
        failures.push(`${namespace}: ${detail}`);
      }
      if (failures.length) throw new Error(`Failed to fetch services: ${failures.join('; ')}`);

      let allServices = [];
      
      // 处理 default namespace 的服务
      if (defaultOutput.status === 'fulfilled') {
        const defaultData = JSON.parse(defaultOutput.value);
        allServices = allServices.concat(defaultData.items || []);
      }
      
      // 处理 hyperpod-inference-system namespace 的服务（只保留 -default-routing-service 后缀的）
      if (hyperpodOutput.status === 'fulfilled') {
        const hyperpodData = JSON.parse(hyperpodOutput.value);
        const routingServices = (hyperpodData.items || []).filter(svc => 
          svc.metadata?.name?.endsWith('-default-routing-service')
        );
        allServices = allServices.concat(routingServices);
      }
      
      const result = {
        services: allServices,
        fetchTime: Date.now() - startTime,
        timestamp: Date.now(),
        count: allServices.length,
        version: 'v2'
      };

      this.updateCache('services', result, context, generation, previous);
      console.log(`Services data fetched in ${result.fetchTime}ms: ${result.count} services (default + hyperpod-inference-system routing)`);
      
      return result;
    } catch (error) {
      console.error('Services fetch error:', error);
      throw {
        error: error.message || 'Failed to fetch services',
        timestamp: Date.now(),
        version: 'v2'
      };
    }
  }

  /**
   * 获取组合的应用状态（Pods + Services）
   */
  async getAppStatus(forceRefresh = false) {
    try {
      const target = kubectlContext.resolveClusterTarget();
      if (!forceRefresh && this.isCacheValid('combined', target.context)) {
        console.log('Returning cached combined app status');
        return this.getCachedData('combined', target.context);
      }
      const generation = this.cache.combined.entries;
      const previous = generation.get(target.context);
      console.log('Fetching fresh combined app status...');
      const startTime = Date.now();
      
      // 并行获取 Pods 和 Services
      const [podsResult, servicesResult] = await Promise.allSettled([
        this.getPods(forceRefresh, target),
        this.getServices(forceRefresh, target)
      ]);

      const errorText = error => error?.error || error?.message || String(error);
      const pods = podsResult.status === 'fulfilled' ? podsResult.value : { pods: [], error: errorText(podsResult.reason) };
      const services = servicesResult.status === 'fulfilled' ? servicesResult.value : { services: [], error: errorText(servicesResult.reason) };

      const result = {
        pods: pods.pods,
        services: services.services,
        fetchTime: Date.now() - startTime,
        timestamp: Date.now(),
        version: 'v2',
        errors: {
          pods: pods.error || null,
          services: services.error || null
        }
      };

      // 部分失败可返回成功的资源，但不能缓存为一次完整成功，下一次请求应重试失败项。
      if (!pods.error && !services.error) {
        this.updateCache('combined', result, target.context, generation, previous);
      }
      console.log(`Combined app status fetched in ${result.fetchTime}ms`);
      
      return result;
    } catch (error) {
      console.error('Combined app status error:', error);
      throw {
        error: error.message || 'Failed to fetch app status',
        timestamp: Date.now(),
        version: 'v2'
      };
    }
  }

  /**
   * 清除所有缓存
   */
  clearAllCache() {
    Object.values(this.cache).forEach(cache => { cache.entries = new Map(); });
    console.log('All app status cache cleared');
  }

  /**
   * 清除特定缓存
   */
  clearCache(cacheKey) {
    if (this.cache[cacheKey]) {
      this.cache[cacheKey].entries = new Map();
      console.log(`App status cache cleared: ${cacheKey}`);
    }
  }
}

// 创建单例实例
const appStatusV2 = new AppStatusV2();

// Express路由处理函数
const handlePodsV2 = async (req, res) => {
  try {
    const forceRefresh = req.query.force === 'true';
    const result = await appStatusV2.getPods(forceRefresh);
    res.json(result);
  } catch (error) {
    console.error('Pods V2 API error:', error);
    res.status(500).json(error);
  }
};

const handleServicesV2 = async (req, res) => {
  try {
    const forceRefresh = req.query.force === 'true';
    const result = await appStatusV2.getServices(forceRefresh);
    res.json(result);
  } catch (error) {
    console.error('Services V2 API error:', error);
    res.status(500).json(error);
  }
};

const handleAppStatusV2 = async (req, res) => {
  try {
    const forceRefresh = req.query.force === 'true';
    const result = await appStatusV2.getAppStatus(forceRefresh);
    res.json(result);
  } catch (error) {
    console.error('App Status V2 API error:', error);
    res.status(500).json(error);
  }
};

const handleClearAppCache = (req, res) => {
  const { type } = req.body;
  
  if (type && ['pods', 'services', 'combined'].includes(type)) {
    appStatusV2.clearCache(type);
  } else {
    appStatusV2.clearAllCache();
  }
  
  res.json({ 
    success: true, 
    message: `App status cache cleared${type ? `: ${type}` : ''}`,
    timestamp: Date.now()
  });
};

const handleAppCacheStatus = (req, res) => {
  const cacheStatus = {};
  
  Object.keys(appStatusV2.cache).forEach(key => {
    const { ttl, entries } = appStatusV2.cache[key];
    const { timestamp = 0 } = entries.get(kubectlContext.resolveActiveContext()) || {};
    cacheStatus[key] = {
      cached: appStatusV2.isCacheValid(key),
      timestamp,
      ttl,
      age: Date.now() - timestamp
    };
  });
  
  res.json(cacheStatus);
};

module.exports = {
  AppStatusV2,
  appStatusV2,
  handlePodsV2,
  handleServicesV2,
  handleAppStatusV2,
  handleClearAppCache,
  handleAppCacheStatus
};
