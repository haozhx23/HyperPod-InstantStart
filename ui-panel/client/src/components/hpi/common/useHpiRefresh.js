import { useEffect, useRef } from 'react';
import { useAutoRefresh } from '../../../hooks/useAutoRefresh';
import operationRefreshManager from '../../../hooks/useOperationRefresh';

// 跟随顶栏刷新。两个来源都要订阅：定时自动刷新走 refreshManager（config/refresh-config.json），
// 顶栏手动 Refresh 与操作完成后的刷新走 operationRefreshManager.refreshAll()。
export default function useHpiRefresh(id, callback, { enabled = true } = {}) {
  useAutoRefresh(id, callback, { immediate: false, enabled });
  const ref = useRef(callback);
  ref.current = callback;
  useEffect(() => {
    if (!enabled) return undefined;
    return operationRefreshManager.subscribe(id, () => ref.current());
  }, [id, enabled]);
}
