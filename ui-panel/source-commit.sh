#!/bin/bash
# Prints the commit that an image of this directory is built from. The page header and the image
# label org.opencontainers.image.revision show it. "-dirty" means uncommitted changes.
#
# In a release copy it is the commit of the source repository, which sync-release.sh wrote into
# .release-source, not the commit of the release repository. Prints nothing if there is neither.
cd "$(dirname "${BASH_SOURCE[0]}")" || exit 1
COMMIT="$(sed -n 's/.*"commit": "\([^"]*\)".*/\1/p' .release-source 2>/dev/null)"
echo "${COMMIT:-$(git describe --always --dirty --exclude='*' 2>/dev/null)}"
