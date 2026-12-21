#!/bin/bash

# Production Deployment Script
# Releases develop to production:
#   1. sets the new version (MAJOR.MINOR.PATCH) in hearingclinic/__init__.py and package.json on develop
#      (develop is the single source of the version) and commits/pushes it
#   2. replaces the production branch with an exact copy of develop
#   3. tags the production commit v<version> and pushes branch and tag
# Versioning: PATCH = bug fixes only, MINOR = new behaviour or rules, MAJOR = needs a data migration or new setup

set -e  # Exit on error

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${GREEN}=== Production Deployment Script ===${NC}"

# Check if we're in a git repository
if [ ! -d ".git" ]; then
    echo -e "${RED}Error: Not a git repository${NC}"
    exit 1
fi

# Get current branch
CURRENT_BRANCH=$(git branch --show-current)
echo -e "${YELLOW}Current branch: $CURRENT_BRANCH${NC}"

# Ensure we're on develop branch
if [ "$CURRENT_BRANCH" != "develop" ]; then
    echo -e "${YELLOW}Switching to develop branch...${NC}"
    git checkout develop
fi

# Check for uncommitted changes on develop
if ! git diff-index --quiet HEAD --; then
    echo -e "${RED}Error: You have uncommitted changes on develop branch${NC}"
    echo -e "${YELLOW}Please commit or stash your changes first${NC}"
    git status --short
    exit 1
fi

# Pull latest develop
echo -e "${YELLOW}Pulling latest develop...${NC}"
git pull origin develop

# Prompt for version number
echo -e "${GREEN}Enter the new version number (current: $(grep __version__ hearingclinic/__init__.py | cut -d'"' -f2)):${NC}"
read -r VERSION

if [[ ! "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo -e "${RED}Error: Version must look like 1.2.3 (MAJOR.MINOR.PATCH)${NC}"
    exit 1
fi

if git rev-parse -q --verify "refs/tags/v$VERSION" > /dev/null; then
    echo -e "${RED}Error: Tag v$VERSION already exists. Choose a new version.${NC}"
    exit 1
fi

# Prompt for commit message
echo -e "${GREEN}Enter commit message for production deployment:${NC}"
read -r COMMIT_MESSAGE

if [ -z "$COMMIT_MESSAGE" ]; then
    echo -e "${RED}Error: Commit message cannot be empty${NC}"
    exit 1
fi

# Set the version on develop, so develop and production always agree
echo -e "${YELLOW}Setting version $VERSION on develop...${NC}"
sed -i "s/__version__ = \".*\"/__version__ = \"$VERSION\"/" hearingclinic/__init__.py
sed -i "0,/\"version\": \".*\"/s//\"version\": \"$VERSION\"/" package.json
git add hearingclinic/__init__.py package.json
git commit -m "release: version $VERSION" || echo "Version already $VERSION on develop"
git push origin develop

# Switch to production branch
echo -e "${YELLOW}Switching to production branch...${NC}"
git checkout production

# Pull latest production
echo -e "${YELLOW}Pulling latest production...${NC}"
git pull origin production

# Replace production branch content with exact copy of develop
echo -e "${YELLOW}Replacing production with current develop state...${NC}"
# Remove all files except .git directory
git rm -rf . ':!.git' 2>/dev/null || true
# Copy everything from develop
git checkout develop -- .

# Remove app_include_css from hooks.py if it exists
echo -e "${YELLOW}Removing app_include_css from hooks.py...${NC}"
sed -i '/^app_include_css = /d' hearingclinic/hooks.py 2>/dev/null || true

# Stage all changes
git add -A

# Create the commit
echo -e "${YELLOW}Creating production commit...${NC}"
git commit -m "$COMMIT_MESSAGE"

# Tag the release and push branch and tag
git tag -a "v$VERSION" -m "Release $VERSION"
echo -e "${YELLOW}Pushing to production branch and tag v$VERSION...${NC}"
git push origin production "v$VERSION"

echo -e "${GREEN}Successfully deployed to production!${NC}"
echo -e "${GREEN}Version: $VERSION${NC}"

# Switch back to develop
echo -e "${YELLOW}Switching back to develop branch...${NC}"
git checkout develop

echo -e "${GREEN}=== Deployment Complete ===${NC}"
echo -e "${GREEN}You are now back on the develop branch${NC}"
