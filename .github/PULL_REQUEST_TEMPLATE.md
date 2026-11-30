## Description

<!-- Brief description of changes -->

## Type of Change

- [ ] Bug fix (non-breaking change that fixes an issue)
- [ ] New feature (non-breaking change that adds functionality)
- [ ] Breaking change (fix or feature that would cause existing functionality to not work as expected)
- [ ] Documentation update
- [ ] Refactoring (no functional changes)
- [ ] Dependency update

## Checklist

- [ ] I have run the local candidate checks: `npm run check-install-scripts && npm run check-lockfile-release-age && npm run check-dependency-audit && npm run type-check && npm run test:node && npm run test:edge && npm run prettier-check && npm run lint`
- [ ] I have run `npm run build && npm run check-build && npm run build:v2 && npm run check-build:v2`
- [ ] I have updated documentation (if applicable)
- [ ] I have added tests for new functionality (if applicable)
- [ ] My changes follow the existing code style
- [ ] I understand the trusted lockfile gate runs separately on GitHub and cannot be replaced by the local candidate check
- [ ] I reviewed every `allowScripts` entry this PR adds or moves, and I read the dependency behind it

## Related Issues

<!-- Link to related issues: Fixes #123 -->

## Additional Notes

<!-- Any additional context or screenshots -->
