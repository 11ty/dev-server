#!/bin/sh
set -e

if [ -z "$NPM_PUBLISH_TAG" ]; then
  echo "Release error: missing NPM_PUBLISH_TAG environment variable"
  exit 1
fi

# Both packages release with the root version
VERSION=$(node -p "require('./package.json').version")
npm pkg set "version=$VERSION" --workspace=@11ty/dom-diff
npm pkg set "dependencies.@11ty/dom-diff=$VERSION"

# The dev server depends on this exact version, so approve it on npm first
npm stage publish --workspace=@11ty/dom-diff --provenance --access=public --tag="$NPM_PUBLISH_TAG" $DRY_RUN
npm stage publish --provenance --access=public --tag="$NPM_PUBLISH_TAG" $DRY_RUN
