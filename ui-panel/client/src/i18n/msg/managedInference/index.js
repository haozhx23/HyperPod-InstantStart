import { combine } from '../../bilingual';
import panel from './panel';
import scaling from './scaling';
import hpi from './hpi';

// Managed Inference namespace. The whole directory is in release-manifest.yaml paths
// (managed-inference). Keys: managedInference.panel.*, managedInference.scaling.*,
// managedInference.hpi.*.
export default combine({ panel, scaling, hpi });
