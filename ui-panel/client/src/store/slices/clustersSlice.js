import { createSlice, createAsyncThunk } from '@reduxjs/toolkit';
import { jsonOrThrow } from '../../utils/jsonOrThrow';

// 异步操作：获取集群列表
export const fetchClusters = createAsyncThunk(
  'clusters/fetchClusters',
  async (_, { rejectWithValue }) => {
    try {
      return await jsonOrThrow(await fetch('/api/multi-cluster/list'));
    } catch (error) {
      return rejectWithValue(error.message);
    }
  }
);

// 异步操作：切换活跃集群。syncLocalKubectl 为 true 时同时让面板主机上的 kubectl 指向该集群
export const switchCluster = createAsyncThunk(
  'clusters/switchCluster',
  async ({ clusterTag, syncLocalKubectl = false }, { rejectWithValue }) => {
    try {
      const response = await fetch('/api/multi-cluster/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clusterTag, syncLocalKubectl }),
      });

      const body = await response.json().catch(() => ({}));
      if (!response.ok || body.success === false) {
        const error = new Error(body.error || `Failed to switch cluster (HTTP ${response.status})`);
        error.code = body.stage || 'switch_failed';
        error.details = body;
        throw error;
      }

      return { clusterTag, context: body.context, localKubectl: body.localKubectl ?? null };
    } catch (error) {
      return rejectWithValue({
        message: error.message,
        code: error.code,
        details: error.details
      });
    }
  }
);

const clustersSlice = createSlice({
  name: 'clusters',
  initialState: {
    list: [],
    activeCluster: null, // the cluster this page shows
    switchingTo: null,   // this page is switching to it
    changedTo: null,     // it was switched to this one somewhere else; the page is out of date
    creatingClusters: {},
    loading: false,
    error: null
  },
  reducers: {
    // 直接更新创建中集群的状态
    updateCreatingClusterStatus(state, action) {
      const { clusterTag, status } = action.payload;
      if (state.creatingClusters[clusterTag]) {
        state.creatingClusters[clusterTag].status = status;
      }
    },
    // The server says which cluster is active: on connecting, after every switch, and when it refused a change.
    activeClusterReported(state, action) {
      const current = action.payload;
      const known = [state.activeCluster, state.switchingTo].includes(current);
      state.changedTo = state.activeCluster && current && !known ? current : null;
    },
    clusterChangeDismissed(state) {
      state.changedTo = null;
    },
  },
  extraReducers: (builder) => {
    // 处理获取集群列表
    builder
      .addCase(fetchClusters.pending, (state) => {
        state.loading = true;
        state.error = null;
      })
      .addCase(fetchClusters.fulfilled, (state, action) => {
        state.list = action.payload.clusters || action.payload;
        if (action.payload.activeCluster) {
          state.activeCluster = action.payload.activeCluster;
          state.changedTo = null;
        }
        state.loading = false;
      })
      .addCase(fetchClusters.rejected, (state, action) => {
        state.loading = false;
        state.error = action.payload;
      })

    // 处理切换活跃集群
      .addCase(switchCluster.pending, (state, action) => {
        state.switchingTo = action.meta.arg.clusterTag;
        state.changedTo = null;
        state.loading = true;
        state.error = null;
      })
      .addCase(switchCluster.fulfilled, (state, action) => {
        state.activeCluster = action.payload.clusterTag;
        state.switchingTo = null;
        state.loading = false;
      })
      .addCase(switchCluster.rejected, (state, action) => {
        state.switchingTo = null;
        state.loading = false;
        state.error = action.payload;
      });
  },
});

export const { updateCreatingClusterStatus, activeClusterReported, clusterChangeDismissed } = clustersSlice.actions;
export default clustersSlice.reducer;